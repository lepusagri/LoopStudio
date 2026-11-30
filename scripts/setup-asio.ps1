# Prepares an ASIO build of LoopStudio (feature "asio" of src-tauri): downloads Steinberg's
# ASIO SDK (GPLv3 option since October 2025) to .installer\asio-sdk and points CPAL_ASIO_DIR at
# it, and finds LLVM, which the ASIO bindings need (bindgen). Dot-source it:
#   . .\scripts\setup-asio.ps1
#   npm.cmd run tauri dev -- --features asio
# (npm.cmd, not npm: the PowerShell shim npm.ps1 swallows the first "--".)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$sdkRoot = Join-Path $root '.installer\asio-sdk'
$header = Get-ChildItem -Path $sdkRoot -Recurse -Filter 'asio.h' -ErrorAction SilentlyContinue |
    Where-Object { $_.Directory.Name -eq 'common' } | Select-Object -First 1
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

if (-not $env:LIBCLANG_PATH) {
    $candidates = @("$env:ProgramFiles\LLVM\bin", "${env:ProgramFiles(x86)}\LLVM\bin")
    $found = $candidates | Where-Object { Test-Path (Join-Path $_ 'libclang.dll') } | Select-Object -First 1
    if (-not $found) {
        throw 'LLVM fehlt (libclang.dll). Einmal installieren: winget install LLVM.LLVM - danach PowerShell neu oeffnen.'
    }
    $env:LIBCLANG_PATH = $found
}
Write-Host "LIBCLANG_PATH = $env:LIBCLANG_PATH"
