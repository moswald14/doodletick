// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Concurrent;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using CancellationToken = System.Threading.CancellationToken;
using CancellationTokenSource = System.Threading.CancellationTokenSource;

namespace DoodleverseMiner
{
    internal sealed class MinerOutput
    {
        private readonly ConcurrentQueue<string> lines = new ConcurrentQueue<string>();
        private readonly bool reportsStatus;
        private bool stopping;

        internal MinerOutput(bool reportsStatus) { this.reportsStatus = reportsStatus; }

        internal void Add(string message, bool error)
        {
            if (String.IsNullOrWhiteSpace(message)) return;
            if (message.Length > 1500) message = message.Substring(0, 1500) + "…";
            lines.Enqueue(error ? "[Error] " + message : message);
        }

        internal void StopReportingStatus() { stopping = true; }

        internal void Drain(Action<string> appendLog, Action<string> showStatus)
        {
            string line;
            while (lines.TryDequeue(out line))
            {
                string status = reportsStatus ? StatusMessage(line) : null;
                if (status == null) appendLog(line);
                else if (!stopping) showStatus(status);
            }
        }

        private static string StatusMessage(string line)
        {
            switch (line)
            {
                case "DVC_MINER_STATUS waiting-sync": return "Waiting for Keeper to finish syncing…";
                case "DVC_MINER_STATUS waiting-peers": return "Waiting for a peer…";
                case "DVC_MINER_STATUS waiting-pool": return "Waiting for work from the LAN DVC pool…";
                case "DVC_MINER_STATUS mining": return "Mining. Use Stop to finish.";
                default: return null;
            }
        }
    }

    internal sealed class MinerWindow : Form
    {
        private const int MaxLogCharacters = 48000;
        private const int BalanceRefreshMilliseconds = 15000;
        private readonly TextBox address = new TextBox();
        private readonly ComboBox network = new ComboBox();
        private readonly NumericUpDown keeperPort = new NumericUpDown();
        private readonly ComboBox workSource = new ComboBox();
        private readonly TextBox poolEndpoint = new TextBox { Width = 156, MaxLength = 21, AccessibleName = "LAN pool IP address and port" };
        private readonly TextBox poolWorker = new TextBox { Width = 126, MaxLength = 64, AccessibleName = "Pool worker name" };
        private readonly TextBox poolPassword = new TextBox { Width = 156, MaxLength = 128, UseSystemPasswordChar = true, AccessibleName = "Pool worker password" };
        private readonly FlowLayoutPanel poolFields = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true, Visible = false };
        private readonly ComboBox engine = new ComboBox();
        private readonly ComboBox batch = new ComboBox();
        private readonly NumericUpDown cpuThreads = new NumericUpDown();
        private readonly CheckBox once = new CheckBox { Text = "Stop after one accepted block", AutoSize = true };
        private readonly CheckBox intaglio = new CheckBox { Text = "Share art seeds with Intaglio", AutoSize = true };
        private readonly Button open = new Button { Text = "&Open wallet backup…", AutoSize = true, AccessibleName = "Open wallet backup" };
        private readonly Button wallets = new Button { Text = "&Wallet Manager…", AutoSize = true };
        private readonly Button receive = new Button { Text = "&Receive DVC", AutoSize = true };
        private readonly Button send = new Button { Text = "Send D&VC", AutoSize = true };
        private readonly Button paperMaker = new Button { Text = "&Paper wallet maker", AutoSize = true };
        private readonly Button chooseKeeper = new Button { Text = "Choose &Keeper…", AutoSize = true, Margin = new Padding(2, 24, 3, 3) };
        private readonly Button start = new Button { Text = "&MINE NOW", AutoSize = true, AccessibleName = "Mine now" };
        private readonly Button stop = new Button { Text = "&Stop", AutoSize = true };
        private readonly Button benchmark = new Button { Text = "Check &hardware", AutoSize = true };
        private readonly Button chooseGpus = new Button { AutoSize = true };
        private readonly Button activity = new Button { Text = "GPU &activity", AutoSize = true, Margin = new Padding(2, 24, 3, 3) };
        private readonly Label walletAmount = new Label { AutoSize = true };
        private readonly Label walletBalanceDetail = new Label { AutoSize = true, Margin = new Padding(0, 0, 0, 3) };
        private readonly Label status = new Label { AutoSize = true, Padding = new Padding(0, 8, 0, 8) };
        private readonly Label keeperStatus = new Label { AutoSize = true, Text = "Checking local Keeper…", MaximumSize = new Size(570, 0) };
        private readonly Button saveDefault = new Button { Text = "Save as &default", AutoSize = true };
        private readonly Button loadDefault = new Button { Text = "&Load default", AutoSize = true };
        private readonly Button updates = new Button { Text = "Check for &updates", AutoSize = true };
        private readonly LinkLabel getKeeper = new LinkLabel { Text = "Get Windows Keeper", AutoSize = true, Margin = new Padding(9, 7, 3, 0) };
        private readonly Label updateStatus = new Label { AutoSize = true, Margin = new Padding(6, 7, 0, 0) };
        private readonly TextBox log = new TextBox();
        private readonly Timer logTimer = new Timer { Interval = 200 };
        private readonly Timer stopTimer = new Timer { Interval = 18000 };
        private readonly Timer balanceTimer = new Timer();
        private readonly CancellationTokenSource updateLifetime = new CancellationTokenSource();
        private readonly CancellationTokenSource keeperLifetime = new CancellationTokenSource();
        private readonly DesktopKeeperStartup keeperStartup = new DesktopKeeperStartup();
        private readonly Icon applicationIcon;
        private CancellationTokenSource balanceLookup;
        private CancellationTokenSource miningCheck;
        private PayoutAddress balancePayout;
        private int balancePort;
        private Process miner;
        private MinerOutput minerOutput;
        private string[] selectedGpuCards = new string[0];
        private bool minerUsesSelectedGpus;
        private GpuActivityWindow activityWindow;
        private string keeperBundleFolder;
        private int keeperCheck;
        private bool importing, preparingMiner, stopRequested, closeWhenStopped, checkingUpdate, installingUpdate;

