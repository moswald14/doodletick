// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DoodleverseMiner
{
    internal static class WalletFiles
    {
        internal const string PaperMaker = "Doodleverse-Paper-Wallet.html";

        internal static string ChooseBackup(IWin32Window owner)
        {
            using (var file = new OpenFileDialog { Title = "Open a Doodleverse wallet backup or address",
                Filter = "Doodleverse wallet or address (*.json)|*.json", CheckFileExists = true,
                CheckPathExists = true, RestoreDirectory = true, Multiselect = false })
                return file.ShowDialog(owner) == DialogResult.OK ? file.FileName : null;
        }
    }

    internal sealed class WalletWindow : Form
    {
        private readonly WalletCatalog catalog;
        private readonly ListView list = new ListView { View = View.Details, FullRowSelect = true, MultiSelect = false,
            HideSelection = false, Dock = DockStyle.Fill, AccessibleName = "Saved DVC payout addresses" };
        private readonly TextBox name = new TextBox { Dock = DockStyle.Fill, MaxLength = 80, AccessibleName = "Wallet name" };
        private readonly TextBox address = new TextBox { Dock = DockStyle.Fill, MaxLength = 1024, AccessibleName = "Public DVC payout address" };
        private readonly ComboBox network = new ComboBox { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList,
            AccessibleName = "Wallet network" };
        private readonly Button use = new Button { Text = "&Use for mining", AutoSize = true };
        private readonly Button copy = new Button { Text = "&Copy address", AutoSize = true };
        private readonly Button export = new Button { Text = "&Export address…", AutoSize = true };
        private readonly Button remove = new Button { Text = "&Remove from list", AutoSize = true };
        private readonly Button import = new Button { Text = "&Import from file…", AutoSize = true };
        private readonly Button save = new Button { Text = "&Save address", AutoSize = true };
        private readonly Button close = new Button { Text = "Close", AutoSize = true, DialogResult = DialogResult.Cancel };
        private readonly Label status = new Label { AutoSize = true, Padding = new Padding(0, 7, 0, 0) };
        private bool busy;

        internal PayoutAddress SelectedPayout { get; private set; }

        internal WalletWindow(WalletCatalog catalog, Network currentNetwork, string currentAddress)
        {
            this.catalog = catalog;
            Text = "Doodleverse Wallet Manager";
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;
            Size = new Size(840, 555);
            MinimumSize = new Size(670, 490);
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Segoe UI", 10F);
            BackColor = Color.FromArgb(246, 241, 248);
            ForeColor = Color.FromArgb(32, 24, 41);

            list.Columns.Add("Wallet name", 185);
            list.Columns.Add("Network", 157);
            list.Columns.Add("Public payout address", 335);
            address.Font = new Font("Consolas", 11F);
            address.Text = currentAddress;
            address.TextChanged += (sender, args) => {
                if (address.Text.Trim().Length <= 35) return;
                address.Clear();
                status.Text = "Paste only a public DVC payout address.";
            };
            network.Items.AddRange(Network.All);
            network.SelectedItem = currentNetwork;

            var banner = new Label { Text = "Saved wallets", AutoSize = true, Font = new Font("Segoe UI", 16F, FontStyle.Bold) };
            var help = new Label { Text = "Save public payout addresses here. Open Keeper wallet to unlock or send DVC.", AutoSize = true };
            var fields = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2, RowCount = 4 };
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 62));
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 38));
            fields.Controls.Add(new Label { Text = "Wallet name", AutoSize = true }, 0, 0);
            fields.Controls.Add(new Label { Text = "Network", AutoSize = true }, 1, 0);
            fields.Controls.Add(name, 0, 1);
            fields.Controls.Add(network, 1, 1);
            var addressLabel = new Label { Text = "Public DVC payout address", AutoSize = true };
            fields.Controls.Add(addressLabel, 0, 2);
            fields.SetColumnSpan(addressLabel, 2);
            fields.Controls.Add(address, 0, 3);
            fields.SetColumnSpan(address, 2);

            var root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 8, Padding = new Padding(16) };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int row = 0; row < root.RowCount; row++)
                root.RowStyles.Add(row == 2 ? new RowStyle(SizeType.Percent, 100) : new RowStyle(SizeType.AutoSize));
            root.Controls.Add(banner, 0, 0);
            root.Controls.Add(help, 0, 1);
            root.Controls.Add(list, 0, 2);
            root.Controls.Add(ButtonRow(use, copy, export, remove), 0, 3);
            root.Controls.Add(new Label { Text = "Add a wallet", AutoSize = true, Font = new Font(Font, FontStyle.Bold),
                Padding = new Padding(0, 9, 0, 0) }, 0, 4);
            root.Controls.Add(fields, 0, 5);
            root.Controls.Add(ButtonRow(import, save, close), 0, 6);
            root.Controls.Add(status, 0, 7);
            Controls.Add(root);
            CancelButton = close;

            list.SelectedIndexChanged += (sender, args) => UpdateActions();
            list.DoubleClick += (sender, args) => UseSelected();
            use.Click += (sender, args) => UseSelected();
            copy.Click += (sender, args) => CopySelected();
            export.Click += async (sender, args) => await ExportSelected();
            remove.Click += async (sender, args) => await RemoveSelected();
            import.Click += async (sender, args) => await ImportAddress();
            save.Click += async (sender, args) => await SaveAddress();
            Shown += async (sender, args) => await Run(async () => {
                ShowWallets(await Task.Run(() => catalog.Load()));
                status.Text = list.Items.Count > 0 ? "Select a wallet to use its address." : "Add a public address or import one from a file.";
            }, "Windows could not read the saved wallet list.");
            UpdateActions();
        }

        private static Control ButtonRow(params Control[] buttons)
        {
            var row = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true };
            row.Controls.AddRange(buttons);
            return row;
        }

        private SavedWallet Selected
        {
            get { return list.SelectedItems.Count == 1 ? (SavedWallet)list.SelectedItems[0].Tag : null; }
        }

        private void UpdateActions()
        {
            use.Enabled = copy.Enabled = export.Enabled = remove.Enabled = !busy && Selected != null;
            import.Enabled = save.Enabled = close.Enabled = list.Enabled = address.Enabled = name.Enabled = network.Enabled = !busy;
        }

        private void ShowWallets(List<SavedWallet> wallets, PayoutAddress select = null)
        {
            list.BeginUpdate();
            try
            {
                list.Items.Clear();
                foreach (SavedWallet wallet in wallets)
                {
                    var row = new ListViewItem(new[] { wallet.Name, wallet.Payout.Network.Label, wallet.Payout.Address }) { Tag = wallet };
                    list.Items.Add(row);
                    if (select != null && wallet.Matches(select)) { row.Selected = true; row.EnsureVisible(); }
                }
            }
            finally { list.EndUpdate(); }
        }

        private async Task Run(Func<Task> work, string fileError)
        {
            if (busy) return;
            busy = true;
            UpdateActions();
            try { await work(); }
            catch (InvalidDataException error) { status.Text = error.Message; }
            catch (IOException) { status.Text = fileError; }
            catch (UnauthorizedAccessException) { status.Text = fileError; }
            catch (CryptographicException) { status.Text = "Windows could not verify the wallet address."; }
            finally { busy = false; UpdateActions(); }
        }

        private void UseSelected()
        {
            if (busy || Selected == null) return;
            SelectedPayout = Selected.Payout;
            DialogResult = DialogResult.OK;
        }

        private void CopySelected()
        {
            if (busy || Selected == null) return;
            try
            {
                Clipboard.SetText(Selected.Payout.Address);
                status.Text = "Public payout address copied.";
            }
            catch (ExternalException) { status.Text = "The clipboard is busy. Try Copy address again."; }
        }

        private async Task ExportSelected()
        {
            if (busy || Selected == null) return;
            PayoutAddress payout = Selected.Payout;
            string target;
            using (var file = new SaveFileDialog { Title = "Export a public DVC payout address", CheckPathExists = true,
                Filter = "Doodleverse public address (*.json)|*.json", AddExtension = true, DefaultExt = "json", OverwritePrompt = false,
                FileName = "Doodleverse-" + payout.Network.Id + "-" + payout.Address + "-mining-address.json" })
            {
                if (file.ShowDialog(this) != DialogResult.OK) return;
                target = file.FileName;
            }
            await Run(async () => {
                if (File.Exists(target)) throw new InvalidDataException("Choose a new file name for the address export.");
                await Task.Run(() => payout.Export(target));
                status.Text = "Public address JSON exported.";
            }, "Windows could not save the address export. Choose a new file name.");
        }

        private async Task RemoveSelected()
        {
            if (busy || Selected == null) return;
            PayoutAddress payout = Selected.Payout;
            await Run(async () => {
                ShowWallets(await Task.Run(() => catalog.Remove(payout)));
                status.Text = "Public address removed from the list.";
            }, "Windows could not update the saved wallet list.");
        }

        private async Task ImportAddress()
        {
            if (busy) return;
            string selected = WalletFiles.ChooseBackup(this);
            if (selected == null) return;
            await Run(async () => {
                PayoutAddress payout = await Task.Run(() => PayoutAddress.FromFile(selected));
                address.Text = payout.Address;
                network.SelectedItem = payout.Network;
                status.Text = "Address imported. Give it a name and select Save address.";
            }, "Windows could not open the selected wallet file.");
        }

        private async Task SaveAddress()
        {
            if (busy) return;
            await Run(async () => {
                PayoutAddress payout = PayoutAddress.FromAddress(address.Text.Trim(), (Network)network.SelectedItem);
                string label = name.Text;
                ShowWallets(await Task.Run(() => catalog.Add(label, payout)), payout);
                name.Clear();
                status.Text = "Wallet address saved.";
            }, "Windows could not save the wallet list. Try again.");
        }

        protected override void OnFormClosing(FormClosingEventArgs args)
        {
            if (busy && args.CloseReason != CloseReason.WindowsShutDown) args.Cancel = true;
            base.OnFormClosing(args);
        }
    }
}
