// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;

namespace DoodleverseMiner
{
    [DataContract]
    internal sealed class MiningDefaults
    {
        internal const string KeeperSource = "keeper";
        internal const string PoolSource = "lan-stratum";

        [DataMember(Name = "version", IsRequired = true)] internal int Version = 1;
        [DataMember(Name = "workSource", IsRequired = true)] internal string WorkSource;
        [DataMember(Name = "network", IsRequired = true)] internal string Network;
        [DataMember(Name = "address", IsRequired = true)] internal string Address;
        [DataMember(Name = "keeperPort", IsRequired = true)] internal int KeeperPort;
        [DataMember(Name = "poolEndpoint", EmitDefaultValue = false)] internal string PoolEndpoint;
        [DataMember(Name = "worker", EmitDefaultValue = false)] internal string Worker;
        [DataMember(Name = "protectedWorkerPassword", EmitDefaultValue = false)] internal string ProtectedWorkerPassword;
        [DataMember(Name = "engine", IsRequired = true)] internal string Engine;
        [DataMember(Name = "gpuBatch", IsRequired = true)] internal int GpuBatch;
        [DataMember(Name = "cpuThreads", IsRequired = true)] internal int CpuThreads;
        [DataMember(Name = "gpuCards", IsRequired = true)] internal string[] GpuCards;
        [DataMember(Name = "intaglio", IsRequired = true)] internal bool Intaglio;

        internal string WorkerPassword;
        internal bool UsesPool { get { return WorkSource == PoolSource; } }
    }

    internal sealed class MiningDefaultsStore
    {
        private const int MaxProfileBytes = 8192;
        private const string Unreadable = "The saved mining defaults could not be read.";
        private readonly string path;

        internal MiningDefaultsStore(string path) { this.path = Path.GetFullPath(path); }

        internal static MiningDefaultsStore OnThisPc()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) throw new IOException("Windows user data folder unavailable.");
            return new MiningDefaultsStore(Path.Combine(local, "Doodleverse", "DesktopMiner", "mining-defaults.json"));
        }

        internal MiningDefaults Load()
        {
            try
            {
                MiningDefaults defaults;
                using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (input.Length == 0 || input.Length > MaxProfileBytes) throw new InvalidDataException(Unreadable);
                    defaults = (MiningDefaults)new DataContractJsonSerializer(typeof(MiningDefaults)).ReadObject(input);
                }
                Validate(defaults);
                defaults.WorkerPassword = ReadWorkerPassword(defaults);
                return defaults;
            }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
            catch (InvalidDataException) { throw new InvalidDataException(Unreadable); }
            catch (SerializationException) { throw new InvalidDataException(Unreadable); }
        }

        internal void Save(MiningDefaults defaults, string workerPassword)
        {
            Validate(defaults);
            defaults.ProtectedWorkerPassword = defaults.UsesPool ? ProtectWorkerPassword(defaults, workerPassword) : null;
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            AtomicWalletFile.Write(path, output => {
                new DataContractJsonSerializer(typeof(MiningDefaults)).WriteObject(output, defaults);
                if (output.Length > MaxProfileBytes) throw new InvalidDataException("Mining defaults exceed the storage limit.");
            }, replace: true);
        }

        private static void Validate(MiningDefaults defaults)
        {
            if (defaults == null || defaults.Version != 1 ||
                (defaults.WorkSource != MiningDefaults.KeeperSource && !defaults.UsesPool))
                throw new InvalidDataException("Choose a valid mining work source.");
            var network = Network.Find(defaults.Network);
            if (network == null) throw new InvalidDataException("Choose a Doodleverse network.");
            if (defaults.Address == null || defaults.UsesPool || defaults.Address.Length > 0)
                PayoutAddress.Validate(defaults.Address, network);
            MinerCommand.KeeperUrl(defaults.KeeperPort);
            if (defaults.UsesPool) LanStratumSettings.ValidateDestination(defaults.PoolEndpoint, defaults.Worker);
            if (defaults.Engine != "gpu" && defaults.Engine != "hybrid" && defaults.Engine != "cpu")
                throw new InvalidDataException("Choose a mining engine.");
            if (Array.IndexOf(MinerCommand.Batches, defaults.GpuBatch) < 0)
                throw new InvalidDataException("Choose a GPU batch size.");
            if (defaults.CpuThreads < 1 || defaults.CpuThreads > MinerCommand.MaxCpuThreads)
                throw new InvalidDataException("Choose between 1 and 8 CPU workers.");
            var distinct = new HashSet<string>(StringComparer.Ordinal);
            if (defaults.GpuCards == null || defaults.GpuCards.Length > MinerCommand.MaxGpuCards ||
                Array.Exists(defaults.GpuCards, card => !GpuDiscovery.IsCardId(card) || !distinct.Add(card)))
                throw new InvalidDataException("Choose a valid GPU selection.");
        }

        private static byte[] PasswordContext(MiningDefaults defaults)
        {
            return Encoding.UTF8.GetBytes("DoodleverseMiner/LanStratumPassword/v1\n" + defaults.PoolEndpoint + "\n" + defaults.Worker);
        }

        private static string ProtectWorkerPassword(MiningDefaults defaults, string password)
        {
            if (String.IsNullOrEmpty(password)) return null;
            if (!LanStratumSettings.IsWorkerPassword(password))
                throw new InvalidDataException("Enter the dedicated 16–128 character pool password.");
            byte[] clear = Encoding.UTF8.GetBytes(password);
            try { return Convert.ToBase64String(ProtectedData.Protect(clear, PasswordContext(defaults), DataProtectionScope.CurrentUser)); }
            finally { Array.Clear(clear, 0, clear.Length); }
        }

        private static string ReadWorkerPassword(MiningDefaults defaults)
        {
            if (!defaults.UsesPool || String.IsNullOrEmpty(defaults.ProtectedWorkerPassword)) return null;
            byte[] clear = null;
            try
            {
                clear = ProtectedData.Unprotect(Convert.FromBase64String(defaults.ProtectedWorkerPassword),
                    PasswordContext(defaults), DataProtectionScope.CurrentUser);
                string password = Encoding.UTF8.GetString(clear);
                return LanStratumSettings.IsWorkerPassword(password) ? password : null;
            }
            catch (FormatException) { return null; }
            catch (CryptographicException) { return null; }
            finally { if (clear != null) Array.Clear(clear, 0, clear.Length); }
        }
    }
}
