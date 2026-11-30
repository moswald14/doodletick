// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Xml;

namespace DoodleverseMiner
{
    internal sealed class GpuCard
    {
        internal readonly string Id, Name;
        internal readonly ulong MemoryBytes;

        internal GpuCard(string id, string name, ulong memoryBytes)
        {
            Id = id;
            Name = name;
            MemoryBytes = memoryBytes;
        }
    }

    internal static class GpuDiscovery
    {
        internal const string HelperName = "Doodleverse-Gpu.exe";
        private const int TimeoutMilliseconds = 6000;
        private const int MaxOutputCharacters = 65536;

        internal static bool IsCardId(string id)
        {
            if (id == null || id.Length != 16) return false;
            foreach (char digit in id)
                if (!(digit >= '0' && digit <= '9') && !(digit >= 'a' && digit <= 'f')) return false;
            return true;
        }

        internal static GpuCard[] List(string bundleDirectory, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            string directory = Path.GetFullPath(bundleDirectory);
            string executable = Path.Combine(directory, HelperName);
            if (!File.Exists(executable))
                throw new InvalidDataException("GPU card selection needs the complete miner package.");
            var start = new ProcessStartInfo(executable, "--list") {
                WorkingDirectory = directory, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, StandardOutputEncoding = new UTF8Encoding(false, true)
            };

            using (Process child = Process.Start(start))
            {
                if (child == null) throw new InvalidDataException("Windows could not start GPU card detection.");
                using (StreamReader stream = child.StandardOutput)
                {
                    var elapsed = Stopwatch.StartNew();
                    try
                    {
                        Task<string> output = ReadOutputAsync(stream);
                        while (!child.WaitForExit(100))
                        {
                            cancellation.ThrowIfCancellationRequested();
                            if (elapsed.ElapsedMilliseconds >= TimeoutMilliseconds) throw DetectionTimedOut();
                        }
                        if (child.ExitCode != 0) throw new InvalidDataException("Windows could not detect compatible GPU cards.");
                        int remaining = (int)Math.Max(0, TimeoutMilliseconds - elapsed.ElapsedMilliseconds);
                        if (!output.Wait(remaining, cancellation)) throw DetectionTimedOut();
                        return Parse(output.Result);
                    }
                    catch (AggregateException error) { throw new InvalidDataException("The GPU card list could not be read.", error.InnerException); }
                    finally
                    {
                        try
                        {
                            if (!child.HasExited)
                            {
                                child.Kill();
                                child.WaitForExit(1000);
                            }
                        }
                        catch (Win32Exception) { /* Windows could not stop this detection process. */ }
                        catch (InvalidOperationException) { /* Detection already ended. */ }
                    }
                }
            }
        }

        private static TimeoutException DetectionTimedOut()
        {
            return new TimeoutException("GPU card detection timed out. Use Refresh to try again.");
        }

        private static async Task<string> ReadOutputAsync(StreamReader stream)
        {
            var text = new StringBuilder();
            var buffer = new char[4096];
            int count;
            while ((count = await stream.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0)
            {
                if (text.Length + count > MaxOutputCharacters) throw InvalidList();
                text.Append(buffer, 0, count);
            }
            return text.ToString();
        }

        private static GpuCard[] Parse(string output)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(output);
            var document = new XmlDocument { XmlResolver = null };
            var limits = new XmlDictionaryReaderQuotas {
                MaxDepth = 5, MaxNameTableCharCount = 4096, MaxStringContentLength = MaxOutputCharacters,
                MaxArrayLength = MaxOutputCharacters, MaxBytesPerRead = 4096
            };
            try
            {
                using (var json = JsonReaderWriterFactory.CreateJsonReader(bytes, 0, bytes.Length, Encoding.UTF8, limits, null))
                    document.Load(json);
            }
            catch (XmlException) { throw InvalidList(); }
            catch (SerializationException) { throw InvalidList(); }
            var root = document.DocumentElement;
            if (root == null || root.GetAttribute("type") != "array") throw InvalidList();

            var ids = new HashSet<string>(StringComparer.Ordinal);
            var cards = new List<GpuCard>();
            foreach (XmlElement item in root.ChildNodes)
            {
                if (item.Name != "item" || item.GetAttribute("type") != "object" || item.ChildNodes.Count != 3) throw InvalidList();
                string id = Field(item, "id", "string");
                string name = Field(item, "name", "string").Trim();
                ulong memory;
                if (!IsCardId(id) || !ids.Add(id) || name.Length == 0 ||
                    !UInt64.TryParse(Field(item, "memoryBytes", "number"), NumberStyles.None, CultureInfo.InvariantCulture, out memory))
                    throw InvalidList();
                cards.Add(new GpuCard(id, name, memory));
            }
            return cards.ToArray();
        }

        private static string Field(XmlElement item, string name, string type)
        {
            XmlNodeList nodes = item.SelectNodes(name);
            if (nodes.Count != 1 || ((XmlElement)nodes[0]).GetAttribute("type") != type) throw InvalidList();
            return nodes[0].InnerText;
        }

        private static InvalidDataException InvalidList()
        {
            return new InvalidDataException("GPU detection returned an invalid card list. Use Refresh to try again.");
        }
    }

    internal sealed class GpuPickerDialog : Form
    {
        private sealed class Choice
        {
            internal readonly string Id;
            internal readonly bool Available;
            private readonly string label;

            internal Choice(string id, string label, bool available)
            {
                Id = id;
                this.label = label;
                Available = available;
            }

