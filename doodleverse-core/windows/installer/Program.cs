// SPDX-License-Identifier: GPL-3.0-only
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace DoodleverseMinerSetup
{
    internal static class Program
    {
        private const string WorkerPrefix = "Doodleverse-Miner-Uninstall-";
#if UNINSTALLER
        private const string Title = "Uninstall Doodleverse Miner";
#else
        private const string Title = "Doodleverse Miner Setup";
#endif

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            try
            {
                if (args.Length != 0) throw new ArgumentException("Open this program without command-line options.");
                var installation = Installation.ForCurrentUser();
#if UNINSTALLER
                var executable = typeof(Program).Assembly.Location;
                string temp = Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar);
                if (String.Equals(executable, installation.Uninstaller, StringComparison.OrdinalIgnoreCase))
                {
                    Package.RequireUnlinked(executable);
                    LaunchRemovalWorker(executable, temp);
                    return 0;
                }
                string name = Path.GetFileNameWithoutExtension(executable);
                Guid token;
                if (!String.Equals(Path.GetDirectoryName(executable), temp, StringComparison.OrdinalIgnoreCase) ||
                    !name.StartsWith(WorkerPrefix, StringComparison.Ordinal) || !Guid.TryParseExact(name.Substring(WorkerPrefix.Length), "N", out token))
                    throw new IOException("Open Uninstall from the Doodleverse Miner entry in Windows Installed Apps.");
                var confirmation = "Remove Doodleverse Miner from this Windows account?\n\nYour wallet addresses and other Doodleverse data will be kept.";
                Func<string[]> operation = () => installation.Uninstall(BuildInfo.Release);
                return ShowOperation(confirmation, "Removing Doodleverse Miner…", "Doodleverse Miner was removed.", operation);
#else
                var confirmation = "Install Doodleverse Miner " + BuildInfo.Release + " for this Windows account?\n\n" + installation.Root +
                    "\n\nClose the installed miner and any terminals using it before continuing.";
                Func<string[]> operation = () =>
                {
                    var assembly = typeof(Program).Assembly;
                    using (var zip = assembly.GetManifestResourceStream(Package.ZipResource))
                    using (var uninstaller = assembly.GetManifestResourceStream(Package.UninstallerResource))
                        return installation.Install(zip, uninstaller, BuildInfo.Release);
                };
                return ShowOperation(confirmation, "Installing Doodleverse Miner…", "Doodleverse Miner " + BuildInfo.Release +
                    " is ready. Open Doodleverse Miner from the Start menu.", operation);
#endif
            }
            catch (Exception error)
            {
                ShowError(null, error);
                return 1;
            }
        }

#if UNINSTALLER
        private static void LaunchRemovalWorker(string executable, string temp)
        {
            // Work from a temporary copy so Windows can remove the installed executable.
            string worker = Path.Combine(temp, WorkerPrefix + Guid.NewGuid().ToString("N") + ".exe");
            Package.RequireUnlinked(worker);
            File.Copy(executable, worker, false);
            try
            {
                using (var process = Process.Start(new ProcessStartInfo(worker) { UseShellExecute = false, WorkingDirectory = temp }))
                    if (process == null) throw new IOException("Windows did not start the uninstaller.");
            }
            catch
            {
                File.Delete(worker);
                throw;
            }
        }
#endif

        private static int ShowOperation(string confirmation, string activity, string completion, Func<string[]> operation)
        {
            if (MessageBox.Show(confirmation, Title, MessageBoxButtons.OKCancel, MessageBoxIcon.Question,
                MessageBoxDefaultButton.Button2) != DialogResult.OK) return 2;
            int status = 1;
            bool finished = false;
            using (var form = new Form {
                Text = Title, ClientSize = new Size(410, 100), StartPosition = FormStartPosition.CenterScreen,
                FormBorderStyle = FormBorderStyle.FixedDialog, ControlBox = false, AutoScaleMode = AutoScaleMode.Font
            })
            using (var label = new Label { Text = activity, Dock = DockStyle.Top, Height = 32 })
            using (var progress = new ProgressBar { Dock = DockStyle.Top, Height = 20, Style = ProgressBarStyle.Marquee })
            {
                form.Padding = new Padding(20);
                form.Controls.Add(progress);
                form.Controls.Add(label);
                form.FormClosing += (sender, args) => { if (!finished) args.Cancel = true; };
                form.Shown += async (sender, args) =>
                {
                    try
                    {
                        var retained = await Task.Run(operation);
                        string result = completion;
                        if (retained.Length > 0) result += "\n\nFind the previous files at\n\n" + String.Join("\n", retained);
                        MessageBox.Show(form, result, Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
                        status = 0;
                    }
                    catch (Exception error) { ShowError(form, error); }
                    finally
                    {
                        finished = true;
                        form.Close();
                    }
                };
                Application.Run(form);
            }
            return status;
        }

        private static void ShowError(IWin32Window owner, Exception error)
        {
            MessageBox.Show(owner, error.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
