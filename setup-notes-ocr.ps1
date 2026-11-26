param(
    # Notenerkennung ohne Python: Rust-Portierung von homr (native-omr) mit ONNX Runtime, PDFium
    # und den homr-Modellen.
    [string]$Runtime = (Join-Path $PSScriptRoot 'LoopStudio-omr-runtime'),
    # Optional zusaetzlich homr in Python einrichten (nur noch fuer die Titelerkennung).
    [switch]$WithPython,
    [string]$PythonRuntime = (Join-Path $PSScriptRoot 'LoopStudio-notes-runtime'),
    [string]$Python = ''
)
# Richtet die optionale Notenerkennung ein (homr 0.7.1, AGPL-3.0, als eigenes Programm).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Runtime = [IO.Path]::GetFullPath($Runtime)

# --- Rust-Portierung (Standard) -------------------------------------------------------------
$onnxVersion = '1.22.1'
# PDFium wie in homr (pypdfium2 5.15.2, PDFium 159.0.8149.0)
$pdfiumVersion = '5.15.2'
$homrRelease = 'https://github.com/liebharc/homr/releases/download/onnx_checkpoints'
$models = @(
    'segnet_308-3296ccd40960f90ca6ab9c035cca945675d30a0f',
    'encoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31',
    'decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31'
)
$modelDir = Join-Path $Runtime 'models'
$libDir = Join-Path $Runtime 'runtime'
New-Item -ItemType Directory -Force $Runtime, $modelDir, $libDir | Out-Null
Remove-Item -LiteralPath (Join-Path $Runtime 'ready.txt') -ErrorAction SilentlyContinue

Write-Host 'Baue loopstudio-omr (Rust-Portierung von homr) ...'
$target = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { Join-Path $PSScriptRoot 'native-omr/target' }
& cargo build --manifest-path (Join-Path $PSScriptRoot 'native-omr/Cargo.toml') --release --locked --target-dir $target
if ($LASTEXITCODE -ne 0) { throw 'loopstudio-omr konnte nicht gebaut werden.' }
Copy-Item -LiteralPath (Join-Path $target 'release/loopstudio-omr.exe') -Destination (Join-Path $Runtime 'loopstudio-omr.exe') -Force

$temp = Join-Path ([IO.Path]::GetTempPath()) ("loopstudio-omr-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Force $temp | Out-Null
try {
    foreach ($model in $models) {
        if (Test-Path -LiteralPath (Join-Path $modelDir "$model.onnx")) { continue }
        Write-Host "Lade Modell $model (einmalig) ..."
        $zip = Join-Path $temp "$model.zip"
        Invoke-WebRequest -Uri "$homrRelease/$model.zip" -OutFile $zip
        Expand-Archive -LiteralPath $zip -DestinationPath $modelDir -Force
        if (-not (Test-Path -LiteralPath (Join-Path $modelDir "$model.onnx"))) { throw "Modell $model fehlt nach dem Entpacken." }
    }
    $dll = Join-Path $libDir 'onnxruntime.dll'
    if (-not (Test-Path -LiteralPath $dll)) {
        # Das GitHub-Repository von ONNX Runtime ist nicht mehr erreichbar; das Python-Paket auf
        # PyPI enthaelt dieselbe onnxruntime.dll.
        Write-Host "Lade ONNX Runtime $onnxVersion (von PyPI) ..."
        $release = Invoke-RestMethod -Uri "https://pypi.org/pypi/onnxruntime/$onnxVersion/json"
        $wheel = $release.urls | Where-Object { $_.filename -like '*-win_amd64.whl' } | Select-Object -First 1
        if (-not $wheel) { throw "ONNX Runtime $onnxVersion fuer Windows x64 nicht gefunden." }
        $zip = Join-Path $temp 'onnxruntime.zip'
        Invoke-WebRequest -Uri $wheel.url -OutFile $zip
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $temp 'onnxruntime') -Force
        Copy-Item -LiteralPath (Join-Path $temp 'onnxruntime/onnxruntime/capi/onnxruntime.dll') -Destination $dll -Force
    }
    $pdfium = Join-Path $libDir 'pdfium.dll'
    if (-not (Test-Path -LiteralPath $pdfium)) {
        # Fuer PDFs: dieselbe PDFium-Bibliothek wie homr, aus dem Paket pypdfium2 auf PyPI.
        Write-Host "Lade PDFium (pypdfium2 $pdfiumVersion, von PyPI) ..."
        $release = Invoke-RestMethod -Uri "https://pypi.org/pypi/pypdfium2/$pdfiumVersion/json"
        $wheel = $release.urls | Where-Object { $_.filename -like '*-win_amd64.whl' } | Select-Object -First 1
        if (-not $wheel) { throw "PDFium fuer Windows x64 nicht gefunden." }
        $zip = Join-Path $temp 'pdfium.zip'
        Invoke-WebRequest -Uri $wheel.url -OutFile $zip
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $temp 'pdfium') -Force
        Copy-Item -LiteralPath (Join-Path $temp 'pdfium/pypdfium2_raw/pdfium.dll') -Destination $pdfium -Force
    }
} finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host 'Pruefe die Notenerkennung an einem Testbild ...'
$check = Join-Path ([IO.Path]::GetTempPath()) 'loopstudio-omr-check.musicxml'
& (Join-Path $Runtime 'loopstudio-omr.exe') transcribe (Join-Path $PSScriptRoot 'native-omr/tests/fixtures/synth.png') (Join-Path $PSScriptRoot 'native-omr/tests/fixtures/synth.pdf') --out $check --models $modelDir --onnxruntime (Join-Path $libDir 'onnxruntime.dll') --pdfium (Join-Path $libDir 'pdfium.dll')
if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $check)) { throw 'Pruefung der Notenerkennung fehlgeschlagen.' }
Remove-Item -LiteralPath $check -ErrorAction SilentlyContinue
@{
    program = 'loopstudio-omr (native-omr, Rust-Portierung von homr 0.7.1)'
    source = 'https://github.com/liebharc/homr'
    models = $models
    onnxruntime = $onnxVersion
    pdfium = "pypdfium2 $pdfiumVersion"
    license = 'AGPL-3.0'
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Runtime 'SOURCES.json') -Encoding UTF8
Set-Content -LiteralPath (Join-Path $Runtime 'ready.txt') -Value 'loopstudio-omr' -Encoding ASCII
Write-Host "Notenerkennung eingerichtet: $Runtime"

