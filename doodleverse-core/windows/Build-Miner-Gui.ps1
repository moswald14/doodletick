# SPDX-License-Identifier: GPL-3.0-only
param(
    [Parameter(Mandatory)]
    [string] $Output,
    [Parameter(Mandatory)]
    [string] $WebView2Package,
    [switch] $Test
)

$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The .NET Framework compiler is needed to build the desktop miner on Windows.'
}

$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if (Test-Path -LiteralPath $target) { throw 'Choose a new output file.' }
$targetDirectory = [IO.Path]::GetDirectoryName($target)
[void][IO.Directory]::CreateDirectory($targetDirectory)
. (Join-Path $PSScriptRoot 'WebView2-Sdk.ps1')
Install-WebView2Sdk -ArchivePath $WebView2Package -OutputDirectory $targetDirectory
$icon = Join-Path $PSScriptRoot 'Doodleverse-Miner.ico'
$common = @(
    '/nologo',
    '/warnaserror+',
    '/optimize+',
    '/platform:x64',
    '/codepage:65001',
    '/reference:System.Drawing.dll,System.Net.Http.dll,System.Numerics.dll,System.Runtime.Serialization.dll,System.Security.dll,System.Windows.Forms.dll,System.Xml.dll',
    ('/reference:' + (Join-Path $targetDirectory 'Microsoft.Web.WebView2.Core.dll')),
    ('/reference:' + (Join-Path $targetDirectory 'Microsoft.Web.WebView2.WinForms.dll')),
    "/win32icon:$icon",
    "/resource:$icon,Doodleverse-Miner.ico"
)
$sources = @(
    (Join-Path $PSScriptRoot 'DesktopMinerInput.cs'),
    (Join-Path $PSScriptRoot 'DesktopMinerWindow.cs'),
    (Join-Path $PSScriptRoot 'DesktopMiningDefaults.cs'),
    (Join-Path $PSScriptRoot 'DesktopGpuPicker.cs'),
    (Join-Path $PSScriptRoot 'DesktopGpuActivity.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletBalance.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletCatalog.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletWindow.cs'),
    (Join-Path $PSScriptRoot 'DesktopDvcWallet.cs'),
    (Join-Path $PSScriptRoot 'DesktopKeeperStartup.cs'),
    (Join-Path $PSScriptRoot 'DesktopMinerUpdates.cs')
)

if ($Test) {
    $checkFile = Join-Path $targetDirectory ("doodleverse-desktop-tests-" + [Guid]::NewGuid() + ".exe")
    $testSources = @(
        (Join-Path $PSScriptRoot 'DesktopMinerTests.cs'),
        (Join-Path $PSScriptRoot 'DesktopMinerUpdateTests.cs'),
        (Join-Path $PSScriptRoot 'DesktopKeeperStartupTests.cs'),
        (Join-Path $PSScriptRoot 'DesktopDvcWalletTests.cs')
    )
    try {
        & $compiler @common '/target:exe' '/main:DoodleverseMiner.DesktopMinerTests' "/out:$checkFile" @sources @testSources
        if ($LASTEXITCODE -ne 0) { throw 'The desktop miner tests did not compile.' }
        & $checkFile
        if ($LASTEXITCODE -ne 0) { throw 'The desktop miner tests failed.' }
    }
    finally {
        if (Test-Path -LiteralPath $checkFile -PathType Leaf) { Remove-Item -LiteralPath $checkFile }
    }
}

& $compiler @common '/target:winexe' '/main:DoodleverseMiner.MinerWindow' "/out:$target" @sources
if ($LASTEXITCODE -ne 0) { throw 'The desktop miner did not compile.' }
Write-Output $target
