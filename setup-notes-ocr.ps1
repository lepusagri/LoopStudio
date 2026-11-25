param(
    [string]$Runtime = (Join-Path $PSScriptRoot 'LoopStudio-notes-runtime'),
    [string]$Python = ''
)
# Richtet die optionale Notenerkennung (homr, AGPL-3.0) in einer eigenen Python-Umgebung ein.
# Getrennt von den Tab-Werkzeugen, weil homr numpy >= 2.4 braucht und PDF-to-GP5 numpy 1.26 festlegt.
$ErrorActionPreference = 'Stop'
$Runtime = [IO.Path]::GetFullPath($Runtime)
New-Item -ItemType Directory -Force $Runtime | Out-Null
$venvPython = Join-Path $Runtime 'Scripts/python.exe'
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
    & $Python @pythonArguments -m venv $Runtime
    if ($LASTEXITCODE -ne 0) { throw "Python-Laufzeit konnte nicht erstellt werden: $Runtime" }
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
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $Runtime 'SOURCES.json') -Encoding UTF8
Set-Content -LiteralPath (Join-Path $Runtime 'ready.txt') -Value 'homr 0.7.1' -Encoding ASCII
Write-Host "Notenerkennung eingerichtet: $Runtime"
Write-Host 'App neu starten oder LOOPSTUDIO_NOTES_RUNTIME auf diesen Ordner setzen.'
