// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DoodleverseMiner
{
    internal sealed class MinerWindow : Form
    {
        private const int MaxLogCharacters = 48000;
        private readonly TextBox address = new TextBox();
        private readonly ComboBox network = new ComboBox();
        private readonly NumericUpDown keeperPort = new NumericUpDown();
        private readonly ComboBox batch = new ComboBox();
        private readonly CheckBox once = new CheckBox { Text = "Stop after one accepted block", AutoSize = true };
        private readonly Button open = new Button { Text = "&Open wallet backup…", AutoSize = true, AccessibleName = "Open wallet backup" };
        private readonly Button start = new Button { Text = "&MINE NOW", AutoSize = true, AccessibleName = "Mine now" };
        private readonly Button stop = new Button { Text = "&Stop", AutoSize = true };
        private readonly Button benchmark = new Button { Text = "Check &GPU", AutoSize = true };
        private readonly Label status = new Label { AutoSize = true, Padding = new Padding(0, 8, 0, 8) };
        private readonly TextBox log = new TextBox();
        private readonly ConcurrentQueue<string> lines = new ConcurrentQueue<string>();
        private readonly Timer logTimer = new Timer { Interval = 200 };
        private readonly Timer stopTimer = new Timer { Interval = 18000 };
        private Process miner;
        private bool importing, stopRequested, closeWhenStopped;

        internal MinerWindow()
        {
            Text = "Doodleverse GPU Miner";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(790, 650);
            MinimumSize = new Size(650, 560);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 10F);
            BackColor = Color.FromArgb(246, 241, 248);
            ForeColor = Color.FromArgb(32, 24, 41);

            var header = new FlowLayoutPanel {
                Dock = DockStyle.Fill, AutoSize = true, WrapContents = false, FlowDirection = FlowDirection.TopDown,
                Padding = new Padding(18, 13, 18, 12), BackColor = Color.FromArgb(35, 24, 47), ForeColor = Color.White
            };
            header.Controls.Add(new Label {
                Text = "Doodleverse GPU Miner", AutoSize = true,
                Font = new Font("Segoe UI", 21F, FontStyle.Bold)
            });
            header.Controls.Add(new Label { Text = "Mine DVC with your graphics card.", AutoSize = true,
                ForeColor = Color.FromArgb(223, 204, 229) });

            address.Dock = DockStyle.Fill;
            address.AccessibleName = "Public DVC payout address";
            address.Font = new Font("Consolas", 11F);
            address.MaxLength = 1024;
            address.TextChanged += (sender, args) => {
                if (address.Text.Trim().Length <= 35) return;
                address.Clear();
                status.Text = "Paste only a public DVC payout address.";
            };
            network.DropDownStyle = ComboBoxStyle.DropDownList;
            network.AccessibleName = "Doodleverse network";
            network.Items.AddRange(Network.All);
            network.SelectedIndex = 0;
            network.Width = 207;
            keeperPort.Minimum = 1;
            keeperPort.Maximum = 65535;
            keeperPort.Value = 4329;
            keeperPort.Width = 93;
            keeperPort.AccessibleName = "Local Keeper port";
            batch.DropDownStyle = ComboBoxStyle.DropDownList;
            batch.AccessibleName = "GPU batch size";
            batch.Items.AddRange(new object[] { "Eco · 128", "Balanced · 256", "High · 512" });
            batch.SelectedIndex = 0;
            batch.Width = 128;

            var payout = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 2 };
            payout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            payout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            var payoutLabel = new Label { Text = "Public DVC payout address", AutoSize = true, Font = new Font(Font, FontStyle.Bold) };
            payout.Controls.Add(payoutLabel, 0, 0);
            payout.SetColumnSpan(payoutLabel, 2);
            payout.Controls.Add(address, 0, 1);
            payout.Controls.Add(open, 1, 1);

            var options = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            options.Controls.Add(ControlGroup("Network", network));
            options.Controls.Add(ControlGroup("Keeper port", keeperPort));
            options.Controls.Add(ControlGroup("GPU batch", batch));
            var help = new Label { AutoSize = true, Text = "Start Keeper on this PC before mining. The GPU check works offline.",
                ForeColor = Color.FromArgb(78, 62, 87), Padding = new Padding(2, 0, 0, 1) };

            start.FlatStyle = FlatStyle.Flat;
            start.BackColor = Color.FromArgb(171, 35, 61);
            start.ForeColor = Color.White;
            start.Font = new Font("Segoe UI", 12F, FontStyle.Bold);
            start.Padding = new Padding(17, 4, 17, 4);
            var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            actions.Controls.Add(start);
            actions.Controls.Add(stop);
            actions.Controls.Add(benchmark);
            actions.Controls.Add(once);
            stop.MinimumSize = benchmark.MinimumSize = new Size(88, 40);
            once.Margin = new Padding(9, 13, 3, 3);

            log.Multiline = true;
            log.ReadOnly = true;
            log.Dock = DockStyle.Fill;
            log.ScrollBars = ScrollBars.Vertical;
            log.Font = new Font("Consolas", 10F);
            log.BackColor = Color.FromArgb(35, 24, 47);
            log.ForeColor = Color.FromArgb(249, 237, 250);
            log.AccessibleName = "Miner output and errors";

            var body = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 7, Padding = new Padding(15) };
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int index = 0; index < 6; index++) body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            body.Controls.Add(payout, 0, 0);
            body.Controls.Add(options, 0, 1);
            body.Controls.Add(help, 0, 2);
            body.Controls.Add(actions, 0, 3);
            body.Controls.Add(status, 0, 4);
            body.Controls.Add(new Label { Text = "Miner output", AutoSize = true, Font = new Font(Font, FontStyle.Bold) }, 0, 5);
            body.Controls.Add(log, 0, 6);
            var root = new TableLayoutPanel { ColumnCount = 1, RowCount = 2, Dock = DockStyle.Fill };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.Controls.Add(header, 0, 0);
            root.Controls.Add(body, 0, 1);
            Controls.Add(root);

            open.Click += ChooseBackup;
            start.Click += (sender, args) => StartMiner(false);
            benchmark.Click += (sender, args) => StartMiner(true);
            stop.Click += (sender, args) => RequestStop();
            stopTimer.Tick += (sender, args) => {
                stopTimer.Stop();
                if (miner == null || miner.HasExited) return;
                AppendLog("The miner did not stop in time. Check Keeper for any awaiting block result.");
                if (!TryTerminate(miner))
                {
                    stopRequested = false;
                    status.Text = "Windows could not stop the miner. Try Stop again.";
                    UpdateControls();
                }
            };
            logTimer.Tick += (sender, args) => ReadLogs();
            status.Text = "Ready. Enter a payout address or open a wallet backup.";
            UpdateControls();
        }

        private static Control ControlGroup(string title, Control input)
        {
            var group = new FlowLayoutPanel { AutoSize = true, WrapContents = false, FlowDirection = FlowDirection.TopDown,
                Margin = new Padding(0, 5, 10, 3) };
            group.Controls.Add(new Label { Text = title, AutoSize = true });
            group.Controls.Add(input);
            return group;
        }

        private void UpdateControls()
        {
            bool idle = miner == null && !importing;
            address.Enabled = network.Enabled = keeperPort.Enabled = batch.Enabled = once.Enabled = idle;
            open.Enabled = start.Enabled = benchmark.Enabled = idle;
            stop.Enabled = miner != null && !stopRequested;
        }

        private async void ChooseBackup(object sender, EventArgs args)
        {
            if (miner != null || importing) return;
            using (var file = new OpenFileDialog { Title = "Open a Doodleverse wallet backup",
                Filter = "Doodleverse wallet or address (*.json)|*.json", CheckFileExists = true,
                CheckPathExists = true, RestoreDirectory = true, Multiselect = false })
            {
                if (file.ShowDialog(this) != DialogResult.OK) return;
                string selected = file.FileName;
                importing = true;
                UpdateControls();
                try
                {
                    PayoutAddress payout = await Task.Run(() => PayoutAddress.FromFile(selected));
                    if (IsDisposed) return;
                    network.SelectedItem = payout.Network;
                    address.Text = payout.Address;
                    status.Text = "Payout address loaded. Review the address and network before mining.";
                }
                catch (InvalidDataException error) { if (!IsDisposed) status.Text = error.Message; }
                catch (IOException) { if (!IsDisposed) status.Text = "The backup could not be opened."; }
                catch (UnauthorizedAccessException) { if (!IsDisposed) status.Text = "Windows could not read the selected backup."; }
                catch (System.Security.Cryptography.CryptographicException) { if (!IsDisposed) status.Text = "Windows could not verify the backup's public key."; }
                finally { importing = false; if (!IsDisposed) UpdateControls(); }
            }
        }

        private async void StartMiner(bool checkOnly)
        {
            if (miner != null || importing) return;
            Process child = null;
            try
            {
                var selected = (Network)network.SelectedItem;
                var command = MinerCommand.Create(AppDomain.CurrentDomain.BaseDirectory, selected, address.Text.Trim(),
                    (int)keeperPort.Value, MinerCommand.Batches[batch.SelectedIndex], checkOnly, once.Checked);
                status.Text = checkOnly ? "Checking the GPU…" : "Starting Scrypt GPU mining…";
                AppendLog(checkOnly ? "Starting the offline GPU check." : "Starting Scrypt on the " + selected.Label + ".");
                child = Process.Start(command);
                if (child == null) throw new InvalidOperationException();
                miner = child;
                child.OutputDataReceived += (sender, args) => QueueLog(args.Data, false);
                child.ErrorDataReceived += (sender, args) => QueueLog(args.Data, true);
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                UpdateControls();
                logTimer.Start();
                int exit = await Task.Run(() => {
                    // Unbounded wait on the worker thread also drains both redirected streams.
                    child.WaitForExit();
                    return child.ExitCode;
                });
                ReadLogs();
                if (exit == 0) status.Text = checkOnly ? "GPU check finished." : "Mining finished.";
                else if (exit == 130 && stopRequested) status.Text = checkOnly ? "GPU check stopped." : "Mining stopped.";
                else status.Text = "Miner exited with code " + exit + ". See the output below.";
            }
            catch (InvalidDataException error) { status.Text = error.Message; }
            catch (Win32Exception) { status.Text = "Windows could not start the bundled miner. Check that it was fully extracted."; }
            catch (InvalidOperationException) { status.Text = "The bundled miner could not be started or monitored."; }
            finally
            {
                logTimer.Stop();
                stopTimer.Stop();
                if (child != null)
                {
                    if (!child.HasExited) TryTerminate(child);
                    child.Dispose();
                }
                miner = null;
                stopRequested = false;
                UpdateControls();
                if (closeWhenStopped) Close();
            }
        }

        private void QueueLog(string message, bool error)
        {
            if (String.IsNullOrWhiteSpace(message)) return;
            if (message.Length > 1500) message = message.Substring(0, 1500) + "…";
            lines.Enqueue(error ? "[Error] " + message : message);
        }

        private void ReadLogs()
        {
            string line;
            while (lines.TryDequeue(out line))
            {
                AppendLog(line);
                if (!stopRequested && line.StartsWith("Mining Doodleverse ", StringComparison.Ordinal))
                    status.Text = "Mining. Use Stop to finish.";
            }
        }

        private void AppendLog(string line)
        {
            if (log.TextLength + line.Length + 2 > MaxLogCharacters)
            {
                log.Select(0, MaxLogCharacters / 3);
                log.SelectedText = String.Empty;
            }
            log.AppendText(line + Environment.NewLine);
            log.SelectionStart = log.TextLength;
            log.ScrollToCaret();
        }

        private void RequestStop()
        {
            if (miner == null || stopRequested) return;
            stopRequested = true;
            status.Text = "Stopping. Waiting for the miner to finish.";
            UpdateControls();
            try { miner.StandardInput.Close(); }
            catch (IOException) { /* The process may have just exited. */ }
            catch (InvalidOperationException) { /* The pipe is already closed. */ }
            stopTimer.Start();
        }

        private static bool TryTerminate(Process child)
        {
            try { child.Kill(); }
            catch (InvalidOperationException) { /* The process already exited. */ }
            catch (Win32Exception) { return child.HasExited; }
            return true;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (miner != null && e.CloseReason != CloseReason.WindowsShutDown)
            {
                e.Cancel = true;
                closeWhenStopped = true;
                RequestStop();
            }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                logTimer.Dispose();
                stopTimer.Dispose();
            }
            base.Dispose(disposing);
        }

        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MinerWindow());
        }
    }
}
