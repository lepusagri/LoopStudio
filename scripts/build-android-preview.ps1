param(
    [ValidateSet('aarch64','x86_64')][string[]]$Targets=@('aarch64','x86_64'),
    [string]$SdkPath='',
    [string]$JavaPath=''
)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot
Push-Location $root
# The variables set below change the calling PowerShell session; they are put back at the end,
# or a later "tauri dev" in the same window builds into this folder's target (CARGO_TARGET_DIR).
$savedEnv=@{}
foreach($name in 'JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','NDK_HOME','GRADLE_USER_HOME','Path','CARGO_BUILD_JOBS','CARGO_TARGET_DIR','ANDROID_USER_HOME','CARGO_PROFILE_DEV_OPT_LEVEL','CARGO_PROFILE_DEV_DEBUG_ASSERTIONS','CARGO_PROFILE_DEV_OVERFLOW_CHECKS','CARGO_PROFILE_DEV_DEBUG'){
    $savedEnv[$name]=[Environment]::GetEnvironmentVariable($name,'Process')
}
try {
    if(-not $SdkPath){$SdkPath=if($env:ANDROID_HOME){$env:ANDROID_HOME}else{Join-Path $root '.installer/android/sdk'}}
    if(-not $JavaPath){$JavaPath=if($env:JAVA_HOME){$env:JAVA_HOME}else{(Get-ChildItem "$root/.installer/android/java" -Directory | Select-Object -First 1).FullName}}
    $env:JAVA_HOME=$JavaPath
    $env:ANDROID_HOME=[IO.Path]::GetFullPath($SdkPath)
    $env:ANDROID_SDK_ROOT=$env:ANDROID_HOME
    $env:NDK_HOME=Join-Path $env:ANDROID_HOME 'ndk/28.2.13676358'
    $env:GRADLE_USER_HOME=Join-Path $root '.installer/android/gradle'
    $env:Path="$env:JAVA_HOME/bin;$env:Path"
    $env:CARGO_BUILD_JOBS='4'
    # The APK stays a debug build (debug-signed, installable over the last one), but its Rust code
    # is compiled like a release: optimised and without debug checks. The audio callback (player,
    # time stretching, effects) could not keep up with 1 ms transfers otherwise.
    $env:CARGO_PROFILE_DEV_OPT_LEVEL='3'
    $env:CARGO_PROFILE_DEV_DEBUG_ASSERTIONS='false'
    $env:CARGO_PROFILE_DEV_OVERFLOW_CHECKS='false'
    $env:CARGO_PROFILE_DEV_DEBUG='0'
    $env:CARGO_TARGET_DIR=Join-Path $root 'src-tauri/target'
    $env:ANDROID_USER_HOME=Join-Path $root '.installer/android/user'
    if(-not(Test-Path "$env:JAVA_HOME/bin/java.exe") -or -not(Test-Path "$env:NDK_HOME/source.properties")){throw 'Java 17+ and Android NDK 28.2.13676358 are required. See ANDROID.md.'}
    # Build logs, Gradle and Android user data live here; a fresh checkout or worktree has none yet.
    New-Item -ItemType Directory -Force (Join-Path $root '.installer/android') | Out-Null
    & npm.cmd run tauri android init -- --ci
    if($LASTEXITCODE -ne 0){throw 'Android project initialization failed'}
    # Use light status-bar icons over the application's dark background.
    foreach($flavor in @('values','values-night')){
        $theme=Join-Path $root "src-tauri/gen/android/app/src/main/res/$flavor/themes.xml"
        $text=[IO.File]::ReadAllText($theme).Replace('<!-- Customize your theme here. -->','<item name="android:windowLightStatusBar">false</item><item name="android:windowLightNavigationBar">false</item><item name="android:windowBackground">#111615</item><item name="android:statusBarColor">#111615</item>')
        [IO.File]::WriteAllText($theme,$text)
    }
    # Band session: the app targets SDK 37, so Android 17 blocks the local network unless
    # ACCESS_LOCAL_NETWORK is declared and granted (Nearby devices permission group).
    $manifest=Join-Path $root 'src-tauri/gen/android/app/src/main/AndroidManifest.xml'
    $manifestText=[IO.File]::ReadAllText($manifest)
    # CHANGE_WIFI_MULTICAST_STATE lets the band session find the master by mDNS.
    if($manifestText -notmatch 'CHANGE_WIFI_MULTICAST_STATE'){
        $manifestText=$manifestText.Replace('<uses-permission android:name="android.permission.INTERNET" />','<uses-permission android:name="android.permission.INTERNET" /><uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />')
        if($manifestText -notmatch 'CHANGE_WIFI_MULTICAST_STATE'){throw 'The multicast permission could not be added to the Android manifest'}
        [IO.File]::WriteAllText($manifest,$manifestText)
    }
    if($manifestText -notmatch 'ACCESS_LOCAL_NETWORK'){
        $manifestText=$manifestText.Replace('<uses-permission android:name="android.permission.INTERNET" />','<uses-permission android:name="android.permission.INTERNET" /><uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />')
        if($manifestText -notmatch 'ACCESS_LOCAL_NETWORK'){throw 'The local network permission could not be added to the Android manifest'}
        [IO.File]::WriteAllText($manifest,$manifestText)
    }
    # Native audio engine: recording and monitoring open the input (RECORD_AUDIO); the engine
    # may switch to an attached USB interface (MODIFY_AUDIO_SETTINGS).
    foreach($permission in @('RECORD_AUDIO','MODIFY_AUDIO_SETTINGS')){
        if($manifestText -notmatch $permission){
            $manifestText=$manifestText.Replace('<uses-permission android:name="android.permission.INTERNET" />',"<uses-permission android:name=`"android.permission.INTERNET`" /><uses-permission android:name=`"android.permission.$permission`" />")
            if($manifestText -notmatch $permission){throw "The permission $permission could not be added to the Android manifest"}
            [IO.File]::WriteAllText($manifest,$manifestText)
        }
    }
    # Band session: a small bridge lets the interface check and request that permission
    # (window.LoopStudioAndroid in the web view), so no adb grant is needed.
    $activity=Get-ChildItem (Join-Path $root 'src-tauri/gen/android/app/src/main/java') -Recurse -Filter MainActivity.kt | Select-Object -First 1
    if(-not $activity){throw 'MainActivity.kt not found in the Android project'}
    $activityText=[IO.File]::ReadAllText($activity.FullName)
    # Rewritten whenever it differs from scripts/android/MainActivity.kt, also in an existing
    # project (a check for one newer part missed later additions such as the USB bridge).
    $package=([regex]'(?m)^package\s+[\w.]+').Match($activityText).Value
    if(-not $package){throw 'MainActivity.kt has no package line'}
    $body=[IO.File]::ReadAllText((Join-Path $root 'scripts/android/MainActivity.kt'))
    $wanted=$package+"`n`n"+$body
    if($activityText -ne $wanted){
        [IO.File]::WriteAllText($activity.FullName,$wanted)
    }
    # ONNX Runtime for Android (MIT) supplies libonnxruntime.so for the fingering model.
    # Keep the version in step with setup-analysis.ps1 (desktop runtime).
    $gradle=Join-Path $root 'src-tauri/gen/android/app/build.gradle.kts'
    $gradleText=[IO.File]::ReadAllText($gradle)
    # The native audio engine uses AAudio: Android 8.0 (API 26) and newer. tauri.conf.json says
    # so for new projects; an existing one still has the old minimum.
    if($gradleText -match 'minSdk = 24'){
        $gradleText=$gradleText.Replace('minSdk = 24','minSdk = 26')
        [IO.File]::WriteAllText($gradle,$gradleText)
    }
    if($gradleText -notmatch 'onnxruntime-android'){
        $gradleText=([regex]'dependencies \{(\r?\n)').Replace($gradleText,'dependencies {$1    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.23.2")$1',1)
        if($gradleText -notmatch 'onnxruntime-android'){throw 'ONNX Runtime could not be added to the Android Gradle project'}
        [IO.File]::WriteAllText($gradle,$gradleText)
    }
    $mapping=@{aarch64=@{abi='arm64-v8a';flavor='Arm64';arch='arm64';pdfium='arm64';pdfiumHash='e74f8d3deb968dcf7e09a15152f19393df932ffc4e519149e61e8e0ee15c9753'};x86_64=@{abi='x86_64';flavor='X86_64';arch='x86_64';pdfium='x64';pdfiumHash='fd7f3afdae094549e77b44a95e88ff00cb59e84ba5eb5fc79470ccf10c85ccf9'}}
    # PDFium (BSD-3-Clause/Apache-2.0) renders PDFs for the sheet music recognition, like pypdfium2 on the desktop.
    $pdfiumRelease='https://github.com/bblanchon/pdfium-binaries/releases/download/chromium/8179'
    $output=Join-Path $root 'installers/android-preview'
    New-Item -ItemType Directory -Force $output | Out-Null
    foreach($target in $Targets){
        $log=Join-Path $root ".installer/android-preview-$target.log"
        # Windows PowerShell 5.1 turns every redirected stderr line (also Tauri's "Info" lines)
        # into an error record; with 'Stop' the first one would end the script. Exit codes decide.
        $ErrorActionPreference='Continue'
        & npm.cmd run tauri android build -- --debug --target $target --apk > $log 2>&1
        $cliExit=$LASTEXITCODE
        $ErrorActionPreference='Stop'
        $info=$mapping[$target]
        $library=Join-Path $root "src-tauri/target/$target-linux-android/debug/libloopstudio_lib.so"
        if($cliExit -ne 0 -and ((Get-Content $log -Raw) -notmatch 'Creation symbolic link is not allowed')){Get-Content $log -Tail 30;throw "Android Rust build failed for $target"}
        if(-not(Test-Path $library)){throw "Android library missing for $target"}
        # The official CLI links the Rust library into Gradle's jniLibs directory.
        # A copy provides the same input without enabling Windows Developer Mode.
        $jni=Join-Path $root "src-tauri/gen/android/app/src/main/jniLibs/$($info.abi)"
        New-Item -ItemType Directory -Force $jni | Out-Null
        $destination=Join-Path $jni 'libloopstudio_lib.so'
        if(Test-Path $destination){Remove-Item -LiteralPath $destination}
        Copy-Item -LiteralPath $library -Destination $destination
        & "$env:NDK_HOME/toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-strip.exe" --strip-debug $destination
        if($LASTEXITCODE -ne 0){throw 'Stripping debug symbols failed'}
        $pdfiumDir=Join-Path $root ".installer/android/pdfium-$($info.pdfium)"
        $pdfiumLib=Join-Path $pdfiumDir 'lib/libpdfium.so'
        if(-not(Test-Path -LiteralPath $pdfiumLib)){
            $archive=Join-Path $root ".installer/android/pdfium-android-$($info.pdfium).tgz"
            Invoke-WebRequest -Uri "$pdfiumRelease/pdfium-android-$($info.pdfium).tgz" -OutFile $archive
            if((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant() -ne $info.pdfiumHash){throw "PDFium archive for $target has an unexpected checksum"}
            New-Item -ItemType Directory -Force $pdfiumDir | Out-Null
            & tar.exe -xzf $archive -C $pdfiumDir
            if($LASTEXITCODE -ne 0 -or -not(Test-Path -LiteralPath $pdfiumLib)){throw "PDFium could not be unpacked for $target"}
        }
        Copy-Item -LiteralPath $pdfiumLib -Destination (Join-Path $jni 'libpdfium.so') -Force
        $apk=Join-Path $root "src-tauri/gen/android/app/build/outputs/apk/$($info.flavor.ToLowerInvariant())/debug/app-$($info.flavor.ToLowerInvariant())-debug.apk"
        # Removing this generated output forces a complete APK rewrite. Incremental
        # packaging can otherwise retain large obsolete native-library ZIP blocks.
        if(Test-Path -LiteralPath $apk){Remove-Item -LiteralPath $apk}
        $gradleLog=Join-Path $root ".installer/android-gradle-$target.log"
        $ErrorActionPreference='Continue'
        & ./src-tauri/gen/android/gradlew.bat -p src-tauri/gen/android --no-daemon ":app:assemble$($info.flavor)Debug" -x "rustBuild$($info.flavor)Debug" "-PtargetList=$target" "-ParchList=$($info.arch)" "-PabiList=$($info.abi)" > $gradleLog 2>&1
        $gradleExit=$LASTEXITCODE
        $ErrorActionPreference='Stop'
        if($gradleExit -ne 0){Get-Content $gradleLog -Tail 35;throw 'Android APK packaging failed'}
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip=[IO.Compression.ZipFile]::OpenRead($apk)
        try{$entries=$zip.Entries.FullName}finally{$zip.Dispose()}
        foreach($lib in @('libloopstudio_lib.so','libonnxruntime.so','libpdfium.so')){
            if($entries -notcontains "lib/$($info.abi)/$lib"){throw "APK is missing lib/$($info.abi)/$lib"}
        }
        Copy-Item -LiteralPath $apk -Destination "$output/LoopStudio-0.9.3-Android-$target-Preview.apk"
        Write-Output "Built Android preview: $target"
    }
    Get-ChildItem $output -Filter *.apk | ForEach-Object { $hash=Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName; "$($hash.Hash.ToLowerInvariant())  $($_.Name)" } | Set-Content -Encoding utf8 "$output/SHA256SUMS.txt"
} finally {
    foreach($name in $savedEnv.Keys){[Environment]::SetEnvironmentVariable($name,$savedEnv[$name],'Process')}
    Pop-Location
}
