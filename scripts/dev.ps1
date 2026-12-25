<#
.SYNOPSIS
    Startet LoopStudio zum Entwickeln (npm run tauri dev), unter Windows immer mit ASIO.
.DESCRIPTION
    Funktioniert im Hauptordner und in jedem Arbeitsordner (.wt\<name>):
    - setzt LOOPSTUDIO_RUNTIME und LOOPSTUDIO_TOOLS_RUNTIME auf die Laufzeiten im Hauptordner,
    - richtet ASIO ein (ASIO-SDK einmal im Hauptordner, LLVM muss installiert sein),
    - startet mit npm.cmd, damit das Feature "asio" sicher ankommt,
    - baut den Rust-Code voll optimiert (wie das Setup), damit sich Ton und Last beurteilen lassen.
.EXAMPLE
    .\scripts\dev.ps1
    .\scripts\dev.ps1 -NoAsio      # ohne ASIO, z. B. wenn LLVM fehlt
    .\scripts\dev.ps1 -Install     # vorher npm ci
    .\scripts\dev.ps1 -Fast        # ohne volle Optimierung: baut schneller, Ton braucht mehr Rechenzeit
#>
param(
    [switch]$NoAsio,
    [switch]$Install,
    [switch]$Fast
)
$ErrorActionPreference = 'Stop'
# ASIO exists only on Windows.
if ($PSVersionTable.Platform -and $PSVersionTable.Platform -ne 'Win32NT') { $NoAsio = $true }
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
# Put back at the end: they would stay set in the calling PowerShell window.
$profileNames = 'CARGO_PROFILE_DEV_OPT_LEVEL', 'CARGO_PROFILE_DEV_OVERFLOW_CHECKS'
$savedEnv = @{}
foreach ($name in $profileNames) { $savedEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $main = $root
    try {
        $common = git -C $root rev-parse --path-format=absolute --git-common-dir 2>$null
        if ($LASTEXITCODE -eq 0 -and $common) { $main = Split-Path -Parent $common }
    } catch {
        # Without git: everything stays in this folder.
    }
    $release = Join-Path $main 'src-tauri\target\release'
    if (-not $env:LOOPSTUDIO_RUNTIME -and (Test-Path (Join-Path $release 'LoopStudio-runtime'))) {
        $env:LOOPSTUDIO_RUNTIME = Join-Path $release 'LoopStudio-runtime'
    }
    if (-not $env:LOOPSTUDIO_TOOLS_RUNTIME -and (Test-Path (Join-Path $release 'LoopStudio-tools-runtime'))) {
        $env:LOOPSTUDIO_TOOLS_RUNTIME = Join-Path $release 'LoopStudio-tools-runtime'
    }
    if ($Install -or -not (Test-Path (Join-Path $root 'node_modules'))) {
        npm.cmd ci
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    # Optimised like a release, so the audio engine and the effects run as fast as in the Setup.
    # Debug assertions stay on: the console, the developer tools and dist/ for the web access need them.
    if ($Fast) {
        foreach ($name in $profileNames) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    } else {
        $env:CARGO_PROFILE_DEV_OPT_LEVEL = '3'
        $env:CARGO_PROFILE_DEV_OVERFLOW_CHECKS = 'false'
    }
    # npm.cmd instead of npm: the PowerShell shim (npm.ps1) swallows the first "--".
    if ($NoAsio) {
        npm.cmd run tauri dev
    } else {
        . (Join-Path $PSScriptRoot 'setup-asio.ps1')
        npm.cmd run tauri dev -- --features asio
    }
    exit $LASTEXITCODE
} finally {
    foreach ($name in $profileNames) { [Environment]::SetEnvironmentVariable($name, $savedEnv[$name], 'Process') }
    Pop-Location
}
