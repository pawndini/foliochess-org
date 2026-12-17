$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$runtime = (Resolve-Path -LiteralPath 'release/win-unpacked').Path
$icon = (Resolve-Path -LiteralPath 'release/.icon-ico/icon.ico').Path
$archive = Join-Path $PSScriptRoot 'release/runtime.zip'
if (Test-Path -LiteralPath $archive) {
    Remove-Item -LiteralPath $archive
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($runtime, $archive, 'Optimal', $false)
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
$versionSource = Join-Path $PSScriptRoot 'release/BuildId.cs'
('internal static class BuildId {{ internal const string Version = "{0}"; }}' -f $hash.Substring(0, 24)) |
    Set-Content -LiteralPath $versionSource -Encoding ascii

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$output = Join-Path $PSScriptRoot 'release/FolioChess.exe'
$options = @(
    '/nologo', '/optimize+', '/target:winexe', '/platform:x64', "/win32icon:$icon", "/out:$output",
    "/resource:$archive,FolioChess.Runtime", '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll', '/reference:System.Windows.Forms.dll',
    (Join-Path $PSScriptRoot 'Launcher.cs'), $versionSource
)
& $compiler @options
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Get-Item -LiteralPath $output
