# SPDX-License-Identifier: GPL-3.0-only

function Install-WebView2Sdk {
    param(
        [Parameter(Mandatory)]
        [string] $ArchivePath,
        [Parameter(Mandatory)]
        [string] $OutputDirectory
    )

    # Use a previously verified NuGet archive. No downloads or installers run here.
    $pins = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'WebView2-Sdk.lock.json') -Raw | ConvertFrom-Json
    if (-not (Test-Path -LiteralPath $ArchivePath -PathType Leaf)) {
        throw "Supply the pinned $($pins.archive) WebView2 SDK archive."
    }
    $source = (Resolve-Path -LiteralPath $ArchivePath).ProviderPath
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ine $pins.sha256) {
        throw 'The WebView2 SDK archive differs from its verified SHA-256.'
    }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [IO.Compression.ZipFile]::OpenRead($source)
    $hash = [Security.Cryptography.SHA256]::Create()
    $payloads = [ordered]@{}
    try {
        foreach ($file in $pins.files.PSObject.Properties) {
            $entry = $archive.GetEntry($file.Value.entry)
            if ($null -eq $entry) { throw "Missing WebView2 SDK entry $($file.Value.entry)." }
            $stream = $entry.Open()
            $buffer = New-Object IO.MemoryStream
            try {
                $stream.CopyTo($buffer)
                $bytes = $buffer.ToArray()
                $digest = [BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-', '')
                if ($digest -ine $file.Value.sha256) { throw "Incorrect WebView2 SDK file $($file.Name)." }
                $payloads.Add($file.Name, $bytes)
            }
            finally {
                $buffer.Dispose()
                $stream.Dispose()
            }
        }
    }
    finally {
        $hash.Dispose()
        $archive.Dispose()
    }

    [void][IO.Directory]::CreateDirectory($OutputDirectory)
    foreach ($name in $payloads.Keys) {
        if (Test-Path -LiteralPath (Join-Path $OutputDirectory $name)) { throw 'Choose an empty WebView2 staging folder.' }
    }
    foreach ($name in $payloads.Keys) {
        $stream = [IO.File]::Open((Join-Path $OutputDirectory $name), [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
        try { $stream.Write($payloads[$name], 0, $payloads[$name].Length) }
        finally { $stream.Dispose() }
    }
}