            public override string ToString() { return label; }
        }

        private readonly string bundleDirectory;
        private readonly string[] previousSelection;
        private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
        private readonly CheckedListBox cards = new CheckedListBox {
            Dock = DockStyle.Fill, CheckOnClick = true, IntegralHeight = false, HorizontalScrollbar = true,
            AccessibleName = "Compatible GPU cards", Enabled = false
        };
        private readonly Label status = new Label { AutoSize = true, Margin = new Padding(3, 7, 3, 7) };
        private readonly Button refresh = new Button { Text = "&Refresh", AutoSize = true };
        private readonly Button apply = new Button { Text = "&Apply", AutoSize = true, Enabled = false };
        private bool loadedList;

        internal string[] SelectedIds { get; private set; }

        internal GpuPickerDialog(string bundleDirectory, string[] selectedIds)
        {
            this.bundleDirectory = bundleDirectory;
            previousSelection = selectedIds;
            Text = "GPU cards";
            StartPosition = FormStartPosition.CenterParent;
            FormBorderStyle = FormBorderStyle.Sizable;
            ShowInTaskbar = MaximizeBox = MinimizeBox = false;
            ClientSize = new Size(600, 320);
            MinimumSize = new Size(515, 272);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 10F);
            BackColor = Color.FromArgb(246, 241, 248);
            ForeColor = Color.FromArgb(32, 24, 41);

            var guide = new Label { AutoSize = true, Margin = new Padding(3, 3, 3, 10),
                Text = "Check the cards to use together. Automatic uses the default GPU." };
            var automatic = new Button { Text = "Use A&utomatic", AutoSize = true };
            var cancel = new Button { Text = "Cancel", AutoSize = true, DialogResult = DialogResult.Cancel };
            var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
            actions.Controls.AddRange(new Control[] { refresh, automatic, apply, cancel });
            var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 4, Dock = DockStyle.Fill, Padding = new Padding(13) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(guide, 0, 0);
            layout.Controls.Add(cards, 0, 1);
            layout.Controls.Add(status, 0, 2);
            layout.Controls.Add(actions, 0, 3);
            Controls.Add(layout);

            AcceptButton = apply;
            CancelButton = cancel;
            Shown += RefreshCards;
            refresh.Click += RefreshCards;
            automatic.Click += (sender, args) => Commit(new string[0]);
            apply.Click += (sender, args) => ApplySelection();
        }

        private async void RefreshCards(object sender, EventArgs args)
        {
            var selected = new HashSet<string>(StringComparer.Ordinal);
            if (!loadedList) selected.UnionWith(previousSelection);
            else foreach (Choice item in cards.CheckedItems) selected.Add(item.Id);
            refresh.Enabled = apply.Enabled = cards.Enabled = false;
            status.Text = "Looking for compatible GPU cards…";
            CancellationToken cancellation = lifetime.Token;
            try
            {
                GpuCard[] available = await Task.Run(() => GpuDiscovery.List(bundleDirectory, cancellation));
                if (cancellation.IsCancellationRequested) return;
                loadedList = true;
                cards.BeginUpdate();
                try
                {
                    cards.Items.Clear();
                    for (int index = 0; index < available.Length; index++)
                    {
                        GpuCard gpu = available[index];
                        string label = (index + 1).ToString(CultureInfo.CurrentCulture) + ". " + gpu.Name;
                        if (gpu.MemoryBytes > 0) label += " · " + (gpu.MemoryBytes / 1073741824.0).ToString("0.##", CultureInfo.CurrentCulture) + " GiB";
                        cards.Items.Add(new Choice(gpu.Id, label, true), selected.Remove(gpu.Id));
                    }
                    foreach (string id in selected)
                        cards.Items.Add(new Choice(id, "Unavailable GPU · " + id, false), true);
                }
                finally { cards.EndUpdate(); }

                status.Text = selected.Count > 0 ? "Uncheck unavailable cards or refresh the list." :
                    (available.Length == 0 ? "No compatible GPU cards were detected." : String.Empty);
                cards.Enabled = apply.Enabled = cards.Items.Count > 0;
                if (ActiveControl == null && cards.Enabled) cards.Focus();
            }
            catch (OperationCanceledException) { }
            catch (InvalidDataException error) { if (!cancellation.IsCancellationRequested) status.Text = error.Message; }
            catch (TimeoutException error) { if (!cancellation.IsCancellationRequested) status.Text = error.Message; }
            catch (Win32Exception) { if (!cancellation.IsCancellationRequested) status.Text = "Windows could not start GPU card detection."; }
            catch (IOException) { if (!cancellation.IsCancellationRequested) status.Text = "Windows could not read the GPU card list."; }
            finally { if (!cancellation.IsCancellationRequested) refresh.Enabled = true; }
        }

        private void ApplySelection()
        {
            var selection = new List<string>();
            foreach (Choice card in cards.CheckedItems)
            {
                if (!card.Available)
                {
                    status.Text = "Uncheck unavailable cards or refresh the list.";
                    return;
                }
                selection.Add(card.Id);
            }
            if (selection.Count > MinerCommand.MaxGpuCards)
            {
                status.Text = "Choose up to " + MinerCommand.MaxGpuCards + " GPU cards.";
                return;
            }
            Commit(selection.ToArray());
        }

        private void Commit(string[] selection)
        {
            SelectedIds = selection;
            DialogResult = DialogResult.OK;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !IsDisposed)
            {
                lifetime.Cancel();
                lifetime.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