        private bool UsesLanPool { get { return workSource.SelectedIndex == 1; } }

        internal MinerWindow()
        {
            Text = "Doodleverse Miner · " + DesktopMinerUpdates.CurrentVersion;
            using (var iconFile = typeof(MinerWindow).Assembly.GetManifestResourceStream("Doodleverse-Miner.ico"))
                Icon = applicationIcon = new Icon(iconFile);
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(790, 760);
            MinimumSize = new Size(650, 650);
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
            header.Controls.Add(new Label { Text = "Mine DVC with your GPU, CPU, or both.", AutoSize = true,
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
            keeperPort.Value = DesktopKeeperStartup.DefaultPort;
            keeperPort.Width = 93;
            keeperPort.AccessibleName = "Local Keeper port";
            workSource.DropDownStyle = ComboBoxStyle.DropDownList;
            workSource.AccessibleName = "Mining work source";
            workSource.Items.AddRange(new object[] { "Local Keeper", "LAN Stratum pool" });
            workSource.SelectedIndex = 0;
            workSource.Width = 145;
            engine.DropDownStyle = ComboBoxStyle.DropDownList;
            engine.AccessibleName = "Mining engine";
            engine.Items.AddRange(new object[] { "GPU", "GPU + CPU", "CPU only" });
            engine.SelectedIndex = 0;
            engine.Width = 120;
            batch.DropDownStyle = ComboBoxStyle.DropDownList;
            batch.AccessibleName = "GPU Scrypt scratch memory";
            batch.Items.AddRange(new object[] { "Eco · 16 MiB", "Balanced · 32 MiB", "High · 64 MiB", "128 MiB", "256 MiB" });
            batch.SelectedIndex = 0;
            batch.Width = 158;
            cpuThreads.Minimum = cpuThreads.Value = 1;
            cpuThreads.Maximum = MinerCommand.MaxCpuThreads;
            cpuThreads.Width = 94;
            cpuThreads.AccessibleName = "CPU workers";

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
            options.Controls.Add(ControlGroup("Work source", workSource));
            options.Controls.Add(ControlGroup("Local Keeper port", keeperPort));
            options.Controls.Add(chooseKeeper);
            poolFields.Controls.Add(ControlGroup("Pool address and port", poolEndpoint));
            poolFields.Controls.Add(ControlGroup("Worker", poolWorker));
            poolFields.Controls.Add(ControlGroup("Worker password", poolPassword));
            var hardware = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            hardware.Controls.Add(ControlGroup("Engine", engine));
            hardware.Controls.Add(ControlGroup("GPU cards", chooseGpus));
            hardware.Controls.Add(ControlGroup("GPU memory", batch));
            hardware.Controls.Add(ControlGroup("CPU workers", cpuThreads));
            hardware.Controls.Add(activity);
            keeperStatus.ForeColor = Color.FromArgb(78, 62, 87);
            keeperStatus.Padding = new Padding(2, 0, 0, 1);
            var walletTools = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            walletTools.Controls.AddRange(new Control[] { receive, send, wallets, paperMaker });

            var walletTotal = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = false,
                Margin = Padding.Empty };
            walletTotal.Controls.Add(new Label { Text = "Wallet total", AutoSize = true, Font = new Font(Font, FontStyle.Bold),
                Margin = new Padding(0, 3, 12, 3) });
            walletTotal.Controls.Add(walletAmount);
            walletBalanceDetail.ForeColor = Color.FromArgb(78, 62, 87);
            var walletBalancePanel = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2,
                Padding = new Padding(10, 5, 10, 5), BackColor = Color.FromArgb(235, 226, 240) };
            walletBalancePanel.Controls.Add(walletTotal, 0, 0);
            walletBalancePanel.Controls.Add(walletBalanceDetail, 0, 1);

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
            actions.Controls.Add(intaglio);
            stop.MinimumSize = benchmark.MinimumSize = new Size(88, 40);
            once.Margin = new Padding(9, 13, 3, 3);
            intaglio.Margin = once.Margin;

            log.Multiline = true;
            log.ReadOnly = true;
            log.Dock = DockStyle.Fill;
            log.ScrollBars = ScrollBars.Vertical;
            log.Font = new Font("Consolas", 10F);
            log.BackColor = Color.FromArgb(35, 24, 47);
            log.ForeColor = Color.FromArgb(249, 237, 250);
            log.AccessibleName = "Miner output and errors";

            var updateControls = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = true };
            updateControls.Controls.AddRange(new Control[] { saveDefault, loadDefault, updates, getKeeper, updateStatus });
            updateStatus.ForeColor = Color.FromArgb(78, 62, 87);
            var body = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 12, Padding = new Padding(15) };
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int index = 0; index < 10; index++) body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            body.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            body.Controls.Add(payout, 0, 0);
            body.Controls.Add(walletTools, 0, 1);
            body.Controls.Add(walletBalancePanel, 0, 2);
            body.Controls.Add(options, 0, 3);
            body.Controls.Add(poolFields, 0, 4);
            body.Controls.Add(hardware, 0, 5);
            body.Controls.Add(keeperStatus, 0, 6);
            body.Controls.Add(actions, 0, 7);
            body.Controls.Add(status, 0, 8);
            body.Controls.Add(new Label { Text = "Miner output", AutoSize = true, Font = new Font(Font, FontStyle.Bold) }, 0, 9);
            body.Controls.Add(log, 0, 10);
            body.Controls.Add(updateControls, 0, 11);
            var root = new TableLayoutPanel { ColumnCount = 1, RowCount = 2, Dock = DockStyle.Fill };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.Controls.Add(header, 0, 0);
            root.Controls.Add(body, 0, 1);
            Controls.Add(root);

            open.Click += ChooseBackup;
            wallets.Click += (sender, args) => OpenWalletManager();
            receive.Click += (sender, args) => OpenDvcWallet("receive");
            send.Click += (sender, args) => OpenDvcWallet("send");
            paperMaker.Click += (sender, args) => OpenPaperMaker();
            chooseKeeper.Click += ChooseKeeperFolder;
            saveDefault.Click += (sender, args) => SaveMiningDefaults();
            loadDefault.Click += (sender, args) => RestoreMiningDefaults(true);
            updates.Click += (sender, args) => CheckForUpdates(true);
            getKeeper.LinkClicked += (sender, args) => OpenInShell(
                "https://github.com/moswald14/doodletick/releases/tag/windows-keeper-0.19.21b",
                "Windows could not open the Keeper download page.");
            Shown += async (sender, args) => {
                CheckForUpdates(false);
                if (!UsesLanPool) await CheckKeeperAsync((Network)network.SelectedItem, (int)keeperPort.Value);
            };
            start.Click += (sender, args) => StartMiner(false);
            benchmark.Click += (sender, args) => StartMiner(true);
            chooseGpus.Click += (sender, args) => ChooseGpuCards();
            activity.Click += (sender, args) => OpenGpuActivity();
            engine.SelectedIndexChanged += (sender, args) => UpdateControls();
            workSource.SelectedIndexChanged += (sender, args) => {
                poolFields.Visible = UsesLanPool;
                KeeperSelectionChanged(sender, args);
                UpdateControls();
            };
            poolEndpoint.TextChanged += (sender, args) => poolPassword.Clear();
            poolWorker.TextChanged += (sender, args) => poolPassword.Clear();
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
            balanceTimer.Tick += RefreshWalletBalance;
            address.TextChanged += ResetWalletBalance;
            network.SelectedIndexChanged += ResetWalletBalance;
            keeperPort.TextChanged += ResetWalletBalance;
            network.SelectedIndexChanged += KeeperSelectionChanged;
            keeperPort.ValueChanged += KeeperSelectionChanged;
            try { keeperBundleFolder = DesktopKeeperStartup.ReadBundleFolder(); }
            catch (InvalidDataException) { keeperStatus.Text = "Use Choose Keeper to set the local Keeper folder again."; }
            catch (IOException) { keeperStatus.Text = "Use Choose Keeper to set the local Keeper folder again."; }
            catch (UnauthorizedAccessException) { keeperStatus.Text = "Use Choose Keeper to set the local Keeper folder again."; }
            status.Text = "Ready. Enter a payout address or choose one in Wallet Manager.";
            RestoreMiningDefaults(false);
            ResetWalletBalance(this, EventArgs.Empty);
            UpdateGpuSelectionLabel();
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
            bool idle = miner == null && !importing && !installingUpdate && !preparingMiner;
            address.Enabled = network.Enabled = keeperPort.Enabled = engine.Enabled = once.Enabled = intaglio.Enabled = idle;
            workSource.Enabled = poolEndpoint.Enabled = poolWorker.Enabled = poolPassword.Enabled = idle;
            saveDefault.Enabled = loadDefault.Enabled = idle;
            chooseGpus.Enabled = batch.Enabled = idle && (MiningEngine)engine.SelectedIndex != MiningEngine.Cpu;
            cpuThreads.Enabled = idle && (MiningEngine)engine.SelectedIndex != MiningEngine.Gpu;
            open.Enabled = wallets.Enabled = start.Enabled = benchmark.Enabled = chooseKeeper.Enabled = idle;
            stop.Enabled = (miner != null && !stopRequested) || (miningCheck != null && !miningCheck.IsCancellationRequested);
            updates.Enabled = !checkingUpdate;
            send.Enabled = receive.Enabled = !installingUpdate;
        }

        private void SaveMiningDefaults()
        {
            if (!saveDefault.Enabled) return;
            try
            {
                var defaults = new MiningDefaults {
                    WorkSource = UsesLanPool ? MiningDefaults.PoolSource : MiningDefaults.KeeperSource,
                    Network = ((Network)network.SelectedItem).Id,
                    Address = address.Text.Trim(),
                    KeeperPort = (int)keeperPort.Value,
                    PoolEndpoint = UsesLanPool ? poolEndpoint.Text.Trim() : null,
                    Worker = UsesLanPool ? poolWorker.Text.Trim() : null,
                    Engine = ((MiningEngine)engine.SelectedIndex).ToString().ToLowerInvariant(),
                    GpuBatch = MinerCommand.Batches[batch.SelectedIndex],
                    CpuThreads = (int)cpuThreads.Value,
                    GpuCards = selectedGpuCards,
                    Intaglio = intaglio.Checked
                };
                MiningDefaultsStore.OnThisPc().Save(defaults, UsesLanPool ? poolPassword.Text : null);
                status.Text = UsesLanPool && poolPassword.TextLength == 0
                    ? "Defaults saved. Enter the pool worker password before mining."
                    : "Mining defaults saved for this Windows user.";
            }
            catch (InvalidDataException error) { status.Text = error.Message; }
            catch (IOException) { status.Text = "Windows could not save these mining defaults."; }
            catch (UnauthorizedAccessException) { status.Text = "Windows could not save these mining defaults."; }
            catch (System.Security.Cryptography.CryptographicException)
            {
                status.Text = "Windows could not protect the pool password. Clear it to save the public settings.";
            }
        }

        private void RestoreMiningDefaults(bool requested)
        {
            try
            {
                var defaults = MiningDefaultsStore.OnThisPc().Load();
                if (defaults == null)
                {
                    if (requested) status.Text = "Save your current mining settings to create a default.";
                    return;
                }
                workSource.SelectedIndex = defaults.UsesPool ? 1 : 0;
                network.SelectedItem = Network.Find(defaults.Network);
                address.Text = defaults.Address;
                keeperPort.Value = defaults.KeeperPort;
                poolEndpoint.Text = defaults.UsesPool ? defaults.PoolEndpoint : String.Empty;
                poolWorker.Text = defaults.UsesPool ? defaults.Worker : String.Empty;
                poolPassword.Text = defaults.WorkerPassword ?? String.Empty;
                engine.SelectedIndex = (int)(MiningEngine)Enum.Parse(typeof(MiningEngine), defaults.Engine, true);
                batch.SelectedIndex = Array.IndexOf(MinerCommand.Batches, defaults.GpuBatch);
                cpuThreads.Value = defaults.CpuThreads;
                selectedGpuCards = defaults.GpuCards;
                intaglio.Checked = defaults.Intaglio;
                UpdateGpuSelectionLabel();
                UpdateControls();
                status.Text = defaults.UsesPool && defaults.WorkerPassword == null
                    ? "Pool defaults loaded. Enter the worker password before mining."
                    : "Mining defaults loaded. Select MINE NOW when ready.";
            }
            catch (InvalidDataException error) { status.Text = error.Message; }
            catch (IOException) { status.Text = "Windows could not read the saved mining defaults."; }
            catch (UnauthorizedAccessException) { status.Text = "Windows could not read the saved mining defaults."; }
        }

        private void ChooseGpuCards()
        {
            if (!chooseGpus.Enabled) return;
            using (var dialog = new GpuPickerDialog(AppDomain.CurrentDomain.BaseDirectory, selectedGpuCards) { Icon = Icon })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                selectedGpuCards = dialog.SelectedIds;
                UpdateGpuSelectionLabel();
            }
        }

        private void UpdateGpuSelectionLabel()
        {
            int count = selectedGpuCards.Length;
            string summary = count == 0 ? "Automatic" : count.ToString(CultureInfo.CurrentCulture) + (count == 1 ? " card selected" : " cards selected");
            chooseGpus.Text = count == 0 ? "Automati&c…" : summary.Replace("card", "&card") + "…";
            chooseGpus.AccessibleName = "GPU cards, " + summary;
        }

        private void OpenGpuActivity()
        {
            if (activityWindow != null && !activityWindow.IsDisposed)
            {
                activityWindow.Activate();
                return;
            }
            activityWindow = new GpuActivityWindow(() => miner == null || miner.HasExited ? (int?)null : miner.Id,
                () => minerUsesSelectedGpus) { Icon = Icon };
            activityWindow.Show(this);
        }

        private async void ChooseBackup(object sender, EventArgs args)
        {
            if (miner != null || importing) return;
            string selected = WalletFiles.ChooseBackup(this);
            if (selected == null) return;
            importing = true;
            UpdateControls();
            try
            {
                PayoutAddress payout = await Task.Run(() => PayoutAddress.FromFile(selected));
                if (!IsDisposed) SetPayout(payout);
            }
            catch (InvalidDataException error) { if (!IsDisposed) status.Text = error.Message; }
            catch (IOException) { if (!IsDisposed) status.Text = "The backup could not be opened."; }
            catch (UnauthorizedAccessException) { if (!IsDisposed) status.Text = "Windows could not read the selected backup."; }
            catch (System.Security.Cryptography.CryptographicException) { if (!IsDisposed) status.Text = "Windows could not verify the backup's public key."; }
            finally { importing = false; if (!IsDisposed) UpdateControls(); }
        }

        private void SetPayout(PayoutAddress payout)
        {
            network.SelectedItem = payout.Network;
            address.Text = payout.Address;
            status.Text = "Payout address loaded. Review the address and network before mining.";
        }

        private void ResetWalletBalance(object sender, EventArgs args)
        {
            CancelWalletBalance();
            balancePayout = null;
            string publicAddress = address.Text.Trim();
            if (publicAddress.Length == 0)
            {
                ShowWalletBalance("No wallet selected", "Choose a saved wallet or enter a public DVC payout address.");
                return;
            }
            // Read the edit text so even a port change that has not lost focus clears the old total.
            if (!Int32.TryParse(keeperPort.Text, NumberStyles.None, CultureInfo.CurrentCulture, out balancePort) ||
                balancePort < 1 || balancePort > 65535)
            {
                ShowWalletBalance("Unavailable", "Enter the port of your local Keeper.");
                return;
            }
            try { balancePayout = PayoutAddress.FromAddress(publicAddress, (Network)network.SelectedItem); }
            catch (InvalidDataException error)
            {
                ShowWalletBalance("Unavailable", error.Message);
                return;
            }
            ShowWalletBalance("Checking…", "Reading the balance from local Keeper.");
            balanceTimer.Interval = 400;
            balanceTimer.Start();
        }

        private async void RefreshWalletBalance(object sender, EventArgs args)
        {
            balanceTimer.Stop();
            var payout = balancePayout;
            if (payout == null || balanceLookup != null) return;
            var lookup = new CancellationTokenSource();
            balanceLookup = lookup;
            try
            {
                WalletBalance result = await WalletBalance.ReadAsync(payout, balancePort, lookup.Token);
                if (balanceLookup != lookup) return;
                if (result == null)
                    ShowWalletBalance("Unavailable", "Check that local Keeper is running on this port and network.");
                else if (result.Syncing)
                    ShowWalletBalance("Syncing…", "Keeper will show the balance when the node and wallet history catch up.");
                else
                {
                    string unit = payout.Network.Id == "main" ? " DVC" : " test DVC";
                    ShowWalletBalance(WalletBalance.FormatDvc(result.MaturedAtoms + result.ImmatureAtoms) + unit,
                        "Matured " + WalletBalance.FormatDvc(result.MaturedAtoms) + " · Immature " +
                        WalletBalance.FormatDvc(result.ImmatureAtoms) + " · Block " + result.Height.ToString("N0"));
                }
            }
            finally
            {
                if (balanceLookup == lookup)
                {
                    balanceLookup = null;
                    balanceTimer.Interval = BalanceRefreshMilliseconds;
                    balanceTimer.Start();
                }
                lookup.Dispose();
            }
        }

        private void ShowWalletBalance(string amount, string detail)
        {
            walletAmount.Text = amount;
            walletBalanceDetail.Text = detail;
        }

        private void CancelWalletBalance()
        {
            balanceTimer.Stop();
            var lookup = balanceLookup;
            balanceLookup = null;
            if (lookup != null) lookup.Cancel();
        }

        private void OpenWalletManager()
        {
            if (miner != null || importing) return;
            try
            {
                using (var dialog = new WalletWindow(WalletCatalog.OnThisPc(), (Network)network.SelectedItem, address.Text.Trim()) { Icon = Icon })
                    if (dialog.ShowDialog(this) == DialogResult.OK) SetPayout(dialog.SelectedPayout);
            }
            catch (IOException) { status.Text = "Windows user data folder unavailable."; }
            catch (UnauthorizedAccessException) { status.Text = "Windows user data folder unavailable."; }
        }

        private void KeeperSelectionChanged(object sender, EventArgs args)
        {
            keeperCheck++;
            keeperStatus.Text = UsesLanPool
                ? "Mining uses your LAN pool. Wallet tools use local Keeper."
                : "Keeper will be checked before mining.";
        }

        private async void ChooseKeeperFolder(object sender, EventArgs args)
        {
            string selected;
            using (var picker = new OpenFileDialog {
                Title = "Choose Start-Doodleverse.cmd in your existing Keeper folder",
                Filter = "Doodleverse Keeper launcher|Start-Doodleverse.cmd",
                CheckFileExists = true, CheckPathExists = true, RestoreDirectory = true,
                InitialDirectory = keeperBundleFolder ?? String.Empty
            })
            {
                if (picker.ShowDialog(this) != DialogResult.OK) return;
                if (!String.Equals(Path.GetFileName(picker.FileName), "Start-Doodleverse.cmd", StringComparison.OrdinalIgnoreCase))
                {
                    keeperStatus.Text = "Choose the Start-Doodleverse.cmd file from your local Keeper.";
                    return;
                }
                selected = Path.GetDirectoryName(picker.FileName);
            }

            importing = true;
            UpdateControls();
            try
            {
                keeperBundleFolder = await Task.Run(() => DesktopKeeperStartup.SaveBundleFolder(selected));
                if (!IsDisposed) await CheckKeeperAsync((Network)network.SelectedItem, (int)keeperPort.Value);
            }
            catch (InvalidDataException error) { if (!IsDisposed) keeperStatus.Text = error.Message; }
            catch (IOException) { if (!IsDisposed) keeperStatus.Text = "Windows could not save the Keeper folder."; }
            catch (UnauthorizedAccessException) { if (!IsDisposed) keeperStatus.Text = "Windows could not open or save the Keeper folder."; }
            finally { importing = false; if (!IsDisposed) UpdateControls(); }
        }

        private async Task<bool> CheckKeeperAsync(Network selected, int port, CancellationToken? waiting = null)
        {
            int check = ++keeperCheck;
            var cancellation = waiting ?? keeperLifetime.Token;
            keeperStatus.Text = "Checking local Keeper…";
            var progress = new Progress<string>(message => {
                if (!IsDisposed && keeperCheck == check) keeperStatus.Text = message;
            });
            try
            {
                var result = await keeperStartup.EnsureReadyAsync(selected, port, keeperBundleFolder, progress, cancellation);
                if (IsDisposed || cancellation.IsCancellationRequested) return false;
                if (keeperCheck == check)
                {
                    keeperCheck++;
                    keeperStatus.Text = result.Message;
                    if (result.Ready && result.Started) ResetWalletBalance(this, EventArgs.Empty);
                }
                return result.Ready;
            }
            catch (OperationCanceledException)
            {
                if (!IsDisposed && keeperCheck == check) KeeperSelectionChanged(this, EventArgs.Empty);
                return false;
            }
        }

        private async void OpenDvcWallet(string action)
        {
            int port = (int)keeperPort.Value;
            if (action == "send" && miner == null)
                await CheckKeeperAsync((Network)network.SelectedItem, port);
            if (IsDisposed || port != (int)keeperPort.Value) return;
            try { DesktopDvcWallet.Show(this, MinerCommand.KeeperUrl(port), action); }
            catch (InvalidOperationException error) { status.Text = error.Message; }
            catch (IOException) { status.Text = "Reinstall the miner or extract the complete portable ZIP to open the wallet."; }
        }

        private async void CheckForUpdates(bool interactive)
        {
            if (checkingUpdate) return;
            checkingUpdate = true;
            UpdateControls();
            var cancellation = updateLifetime.Token;
            try
            {
                if (interactive) updateStatus.Text = "Checking GitHub…";
                MinerUpdate update = await DesktopMinerUpdates.CheckAsync(cancellation);
                if (IsDisposed || cancellation.IsCancellationRequested) return;
                if (update == null)
                {
                    updateStatus.Text = interactive ? "No newer Windows release found." : String.Empty;
                    return;
                }

                updateStatus.Text = "Version " + update.Version + " is available.";
                if (!interactive) return;
                if (miner != null || importing || preparingMiner)
                {
                    updateStatus.Text = "Version " + update.Version + " is available. Finish mining or importing to install.";
                    return;
                }
                if (MessageBox.Show(this,
                    "Download version " + update.Version + " from the official Doodle Tick GitHub release?\n\n" +
                    "After verification, the miner closes and opens Windows Setup.",
                    "Doodleverse Miner update", MessageBoxButtons.YesNo, MessageBoxIcon.Information,
                    MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;

                installingUpdate = true;
                UpdateControls();
                updateStatus.Text = "Downloading and verifying setup…";
                using (var installer = await DesktopMinerUpdates.DownloadAsync(update, cancellation))
                {
                    if (await installer.LaunchAsync(cancellation, () => !IsDisposed && miner == null && !importing && !preparingMiner))
                    {
                        Close();
                        return;
                    }
                }
                if (!IsDisposed) updateStatus.Text = "The update is ready to check again.";
            }
            catch (OperationCanceledException) { }
            catch (MinerUpdateException error)
            {
                if (!IsDisposed && interactive)
                    updateStatus.Text = error.Message;
            }
            finally
            {
                checkingUpdate = installingUpdate = false;
                if (!IsDisposed) UpdateControls();
            }
        }

        private void OpenPaperMaker()
        {
            string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, WalletFiles.PaperMaker);
            if (!File.Exists(file))
            {
                status.Text = "Reinstall the miner or extract the full portable ZIP to open the paper wallet maker.";
                return;
            }
            OpenInShell(file, "Windows could not open the offline paper wallet maker.");
        }

        private void OpenInShell(string target, string error)
        {
            try { using (Process.Start(new ProcessStartInfo(target) { UseShellExecute = true, Verb = "open" })) { } }
            catch (Win32Exception) { status.Text = error; }
            catch (InvalidOperationException) { status.Text = error; }
        }

        private async void StartMiner(bool checkOnly)
        {
            if (miner != null || importing || installingUpdate || preparingMiner) return;
            Process child = null;
            preparingMiner = true;
            UpdateControls();
            try
            {
                var selected = (Network)network.SelectedItem;
                var selectedEngine = (MiningEngine)engine.SelectedIndex;
                int port = (int)keeperPort.Value;
                var pool = !checkOnly && UsesLanPool
                    ? new LanStratumSettings(poolEndpoint.Text.Trim(), poolWorker.Text.Trim(), poolPassword.Text) : null;
                var command = MinerCommand.Create(AppDomain.CurrentDomain.BaseDirectory, selected, address.Text.Trim(),
                    port, MinerCommand.Batches[batch.SelectedIndex], checkOnly, once.Checked, selectedEngine, (int)cpuThreads.Value,
                    selectedGpuCards, intaglio.Checked, pool);
                if (!checkOnly && pool == null)
                {
                    miningCheck = CancellationTokenSource.CreateLinkedTokenSource(keeperLifetime.Token);
                    UpdateControls();
                    status.Text = "Waiting for local Keeper…";
                    bool ready = await CheckKeeperAsync(selected, port, miningCheck.Token);
                    if (IsDisposed) return;
                    if (!ready || miningCheck.IsCancellationRequested)
                    {
                        status.Text = miningCheck.IsCancellationRequested ? "Mining start canceled." : "Ready to mine once Keeper connects.";
                        return;
                    }
                    miningCheck.Dispose();
                    miningCheck = null;
                    keeperStatus.Text = "Local Keeper connected.";
                }
                status.Text = checkOnly ? "Checking hardware…" : pool == null ? "Requesting work from Keeper…" : "Connecting to your LAN DVC pool…";
                AppendLog(checkOnly ? "Starting the offline " + engine.Text + " check." : "Starting Scrypt on the " + selected.Label + ".");
                child = Process.Start(command);
                if (child == null) throw new InvalidOperationException();
                miner = child;
                minerUsesSelectedGpus = selectedEngine != MiningEngine.Cpu && selectedGpuCards.Length > 0;
                preparingMiner = false;
                // Each set of callbacks retains its own output queue, even after another run starts.
                var output = new MinerOutput(!checkOnly);
                minerOutput = output;
                child.OutputDataReceived += (sender, args) => output.Add(args.Data, false);
                child.ErrorDataReceived += (sender, args) => output.Add(args.Data, true);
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
                if (exit == 0) status.Text = checkOnly ? "Hardware check finished." : "Mining finished.";
                else if (exit == 130 && stopRequested) status.Text = checkOnly ? "Hardware check stopped." : "Mining stopped.";
                else status.Text = "Miner exited with code " + exit + ". See the output below.";
            }
            catch (InvalidDataException error) { status.Text = error.Message; }
            catch (Win32Exception) { status.Text = "Windows could not start the bundled miner. Check that it was fully extracted."; }
            catch (InvalidOperationException) { status.Text = "The bundled miner could not be started or monitored."; }
            finally
            {
                if (miningCheck != null) { miningCheck.Dispose(); miningCheck = null; }
                if (child != null)
                {
                    if (!child.HasExited) TryTerminate(child);
                    child.Dispose();
                }
                miner = null;
                minerOutput = null;
                minerUsesSelectedGpus = false;
                preparingMiner = false;
                stopRequested = false;
                if (!IsDisposed)
                {
                    logTimer.Stop();
                    stopTimer.Stop();
                    UpdateControls();
                    if (closeWhenStopped) Close();
                }
            }
        }

        private void ReadLogs()
        {
            if (minerOutput != null)
                minerOutput.Drain(AppendLog, message => status.Text = message);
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
            if (miningCheck != null)
            {
                miningCheck.Cancel();
                UpdateControls();
                return;
            }
            if (miner == null || stopRequested) return;
            stopRequested = true;
            if (minerOutput != null) minerOutput.StopReportingStatus();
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
                if (activityWindow != null) activityWindow.Dispose();
                updateLifetime.Cancel();
                updateLifetime.Dispose();
                keeperLifetime.Cancel();
                keeperLifetime.Dispose();
                CancelWalletBalance();
                balanceTimer.Dispose();
                logTimer.Dispose();
                stopTimer.Dispose();
            }
            base.Dispose(disposing);
            if (disposing && applicationIcon != null) applicationIcon.Dispose();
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
