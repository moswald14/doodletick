# SPDX-License-Identifier: GPL-3.0-only
param(
    [Parameter(Mandatory)]
    [string] $Output
)

$ErrorActionPreference = 'Stop'
$target = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output))
if ([IO.Path]::GetExtension($target) -ine '.exe' -or (Test-Path -LiteralPath $target)) {
    throw 'Choose a new .exe output file.'
}

$programFiles32 = ${env:ProgramFiles(x86)}
$vswhere = Join-Path $programFiles32 'Microsoft Visual Studio\Installer\vswhere.exe'
if (-not (Test-Path -LiteralPath $vswhere -PathType Leaf)) {
    throw 'Visual Studio Build Tools with the x64 C++ tools are required.'
}
$installation = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if ($LASTEXITCODE -ne 0 -or -not $installation) {
    throw 'Visual Studio Build Tools with the x64 C++ tools are required.'
}
$versionFile = Join-Path $installation 'VC\Auxiliary\Build\Microsoft.VCToolsVersion.default.txt'
$toolVersion = [IO.File]::ReadAllText($versionFile).Trim()
$toolRoot = Join-Path $installation "VC\Tools\MSVC\$toolVersion"
$compiler = Join-Path $toolRoot 'bin\Hostx64\x64\cl.exe'
if (-not (Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'The installed Visual Studio C++ tools do not include the x64 compiler.'
}

$kitsRoot = $env:WindowsSdkDir
if (-not $kitsRoot) {
    $kitsRoot = Join-Path $programFiles32 'Windows Kits\10'
}
$kitsInclude = Join-Path $kitsRoot 'Include'
if (-not (Test-Path -LiteralPath $kitsInclude -PathType Container)) {
    throw 'Install a Windows 10 or 11 SDK with x64 libraries and the HLSL compiler.'
}
$sdk = Get-ChildItem -LiteralPath $kitsInclude -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
    Sort-Object { [Version]$_.Name } -Descending |
    Where-Object {
        (Test-Path -LiteralPath (Join-Path $kitsRoot "bin\$($_.Name)\x64\fxc.exe") -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $kitsRoot "Lib\$($_.Name)\um\x64\d3d11.lib") -PathType Leaf) -and
        (Test-Path -LiteralPath (Join-Path $kitsRoot "Lib\$($_.Name)\ucrt\x64\libucrt.lib") -PathType Leaf)
    } |
    Select-Object -First 1
if (-not $sdk) {
    throw 'Install a Windows 10 or 11 SDK with x64 libraries and the HLSL compiler.'
}
$fxc = Join-Path $kitsRoot "bin\$($sdk.Name)\x64\fxc.exe"
$sdkLib = Join-Path $kitsRoot "Lib\$($sdk.Name)"

$destination = [IO.Path]::GetDirectoryName($target)
$stage = [IO.Path]::GetFullPath((Join-Path $destination ('.native-gpu-build-' + [Guid]::NewGuid())))
if ([IO.Directory]::GetParent($stage).FullName -ne $destination) {
    throw 'Could not create a build folder beside the output file.'
}
[void][IO.Directory]::CreateDirectory($stage)
$shader = Join-Path $stage 'NativeScryptBytecode.h'
$build = Join-Path $stage 'NativeGpu.exe'
$object = Join-Path $stage 'NativeGpu.obj'
try {
    & $fxc /nologo /WX /O3 /T cs_5_0 /E search /Vn NativeScryptBytecode /Fh $shader (Join-Path $PSScriptRoot 'NativeScrypt.hlsl')
    if ($LASTEXITCODE -ne 0) { throw 'The native Scrypt shader did not compile.' }

    $arguments = @(
        '/nologo', '/std:c++17', '/EHsc', '/utf-8', '/W4', '/WX', '/O2', '/MT', '/X',
        '/DWIN32_LEAN_AND_MEAN', '/DNOMINMAX',
        "/I$stage", ('/I' + (Join-Path $toolRoot 'include')),
        ('/I' + (Join-Path $sdk.FullName 'um')),
        ('/I' + (Join-Path $sdk.FullName 'shared')),
        ('/I' + (Join-Path $sdk.FullName 'ucrt')),
        ('/I' + (Join-Path $sdk.FullName 'winrt')),
        "/Fo$object", "/Fe$build", (Join-Path $PSScriptRoot 'NativeGpu.cpp'),
        '/link', '/INCREMENTAL:NO', '/MACHINE:X64',
        ('/LIBPATH:' + (Join-Path $toolRoot 'lib\x64')),
        ('/LIBPATH:' + (Join-Path $sdkLib 'um\x64')),
        ('/LIBPATH:' + (Join-Path $sdkLib 'ucrt\x64')),
        'd3d11.lib', 'dxgi.lib'
    )
    & $compiler @arguments
    if ($LASTEXITCODE -ne 0) { throw 'The native GPU worker did not compile.' }
    [IO.File]::Move($build, $target)
}
finally {
    Remove-Item -LiteralPath $shader,$build,$object -ErrorAction SilentlyContinue
    [IO.Directory]::Delete($stage)
}
Write-Output $target
