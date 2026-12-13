# Prepares an ASIO build of LoopStudio (feature "asio" of src-tauri): downloads Steinberg's
# ASIO SDK (GPLv3 option since October 2025) to .installer\asio-sdk and points CPAL_ASIO_DIR at
# it, and finds LLVM, which the ASIO bindings need (bindgen). Dot-source it:
#   . .\scripts\setup-asio.ps1
#   npm.cmd run tauri dev -- --features asio
# (npm.cmd, not npm: the PowerShell shim npm.ps1 swallows the first "--".)
# On Windows the build scripts and scripts\dev.ps1 do this on their own.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
# Work folders (.wt\<name>) use the SDK of the main folder, so it is downloaded only once.
$main = $root
try {
    $common = git -C $root rev-parse --path-format=absolute --git-common-dir 2>$null
    if ($LASTEXITCODE -eq 0 -and $common) { $main = Split-Path -Parent $common }
} catch {
    # Without git: the SDK goes into this folder.
}
$header = $null
foreach ($candidate in @($root, $main) | Select-Object -Unique) {
    $header = Get-ChildItem -Path (Join-Path $candidate '.installer\asio-sdk') -Recurse -Filter 'asio.h' -ErrorAction SilentlyContinue |
        Where-Object { $_.Directory.Name -eq 'common' } | Select-Object -First 1
    if ($header) { break }
}
$sdkRoot = Join-Path $main '.installer\asio-sdk'
if (-not $header) {
    New-Item -ItemType Directory -Force $sdkRoot | Out-Null
    $zip = Join-Path $sdkRoot 'asiosdk.zip'
    Write-Host 'ASIO-SDK wird von steinberg.net geladen ...'
    # steinberg.net/asiosdk leads to the current SDK archive.
    Invoke-WebRequest -Uri 'https://www.steinberg.net/asiosdk' -OutFile $zip -UseBasicParsing
    Expand-Archive -LiteralPath $zip -DestinationPath $sdkRoot -Force
    Remove-Item -LiteralPath $zip
    $header = Get-ChildItem -Path $sdkRoot -Recurse -Filter 'asio.h' |
        Where-Object { $_.Directory.Name -eq 'common' } | Select-Object -First 1
    if (-not $header) { throw "Im ASIO-SDK unter $sdkRoot fehlt common\asio.h." }
}
$env:CPAL_ASIO_DIR = $header.Directory.Parent.FullName
Write-Host "CPAL_ASIO_DIR = $env:CPAL_ASIO_DIR"

# ASIO SDK 2.3.5 (December 2026) includes its headers relative to the SDK root
# ("host/pc/asiolist.h"), but asio-sys 0.4 passes only host, common and host/pc. The SDK root is
# added for cl.exe (CL) and bindgen. Forward slashes: bindgen splits BINDGEN_EXTRA_CLANG_ARGS like
# a shell and would drop the backslashes. Harmless with SDK 2.3.4.
$asioInclude = $env:CPAL_ASIO_DIR.Replace('\', '/')
if ("$env:CL" -notlike "*$asioInclude*") { $env:CL = "$env:CL /I`"$asioInclude`"".Trim() }
if ("$env:BINDGEN_EXTRA_CLANG_ARGS" -notlike "*$asioInclude*") {
    $env:BINDGEN_EXTRA_CLANG_ARGS = "$env:BINDGEN_EXTRA_CLANG_ARGS -I$asioInclude".Trim()
}

# Newer Visual Studio STLs (e.g. MSVC 14.52 on the GitHub runners) refuse any clang older than
# the one they were made for (error STL1000), even though bindgen only reads the headers. The
# official escape hatch lets an older LLVM (winget, runner image) parse them anyway.
$stlMismatch = '-D_ALLOW_COMPILER_AND_STL_VERSION_MISMATCH'
if ("$env:BINDGEN_EXTRA_CLANG_ARGS" -notlike "*$stlMismatch*") {
    $env:BINDGEN_EXTRA_CLANG_ARGS = "$env:BINDGEN_EXTRA_CLANG_ARGS $stlMismatch".Trim()
}

if (-not $env:LIBCLANG_PATH) {
    $candidates = @("$env:ProgramFiles\LLVM\bin", "${env:ProgramFiles(x86)}\LLVM\bin")
    $found = $candidates | Where-Object { Test-Path (Join-Path $_ 'libclang.dll') } | Select-Object -First 1
    if (-not $found) {
        throw 'LLVM fehlt (libclang.dll). Einmal installieren: winget install LLVM.LLVM - danach PowerShell neu oeffnen.'
    }
    $env:LIBCLANG_PATH = $found
}
Write-Host "LIBCLANG_PATH = $env:LIBCLANG_PATH"
