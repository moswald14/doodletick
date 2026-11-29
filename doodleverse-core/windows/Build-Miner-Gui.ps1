# SPDX-License-Identifier: GPL-3.0-only
param(
    [Parameter(Mandatory)]
    [string] $Output,
    [switch] $Test
)

$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The .NET Framework compiler is needed to build the desktop miner on Windows.'
}

$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if (Test-Path -LiteralPath $target) { throw 'Choose a new output file.' }
$icon = Join-Path $PSScriptRoot 'Doodleverse-Miner.ico'
$common = @(
    '/nologo',
    '/warnaserror+',
    '/optimize+',
    '/platform:x64',
    '/codepage:65001',
    '/reference:System.Drawing.dll,System.Net.Http.dll,System.Numerics.dll,System.Runtime.Serialization.dll,System.Windows.Forms.dll,System.Xml.dll',
    "/win32icon:$icon",
    "/resource:$icon,Doodleverse-Miner.ico"
)
$sources = @(
    (Join-Path $PSScriptRoot 'DesktopMinerInput.cs'),
    (Join-Path $PSScriptRoot 'DesktopMinerWindow.cs'),
    (Join-Path $PSScriptRoot 'DesktopGpuActivity.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletBalance.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletCatalog.cs'),
    (Join-Path $PSScriptRoot 'DesktopWalletWindow.cs')
)

if ($Test) {
    $checkFile = Join-Path ([IO.Path]::GetTempPath()) ("doodleverse-desktop-" + [Guid]::NewGuid() + ".exe")
    try {
        & $compiler @common '/target:exe' '/main:DoodleverseMiner.DesktopMinerTests' "/out:$checkFile" @sources (Join-Path $PSScriptRoot 'DesktopMinerTests.cs')
        if ($LASTEXITCODE -ne 0) { throw 'The desktop miner tests did not compile.' }
        & $checkFile
        if ($LASTEXITCODE -ne 0) { throw 'The desktop miner tests failed.' }
    }
    finally {
        if (Test-Path -LiteralPath $checkFile -PathType Leaf) { Remove-Item -LiteralPath $checkFile }
    }
}

[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
& $compiler @common '/target:winexe' '/main:DoodleverseMiner.MinerWindow' "/out:$target" @sources
if ($LASTEXITCODE -ne 0) { throw 'The desktop miner did not compile.' }
Write-Output $target
