// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Threading;

namespace DoodleverseMiner
{
    internal sealed class SavedWallet
    {
        internal readonly string Name;
        internal readonly PayoutAddress Payout;

        internal SavedWallet(string name, PayoutAddress payout)
        {
            name = name.Trim();
            if (name.Length == 0 || name.Length > 80 || name.Any(Char.IsControl))
                throw new InvalidDataException("Enter a wallet name of 1 to 80 characters.");
            Name = name;
            Payout = payout;
        }

        internal bool Matches(PayoutAddress other)
        {
            return Payout.Network == other.Network && Payout.Address == other.Address;
        }
    }

    internal static class AtomicWalletFile
    {
        internal static void Write(string path, Action<FileStream> write, bool replace = false)
        {
            path = Path.GetFullPath(path);
            string staged = Path.Combine(Path.GetDirectoryName(path), "." + Guid.NewGuid().ToString("N") + ".tmp");
            bool created = false;
            try
            {
                using (var output = new FileStream(staged, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    write(output);
                    output.Flush(true);
                }
                if (replace && File.Exists(path)) File.Replace(staged, path, null);
                else File.Move(staged, path);
            }
            finally
            {
                // A failed write leaves the prior wallet list or export intact.
                try { if (created) File.Delete(staged); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }
    }

    internal sealed class WalletCatalog
    {
        private const int CatalogVersion = 1;
        private const int MaxCatalogBytes = 512 * 1024;
        private readonly string path;

        internal WalletCatalog(string path)
        {
            this.path = Path.GetFullPath(path);
        }

        internal static WalletCatalog OnThisPc()
        {
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if (String.IsNullOrEmpty(local)) throw new IOException("Windows user data folder unavailable.");
            return new WalletCatalog(Path.Combine(local, "Doodleverse", "DesktopMiner", "wallets.json"));
        }

        internal List<SavedWallet> Load()
        {
            try
            {
                using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
                {
                    if (input.Length == 0 || input.Length > MaxCatalogBytes) throw Unreadable();
                    var data = (CatalogData)new DataContractJsonSerializer(typeof(CatalogData)).ReadObject(input);
                    if (data == null || data.Version != CatalogVersion || data.Wallets == null) throw Unreadable();

                    var wallets = new List<SavedWallet>();
                    var unique = new HashSet<string>(StringComparer.Ordinal);
                    foreach (WalletData row in data.Wallets)
                    {
                        if (row == null || row.Name == null) throw Unreadable();
                        var payout = PayoutAddress.FromAddress(row.Address, Network.Find(row.Network));
                        if (!unique.Add(payout.Network.Id + ":" + payout.Address)) throw Unreadable();
                        wallets.Add(new SavedWallet(row.Name, payout));
                    }
                    return wallets;
                }
            }
            catch (FileNotFoundException) { return new List<SavedWallet>(); }
            catch (DirectoryNotFoundException) { return new List<SavedWallet>(); }
            catch (InvalidDataException) { throw Unreadable(); }
            catch (SerializationException) { throw Unreadable(); }
        }

        private static InvalidDataException Unreadable()
        {
            return new InvalidDataException("The saved wallet list could not be read. Its file is unchanged.");
        }

        internal List<SavedWallet> Add(string name, PayoutAddress payout)
        {
            var item = new SavedWallet(name, payout);
            return Change(wallets => {
                if (wallets.Any(wallet => wallet.Matches(payout)))
                    throw new InvalidDataException("This address is already saved. Choose it in the list.");
                wallets.Add(item);
                return true;
            });
        }

        internal List<SavedWallet> Remove(PayoutAddress payout)
        {
            return Change(wallets => wallets.RemoveAll(wallet => wallet.Matches(payout)) != 0);
        }

        private List<SavedWallet> Change(Func<List<SavedWallet>, bool> change)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            using (AcquireLock(path + ".lock"))
            {
                List<SavedWallet> wallets = Load();
                if (!change(wallets)) return wallets;
                var data = new CatalogData {
                    Version = CatalogVersion,
                    Wallets = wallets.Select(wallet => new WalletData { Name = wallet.Name,
                        Network = wallet.Payout.Network.Id, Address = wallet.Payout.Address }).ToList()
                };
                AtomicWalletFile.Write(path, output => {
                    new DataContractJsonSerializer(typeof(CatalogData)).WriteObject(output, data);
                    if (output.Length > MaxCatalogBytes)
                        throw new InvalidDataException("The saved wallet list is full.");
                }, replace: true);
                return wallets;
            }
        }

        private static FileStream AcquireLock(string lockPath)
        {
            // Other miners may have the address list open. Read it again
            // under the write lock to avoid dropping their changes.
            for (int attempt = 0; ; attempt++)
            {
                try { return new FileStream(lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
                catch (IOException error)
                {
                    int reason = error.HResult & 0xffff;
                    if (attempt >= 20 || (reason != 32 && reason != 33)) throw;
                    Thread.Sleep(30);
                }
            }
        }

        [DataContract]
        private sealed class CatalogData
        {
            [DataMember(Name = "version", IsRequired = true)]
            internal int Version;
            [DataMember(Name = "wallets", IsRequired = true)]
            internal List<WalletData> Wallets;
        }

        [DataContract]
        private sealed class WalletData
        {
            [DataMember(Name = "name", IsRequired = true)]
            internal string Name;
            [DataMember(Name = "network", IsRequired = true)]
            internal string Network;
            [DataMember(Name = "address", IsRequired = true)]
            internal string Address;
        }
    }
}
