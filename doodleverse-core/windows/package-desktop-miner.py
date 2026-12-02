# SPDX-License-Identifier: GPL-3.0-only
"""Package a checked Windows miner build and its corresponding source."""

import argparse
from hashlib import file_digest, sha256
import json
from pathlib import Path
import re
import shutil
import zipfile


WINDOWS = Path(__file__).resolve().parent
REPOSITORY = WINDOWS.parents[1]
DENO_VERSION = '2.9.8'
DENO_SHA256 = '924397800533d3eb0ed0c889b20ad70e18b970d93acd8135bc043f425e528266'
DENO_LICENSE_SHA256 = 'f62497fffecc0852960c8d3e6934b9db86d16396e9b604072e923892cae3a588'


def digest(file):
    with file.open('rb') as stream:
        return file_digest(stream, 'sha256').hexdigest()


def package(args):
    if not re.fullmatch(r'0\.\d+\.\d+b', args.version):
        raise ValueError('Use a numbered Windows miner beta version, such as 0.19.10b.')
    version_source = (WINDOWS / 'DesktopMinerUpdates.cs').read_text(encoding='utf-8')
    if f'CurrentVersion = "{args.version}";' not in version_source:
        raise ValueError('The version must match the Windows miner source.')
    roots = {
        'Doodleverse-Miner.exe': args.build / 'Doodleverse-Miner.exe',
        'Doodleverse-Gpu.exe': args.build / 'Doodleverse-Gpu.exe',
        'Mine-Doodleverse.cmd': WINDOWS / 'Mine-Doodleverse.cmd',
        'README.md': WINDOWS / 'DESKTOP-MINER.md',
        'COMMAND-LINE.md': WINDOWS / 'COMMAND-LINE.md',
        'MOBILE-WALLETS.md': WINDOWS / 'MOBILE-WALLETS.md',
        'Doodleverse-Paper-Wallet.html': REPOSITORY / 'keeper/public/scrypt-paper-wallet.html',
        'runtime/deno.exe': args.deno_input / 'deno.exe',
        'runtime/Deno-LICENSE.md': args.deno_input / 'Deno-LICENSE.md',
        'keeper/dvc-scrypt-protocol.mjs': REPOSITORY / 'keeper/dvc-scrypt-protocol.mjs',
        'keeper/public/dvc-scrypt-miner.mjs': REPOSITORY / 'keeper/public/dvc-scrypt-miner.mjs',
        'LICENSE': REPOSITORY / 'LICENSE',
        'THIRD_PARTY_NOTICES.md': REPOSITORY / 'THIRD_PARTY_NOTICES.md',
    }
    webview_files = (
        'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
        'WebView2Loader.dll', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt',
    )
    roots.update({name: args.build / name for name in webview_files})
    for name in ('scrypt-wallet.html', 'scrypt-wallet.css', 'scrypt-wallet-ui.mjs', 'scrypt-wallet-core.mjs',
                 'scrypt-wallet-crypto.mjs', 'scrypt-wallet-crypto-notices.txt', 'recipient-crypto.mjs',
                 'recipient-crypto-notices.txt', 'dvc-core.mjs', 'logo.svg'):
        roots[f'keeper/public/{name}'] = REPOSITORY / 'keeper/public' / name
    source_files = (
        'Build-Miner-Gui.ps1', 'Build-Native-Gpu.ps1', 'WebView2-Sdk.ps1', 'WebView2-Sdk.lock.json', Path(__file__).name,
        'DesktopMinerInput.cs', 'DesktopMinerWindow.cs', 'DesktopMiningDefaults.cs', 'DesktopMinerTests.cs',
        'DesktopGpuActivity.cs', 'DesktopGpuPicker.cs', 'DesktopWalletCatalog.cs', 'DesktopWalletWindow.cs',
        'DesktopWalletBalance.cs', 'DesktopDvcWallet.cs', 'DesktopDvcWalletTests.cs', 'DesktopMinerUpdates.cs',
        'DesktopKeeperStartup.cs', 'DesktopKeeperStartupTests.cs',
        'DesktopMinerUpdateTests.cs', 'Doodleverse-Miner.ico', 'mine-scrypt-cli.mjs', 'intaglio-feed.mjs',
        'dvc-stratum-client.mjs', 'launch-dvc-stratum.mjs',
        'desktop-gpu-round.mjs', 'NativeGpu.cpp', 'NativeScrypt.hlsl', 'scrypt-cpu-round.mjs', 'scrypt-cpu-worker.mjs',
    )
    roots.update({f'doodleverse-core/windows/{name}': WINDOWS / name for name in source_files})
    crypto_sources = (
        'README.md', 'SCRYPT-WALLET.md', 'package.json', 'package-lock.json', 'entry.mjs',
        'build.mjs', 'scrypt-wallet-entry.mjs', 'build-scrypt-wallet.mjs', 'build-paper-wallet.mjs',
        'source-inputs.json', 'scrypt-wallet-source-inputs.json',
    )
    roots.update({f'crypto-vendor/{name}': REPOSITORY / 'crypto-vendor' / name for name in crypto_sources})
    paper_source = REPOSITORY / 'keeper/paper-wallet'
    roots.update({f'keeper/paper-wallet/{source.name}': source for source in paper_source.iterdir() if source.is_file()})
    installer_sources = sorted(source for source in (WINDOWS / 'installer').iterdir()
                               if source.name in {'LICENSE', 'README.md'} or source.suffix in {'.ps1', '.cs', '.manifest'})
    if not any(source.name == 'Build-Installer.ps1' for source in installer_sources):
        raise ValueError('The setup source is missing.')
    roots.update({f'doodleverse-core/windows/installer/{source.name}': source for source in installer_sources})

    file_hashes = {}
    for name, source in sorted(roots.items()):
        if not source.is_file() or source.is_symlink():
            raise ValueError(f'Expected a regular build file at {source}')
        file_hashes[name] = digest(source)
    if file_hashes['runtime/deno.exe'] != DENO_SHA256 or file_hashes['runtime/Deno-LICENSE.md'] != DENO_LICENSE_SHA256:
        raise ValueError('The Windows Deno executable or its license differs from the pinned upstream file.')
    webview_lock = json.loads((WINDOWS / 'WebView2-Sdk.lock.json').read_text(encoding='utf-8'))['files']
    if any(file_hashes[name] != webview_lock[name]['sha256'] for name in webview_files):
        raise ValueError('The WebView2 files differ from the pinned Microsoft SDK.')

    args.output.mkdir(parents=True, exist_ok=False)
    app = args.output / 'extracted' / 'Doodleverse-Miner'
    for name, source in roots.items():
        output = app / name
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, output)
    receipt = {
        'release': args.version,
        'keeperRelease': json.loads((REPOSITORY / 'keeper/package.json').read_text(encoding='utf-8'))['release'],
        'runtime': {'name': 'Deno', 'version': DENO_VERSION, 'sha256': DENO_SHA256},
        'filesSha256': file_hashes,
    }
    receipt_file = app / 'provenance/bundle.json'
    receipt_file.parent.mkdir()
    receipt_file.write_text(json.dumps(receipt, indent=2) + '\n', encoding='utf-8')

    archive = args.output / f'Doodleverse-Miner-{args.version}-win-x64.zip'
    with zipfile.ZipFile(archive, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as output:
        for file in sorted((*roots, 'provenance/bundle.json')):
            output.write(app / file, f'Doodleverse-Miner/{file}')
    with zipfile.ZipFile(archive) as checked:
        if checked.testzip() or len(checked.infolist()) != len(roots) + 1:
            raise ValueError('The portable Windows package failed archive verification.')
        for file, expected in file_hashes.items():
            if sha256(checked.read(f'Doodleverse-Miner/{file}')).hexdigest() != expected:
                raise ValueError(f'The portable Windows package changed {file}.')
    print(archive)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--version', required=True)
    parser.add_argument('--build', type=Path, required=True, help='Directory containing the checked GUI and GPU helper builds')
    parser.add_argument('--deno-input', type=Path, required=True, help='Directory with the pinned Deno executable and license')
    parser.add_argument('--output', type=Path, required=True, help='New package output directory')
    args = parser.parse_args()
    try:
        package(args)
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