if (-not $WithPython) {
    Write-Host 'App neu starten oder LOOPSTUDIO_OMR_RUNTIME auf diesen Ordner setzen.'
    exit 0
}

# --- homr in Python (optional, nur noch fuer die Titelerkennung) ----------------------------
# Getrennt von den Tab-Werkzeugen, weil homr numpy >= 2.4 braucht und PDF-to-GP5 numpy 1.26 festlegt.
$PythonRuntime = [IO.Path]::GetFullPath($PythonRuntime)
New-Item -ItemType Directory -Force $PythonRuntime | Out-Null
$venvPython = Join-Path $PythonRuntime 'Scripts/python.exe'
$versionCheck = 'import sys, struct; sys.exit(0 if (3, 11) <= sys.version_info[:2] <= (3, 13) and struct.calcsize("P") == 8 else 1)'
if (-not (Test-Path -LiteralPath $venvPython)) {
    $pythonArguments = @()
    if (-not $Python) {
        if (-not (Get-Command py -ErrorAction SilentlyContinue)) {
            throw 'Python-Launcher py fehlt. Python 3.12 (64 Bit) installieren oder -Python <python.exe> angeben.'
        }
        $Python = 'py'
        $pythonArguments = @('-3.12')
    }
    # Python-Code ueber stdin: Windows PowerShell 5.1 entfernt Anfuehrungszeichen in -c-Argumenten.
    $versionCheck | & $Python @pythonArguments -
    if ($LASTEXITCODE -ne 0) {
        throw 'Python 3.11 bis 3.13 (64 Bit) konnte nicht gestartet werden. py -3.12 pruefen oder -Python <vollstaendiger Pfad zu python.exe> angeben.'
    }
    & $Python @pythonArguments -m venv $PythonRuntime
    if ($LASTEXITCODE -ne 0) { throw "Python-Laufzeit konnte nicht erstellt werden: $PythonRuntime" }
}
$versionCheck | & $venvPython -
if ($LASTEXITCODE -ne 0) { throw 'Bitte einen neuen Laufzeitordner mit Python 3.11 bis 3.13 (64 Bit) verwenden.' }

Write-Host 'Installiere homr 0.7.1 (Notenerkennung, AGPL-3.0) ...'
& $venvPython -m pip install --disable-pip-version-check 'homr[cpu]==0.7.1'
if ($LASTEXITCODE -ne 0) { throw 'homr konnte nicht installiert werden.' }

Write-Host 'Lade die Erkennungsmodelle (einmalig, etwa 180 MB) ...'
'import sys; sys.argv = ["homr", "--init"]; from homr.main import main; main()' | & $venvPython -
if ($LASTEXITCODE -ne 0) { throw 'Die homr-Modelle konnten nicht geladen werden.' }

'import homr, onnxruntime; print("Notenerkennung bereit")' | & $venvPython -
if ($LASTEXITCODE -ne 0) { throw 'Pruefung der Notenerkennung fehlgeschlagen.' }
@{
    package = 'homr==0.7.1'
    source = 'https://github.com/liebharc/homr'
    license = 'AGPL-3.0'
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PythonRuntime 'SOURCES.json') -Encoding UTF8
Set-Content -LiteralPath (Join-Path $PythonRuntime 'ready.txt') -Value 'homr 0.7.1' -Encoding ASCII
Write-Host "Python-Notenerkennung eingerichtet: $PythonRuntime"
Write-Host 'App neu starten oder LOOPSTUDIO_NOTES_RUNTIME auf diesen Ordner setzen.'
