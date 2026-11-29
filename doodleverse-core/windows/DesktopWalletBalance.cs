// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;

namespace DoodleverseMiner
{
    internal sealed class WalletBalance
    {
        private const long AtomsPerDvc = 100000000;
        private const long MaxAtoms = 21000000 * AtomsPerDvc;
        private const int MaxResponseBytes = 4096;
        private static readonly Regex AtomCount = new Regex(@"\A(?:0|[1-9][0-9]{0,15})\z");
        private static readonly HttpClient Keeper = new HttpClient(new HttpClientHandler {
            UseProxy = false, AllowAutoRedirect = false, UseCookies = false
        }) { Timeout = TimeSpan.FromSeconds(10), MaxResponseContentBufferSize = MaxResponseBytes };

        // A null result means the balance is unavailable. A syncing result
        // carries no usable amounts, even if Keeper is serving other features.
        internal readonly bool Syncing;
        internal readonly int Height;
        internal readonly long MaturedAtoms, ImmatureAtoms;

        private WalletBalance(bool syncing, int height, long matured, long immature)
        {
            Syncing = syncing;
            Height = height;
            MaturedAtoms = matured;
            ImmatureAtoms = immature;
        }

        internal static string FormatDvc(long atoms)
        {
            return ((decimal)atoms / AtomsPerDvc).ToString("#,0.########", CultureInfo.CurrentCulture);
        }

        internal static async Task<WalletBalance> ReadAsync(PayoutAddress payout, int port, CancellationToken cancellation)
        {
            // Use the same confirmed-chain summary as Keeper's Total DVC view.
            // A validated public address is Base58, so it can be written directly as JSON.
            using (var request = new HttpRequestMessage(HttpMethod.Post, MinerCommand.KeeperUrl(port) + "/scrypt/wallet/total"))
            {
                request.Headers.Add("X-Keeper-Request", "1");
                request.Headers.ExpectContinue = false;
                request.Content = new StringContent("{\"addresses\":[\"" + payout.Address + "\"]}", Encoding.UTF8, "application/json");
                try
                {
                    using (var response = await Keeper.SendAsync(request, cancellation).ConfigureAwait(false))
                    {
                        if (response.StatusCode != HttpStatusCode.OK && response.StatusCode != HttpStatusCode.ServiceUnavailable) return null;
                        byte[] bytes = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
                        return ReadResponse(bytes, response.StatusCode, payout);
                    }
                }
                catch (OperationCanceledException) { return null; }
                catch (HttpRequestException) { return null; }
                catch (IOException) { return null; }
                catch (InvalidDataException) { return null; }
                catch (XmlException) { return null; }
                catch (DecoderFallbackException) { return null; }
            }
        }

        private static WalletBalance ReadResponse(byte[] bytes, HttpStatusCode status, PayoutAddress payout)
        {
            var document = new XmlDocument { XmlResolver = null };
            var limits = new XmlDictionaryReaderQuotas { MaxDepth = 8, MaxNameTableCharCount = MaxResponseBytes,
                MaxStringContentLength = MaxResponseBytes, MaxArrayLength = 16, MaxBytesPerRead = MaxResponseBytes };
            using (var json = JsonReaderWriterFactory.CreateJsonReader(bytes, 0, bytes.Length,
                new UTF8Encoding(false, true), limits, null)) document.Load(json);
            var root = document.DocumentElement;
            if (root == null || root.Name != "root" || root.GetAttribute("type") != "object") return null;

            string syncing = Field(root, "syncing", "boolean").InnerText;
            if (status == HttpStatusCode.ServiceUnavailable)
                return syncing == "true" ? new WalletBalance(true, 0, 0, 0) : null;

            int height;
            if (syncing != "false" || Field(root, "network", "string").InnerText != payout.Network.Id ||
                Field(root, "genesis", "string").InnerText != payout.Network.Genesis ||
                !Int32.TryParse(Field(root, "height", "number").InnerText, NumberStyles.None, CultureInfo.InvariantCulture, out height) ||
                Field(root, "addressCount", "number").InnerText != "1") return null;

            var rows = Field(root, "balances", "array");
            if (rows.ChildNodes.Count != 1) return null;
            var row = Field(rows, "item", "object");
            if (Field(row, "address", "string").InnerText != payout.Address) return null;

            long matured = ReadAtoms(root, "confirmedAtoms"), immature = ReadAtoms(root, "immatureAtoms");
            if (matured + immature > MaxAtoms || matured != ReadAtoms(row, "confirmedAtoms") ||
                immature != ReadAtoms(row, "immatureAtoms")) return null;
            return new WalletBalance(false, height, matured, immature);
        }

        private static long ReadAtoms(XmlElement parent, string name)
        {
            string text = Field(parent, name, "string").InnerText;
            if (!AtomCount.IsMatch(text)) throw InvalidResponse();
            long atoms = Int64.Parse(text, CultureInfo.InvariantCulture);
            if (atoms > MaxAtoms) throw InvalidResponse();
            return atoms;
        }

        private static XmlElement Field(XmlElement parent, string name, string type)
        {
            XmlNodeList fields = parent.SelectNodes(name);
            if (fields.Count != 1) throw InvalidResponse();
            var field = (XmlElement)fields[0];
            if (field.GetAttribute("type") != type) throw InvalidResponse();
            return field;
        }

        private static InvalidDataException InvalidResponse()
        {
            return new InvalidDataException("Keeper returned an invalid wallet total.");
        }
    }
}
