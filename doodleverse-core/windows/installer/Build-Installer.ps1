# SPDX-License-Identifier: GPL-3.0-only
param(
    [Parameter(Mandatory)]
    [string] $Package,
    [Parameter(Mandatory)]
    [ValidatePattern('\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}[a-z]?\z')]
    [string] $Version,
    [Parameter(Mandatory)]
    [string] $Output,
    [switch] $Test
)

$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The 64-bit .NET Framework compiler is required.'
}
$inputZip = (Resolve-Path -LiteralPath $Package).ProviderPath
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
$fileName = 'Doodleverse-Miner-' + $Version + '-win-x64-setup.exe'
if ([IO.Path]::GetFileName($target) -cne $fileName -or (Test-Path -LiteralPath $target)) {
    throw "Choose a new output file named $fileName."
}
$outputFolder = [IO.Path]::GetDirectoryName($target)
[void][IO.Directory]::CreateDirectory($outputFolder)
$staging = Join-Path $outputFolder ('.miner-setup-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($staging)
$inputCopy = Join-Path $staging 'package.zip'
$buildInfo = Join-Path $staging 'BuildInfo.cs'
$uninstaller = Join-Path $staging 'Uninstall-Doodleverse-Miner.exe'
$verifier = Join-Path $staging 'Verify-Package.exe'
$tester = Join-Path $staging 'Test-Installation.exe'
$setup = Join-Path $staging $fileName
$icon = Join-Path (Split-Path -Parent $PSScriptRoot) 'Doodleverse-Miner.ico'
$sources = @('Package.cs', 'Installation.cs', 'Program.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
$checks = Join-Path $PSScriptRoot 'BuildChecks.cs'
$tests = Join-Path $PSScriptRoot 'InstallationTests.cs'
$common = @(
    '/nologo', '/warnaserror+', '/optimize+', '/platform:x64', '/codepage:65001',
    '/reference:Microsoft.CSharp.dll,System.Drawing.dll,System.IO.Compression.dll,System.Web.Extensions.dll,System.Windows.Forms.dll'
)
$manifest = '/win32manifest:' + (Join-Path $PSScriptRoot 'Setup.manifest')
$gui = @('/target:winexe', '/main:DoodleverseMinerSetup.Program', "/win32icon:$icon", $manifest)
$resource = @("/resource:$inputCopy,Doodleverse-Miner.zip", "/resource:$uninstaller,Doodleverse-Miner-Uninstaller.exe")
$numeric = ([regex]::Match($Version, '[0-9.]+')).Value + '.0'

try {
    [IO.File]::Copy($inputZip, $inputCopy, $false)
    [IO.File]::WriteAllText($buildInfo, @"
using System.Reflection;
using System.Runtime.Versioning;
#if UNINSTALLER
[assembly: AssemblyTitle("Doodleverse Miner Uninstaller")]
#else
[assembly: AssemblyTitle("Doodleverse Miner Setup")]
#endif
[assembly: AssemblyCompany("Doodleverse")]
[assembly: AssemblyProduct("Doodleverse Miner")]
[assembly: AssemblyVersion("$numeric")]
[assembly: AssemblyFileVersion("$numeric")]
[assembly: AssemblyInformationalVersion("$Version")]
[assembly: TargetFramework(".NETFramework,Version=v4.6.2")]
namespace DoodleverseMinerSetup { internal static class BuildInfo { internal const string Release = "$Version"; } }
"@)
    & $compiler @common '/target:exe' '/main:DoodleverseMinerSetup.BuildChecks' "/out:$verifier" @sources $buildInfo $checks
    if ($LASTEXITCODE -ne 0) { throw 'The ZIP verifier did not compile.' }
    & $verifier $inputCopy
    if ($LASTEXITCODE -ne 0) { throw 'The desktop miner ZIP did not pass verification.' }

    & $compiler @common @gui '/define:UNINSTALLER' "/out:$uninstaller" @sources $buildInfo
    if ($LASTEXITCODE -ne 0) { throw 'The Windows uninstaller did not compile.' }
    & $compiler @common @gui @resource "/out:$setup" @sources $buildInfo
    if ($LASTEXITCODE -ne 0) { throw 'The Windows installer did not compile.' }

    if ($Test) {
        & $compiler @common '/target:exe' '/main:DoodleverseMinerSetup.InstallationTests' $manifest "/out:$tester" @sources $buildInfo $tests
        if ($LASTEXITCODE -ne 0) { throw 'The Windows installer checks did not compile.' }
        & $tester $inputCopy $uninstaller
        if ($LASTEXITCODE -ne 0) { throw 'The Windows installer checks failed.' }
        $junctionTarget = Join-Path $staging 'junction-target'
        $junction = Join-Path $staging 'junction'
        [void][IO.Directory]::CreateDirectory($junctionTarget)
        try {
            [void](New-Item -ItemType Junction -Path $junction -Value $junctionTarget)
            & $tester '--reject-linked' $junction
            if ($LASTEXITCODE -ne 0) { throw 'The linked-path rejection check failed.' }
        }
        finally {
            if ([IO.Directory]::Exists($junction)) { [IO.Directory]::Delete($junction) }
            [IO.Directory]::Delete($junctionTarget)
        }
    }
    [IO.File]::Move($setup, $target)
    Write-Output $target
}
finally {
    foreach ($file in @($setup, $tester, $verifier, $uninstaller, $buildInfo, $inputCopy)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
    }
    [IO.Directory]::Delete($staging)
}
