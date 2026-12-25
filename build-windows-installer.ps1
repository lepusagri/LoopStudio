<#
.SYNOPSIS
    Baut die Windows-Setups (Light und/oder Offline) aus diesem Ordner, wie der GitHub-Workflow.
.DESCRIPTION
    Ergebnis: installers\light\LoopStudio-<Version>-Windows-x64-Light-Setup.exe
              installers\offline\LoopStudio-<Version>-Windows-x64-Offline-Setup.exe
              installers\SHA256SUMS-windows.txt
.EXAMPLE
    .\build-windows-installer.ps1
    .\build-windows-installer.ps1 -Variant Light
    .\build-windows-installer.ps1 -SkipNpm -SkipNative   # schneller, wenn sich nur die Oberflaeche geaendert hat
#>
param(
    [ValidateSet('Both', 'Light', 'Offline')][string]$Variant = 'Both',
    # npm ci auslassen (node_modules sind aktuell).
    [switch]$SkipNpm,
    # Hilfsprogramme nicht neu bauen (native-analysis, native-tab-tools, native-omr, native-jam unveraendert).
    [switch]$SkipNative,
    # Ohne ASIO bauen (sonst immer mit ASIO; braucht LLVM, das ASIO-SDK wird einmal geladen).
    [switch]$NoAsio
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
Push-Location $root

function Invoke-Step([string]$Name, [scriptblock]$Command) {
    Write-Host "==> $Name" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Name fehlgeschlagen (Exit-Code $LASTEXITCODE)" }
}

try {
    # Same local toolchain lookup as build-local.ps1.
    $localToolchain = [IO.Path]::GetFullPath((Join-Path $root '../../work/toolchain'))
    if (Test-Path (Join-Path $localToolchain 'cargo/bin/cargo.exe')) {
        $env:CARGO_HOME = Join-Path $localToolchain 'cargo'
        $env:RUSTUP_HOME = Join-Path $localToolchain 'rustup'
        $env:PATH = "$env:CARGO_HOME/bin;$env:PATH"
    }
    $env:CARGO_TARGET_DIR = Join-Path $root 'src-tauri/target'
    $version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
    $python = if (Get-Command python -ErrorAction SilentlyContinue) { 'python' } else { 'py' }

    # npm.cmd instead of npm below: the PowerShell shim (npm.ps1) swallows the first "--".
    $features = @()
    if (-not $NoAsio) {
        . (Join-Path $root 'scripts/setup-asio.ps1')
        $features = @('--features', 'asio')
    }

    if (-not $SkipNpm) { Invoke-Step 'npm ci' { npm.cmd ci } }
    if (-not $SkipNative) {
        Invoke-Step 'Analyseprogramm bauen' { cargo build --manifest-path native-analysis/Cargo.toml --release --locked }
        Invoke-Step 'Tab-Werkzeuge bauen' { cargo build --manifest-path native-tab-tools/Cargo.toml --release --locked }
        Invoke-Step 'Notenerkennung bauen' { cargo build --manifest-path native-omr/Cargo.toml --release --locked }
        Invoke-Step 'Jam-Plugin bauen' { cargo build --manifest-path native-jam/Cargo.toml --release --locked }
    }

    $bundle = Join-Path $root 'src-tauri/target/release/bundle/nsis'
    $output = Join-Path $root 'installers'
    $variants = if ($Variant -eq 'Both') { @('Light', 'Offline') } else { @($Variant) }
    $built = @()
    foreach ($name in $variants) {
        $flavor = $name.ToLowerInvariant()
        if ($flavor -eq 'offline') {
            Invoke-Step 'Laufzeit und Standardmodelle vorbereiten' { & $python scripts/prepare-installer.py --models }
        } else {
            Invoke-Step 'Laufzeit vorbereiten' { & $python scripts/prepare-installer.py }
        }
        # Both variants produce the same file name; start from an empty bundle folder.
        if (Test-Path $bundle) { Remove-Item (Join-Path $bundle '*.exe') -ErrorAction SilentlyContinue }
        Invoke-Step "Setup bauen ($name)" {
            npm.cmd run tauri build -- --config ".installer/tauri-$flavor.json" @features -- --locked
        }
        $setup = Get-ChildItem (Join-Path $bundle '*.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $setup) { throw "Kein Setup in $bundle gefunden." }
        New-Item -ItemType Directory -Force (Join-Path $output $flavor) | Out-Null
        $target = Join-Path $output "$flavor/LoopStudio-$version-Windows-x64-$name-Setup.exe"
        Move-Item -LiteralPath $setup.FullName -Destination $target -Force
        $built += Get-Item $target
    }

    $sums = Join-Path $output 'SHA256SUMS-windows.txt'
    Get-ChildItem $output -Recurse -File -Filter '*-Windows-x64-*-Setup.exe' | ForEach-Object {
        "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $($_.Directory.Name)/$($_.Name)"
    } | Set-Content $sums -Encoding utf8

    Write-Host ''
    Write-Host 'Fertig:' -ForegroundColor Green
    foreach ($file in $built) { Write-Host ("  {0}  ({1:N0} MB)" -f $file.FullName, ($file.Length / 1MB)) }
    Write-Host "  Pruefsummen: $sums"
} finally {
    Pop-Location
}
