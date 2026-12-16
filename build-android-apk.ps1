<#
.SYNOPSIS
    Baut die Android-APK aus main und installiert sie auf Wunsch auf dem Tablet.
.DESCRIPTION
    Der Stand (Standard: origin/main) wird in einem eigenen Arbeitsordner .wt\android-build
    ausgecheckt (ohne Branch, nur der Stand), dort gebaut, und die APK landet in
    installers\android\ dieses Ordners. Der Arbeitsordner bleibt fuer schnellere weitere Builds
    erhalten. SDK, Java und der Signaturschluessel kommen aus diesem Ordner (.installer\android).
.EXAMPLE
    .\build-android-apk.ps1                          # Stand von GitHub (origin/main)
    .\build-android-apk.ps1 -Ref release/android-sync # lokaler Branch, noch nicht gepusht
    .\build-android-apk.ps1 -Install                 # danach per USB aufs Tablet installieren
#>
param(
    # Git-Stand, aus dem gebaut wird (Branch, Remote-Branch oder Commit).
    [string]$Ref = 'origin/main',
    # Nicht von GitHub holen (z. B. ohne Internet oder fuer einen rein lokalen Branch).
    [switch]$NoFetch,
    # npm ci auch dann ausfuehren, wenn package-lock.json unveraendert ist.
    [switch]$CleanNpm,
    # Nach dem Bauen per adb installieren (Tablet per USB mit USB-Debugging).
    [switch]$Install,
    [ValidateSet('aarch64', 'x86_64')][string[]]$Targets = @('aarch64')
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$android = Join-Path $root '.installer/android'
$sdk = Join-Path $android 'sdk'
$adb = Join-Path $sdk 'platform-tools/adb.exe'
$work = Join-Path $root '.wt/android-build'

function Invoke-Step([string]$Name, [scriptblock]$Command) {
    Write-Host "==> $Name" -ForegroundColor Cyan
    & $Command
    if ($LASTEXITCODE -ne 0) { throw "$Name fehlgeschlagen (Exit-Code $LASTEXITCODE)" }
}

Push-Location $root
try {
    $java = Get-ChildItem (Join-Path $android 'java') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $java -or -not (Test-Path $sdk)) { throw "Android-SDK oder Java fehlt unter $android. Siehe ANDROID.md." }
    $keystore = Join-Path $android 'user/debug.keystore'
    if (-not (Test-Path $keystore)) {
        Write-Warning 'Kein debug.keystore gefunden: Die APK bekommt einen neuen Schluessel und laesst sich nicht ueber die vorhandene App installieren.'
    }

    if (-not $NoFetch) { Invoke-Step 'Stand von GitHub holen' { git fetch origin } }
    $commit = (git rev-parse --verify "$Ref^{commit}").Trim()
    if ($LASTEXITCODE -ne 0 -or -not $commit) { throw "Unbekannter Stand: $Ref" }

    if (Test-Path (Join-Path $work '.git')) {
        Invoke-Step "Arbeitsordner auf $Ref setzen" { git -C $work checkout --detach --force $commit }
        Invoke-Step 'Arbeitsordner aufraeumen' { git -C $work clean -fdq -e .installer -e node_modules -e src-tauri/target -e src-tauri/gen -e installers }
    } else {
        Invoke-Step "Arbeitsordner anlegen ($Ref)" { git worktree add --detach $work $commit }
    }
    Write-Host ("    Stand: " + (git -C $work log -1 --format='%h %s'))

    # Same signing key as the installed app, so "adb install -r" keeps the app data.
    if (Test-Path $keystore) {
        New-Item -ItemType Directory -Force (Join-Path $work '.installer/android/user') | Out-Null
        Copy-Item $keystore (Join-Path $work '.installer/android/user/debug.keystore') -Force
    }

    # npm ci only when the lock file changed since the last build in this folder.
    $lockHash = (Get-FileHash (Join-Path $work 'package-lock.json') -Algorithm SHA256).Hash
    $lockStamp = Join-Path $work '.installer/npm-lock.sha256'
    $previous = if (Test-Path $lockStamp) { (Get-Content $lockStamp -Raw).Trim() } else { '' }
    if ($CleanNpm -or $previous -ne $lockHash -or -not (Test-Path (Join-Path $work 'node_modules'))) {
        Push-Location $work
        try { Invoke-Step 'npm ci' { npm.cmd ci } } finally { Pop-Location }
        New-Item -ItemType Directory -Force (Split-Path $lockStamp) | Out-Null
        Set-Content $lockStamp $lockHash
    }

    Invoke-Step 'APK bauen' {
        & (Join-Path $work 'scripts/build-android-preview.ps1') -Targets $Targets -SdkPath $sdk -JavaPath $java.FullName
    }

    $output = Join-Path $root 'installers/android'
    New-Item -ItemType Directory -Force $output | Out-Null
    $apks = Get-ChildItem (Join-Path $work 'installers/android-preview') -Filter '*.apk'
    foreach ($apk in $apks) { Copy-Item $apk.FullName $output -Force }
    Get-ChildItem $output -Filter '*.apk' | ForEach-Object {
        "$((Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $($_.Name)"
    } | Set-Content (Join-Path $output 'SHA256SUMS.txt') -Encoding utf8

    Write-Host ''
    Write-Host 'Fertig:' -ForegroundColor Green
    foreach ($apk in $apks) { Write-Host ("  {0}  ({1:N0} MB)" -f (Join-Path $output $apk.Name), ($apk.Length / 1MB)) }

    if ($Install) {
        # The output folder keeps older versions too: install the one built just now.
        $apk = $apks | Where-Object Name -like '*-aarch64-*' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if (-not $apk) { throw 'Keine aarch64-APK zum Installieren gefunden.' }
        Invoke-Step 'Auf dem Tablet installieren' { & $adb install -r $apk.FullName }
        # Android 17 blocks the local network (band session) until this is granted.
        $ErrorActionPreference = 'Continue'
        & $adb shell pm grant local.loopstudio.preview android.permission.ACCESS_LOCAL_NETWORK 2>&1 | Out-Null
        $granted = $LASTEXITCODE -eq 0
        $ErrorActionPreference = 'Stop'
        if ($granted) { Write-Host '  Installiert; Netzwerkberechtigung fuer die Band-Session erteilt.' -ForegroundColor Green }
        else { Write-Host '  Installiert; Netzwerkberechtigung nicht noetig oder nicht erteilt.' -ForegroundColor Yellow }
    }
} finally {
    Pop-Location
}
