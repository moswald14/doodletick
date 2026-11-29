# Doodleverse Miner setup for Windows

Open the Windows x64 setup and confirm installation for your Windows account.
After setup finishes, open **Doodleverse Miner** from the Start menu. To remove
the app, use **Doodleverse Miner** in Windows **Installed apps**.

Close the installed app and any command-line miners running from that installation
before upgrading or uninstalling. Setup can repair the same version and can replace
an older installed version. Wallet addresses and other Doodleverse data are stored
separately under the user’s Local AppData folder. Setup preserves these files.
If you added or modified files inside the program folder, setup retains the old
folder and shows its location.

## Build and check

Run on Windows with the 64-bit .NET Framework compiler and .NET Framework 4.6.2
or later. First build the [desktop miner ZIP](../DESKTOP-MINER.md). Setup
validates the release and every file against that ZIP’s receipt, and embeds the
original ZIP and the uninstaller in one executable.

From the repository root, substitute the path to the checked ZIP and choose an
unused output file.

```powershell
.\doodleverse-core\windows\installer\Build-Installer.ps1 `
    -Package .\dist\windows\Doodleverse-Miner-0.19.11b-win-x64.zip `
    -Version 0.19.11b `
    -Output .\dist\windows\Doodleverse-Miner-0.19.11b-win-x64-setup.exe `
    -Test
```

The optional checks use disposable program and shortcut folders, a separate
registry entry and a placeholder miner process. They exercise install, upgrade,
downgrade refusal, backup recovery, linked-folder rejection and uninstall. The
checks require an output folder on a volume that supports directory junctions.

## Installed files

Setup uses `%LOCALAPPDATA%\Programs\Doodleverse Miner`. It verifies a complete
staged package before replacing the previous installation. An interrupted swap
can be recovered by running setup again. The downloadable ZIP remains usable as
a portable package. Applications can open a verified setup without arguments
to show the normal interactive confirmation.
