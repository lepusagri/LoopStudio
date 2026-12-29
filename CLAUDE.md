# LoopStudio – Hinweise für Claude

LoopStudio ist eine Übungs-App für Gitarre und Band: Tauri 2 mit Rust-Kern (`src-tauri/`) und
React/TypeScript-Oberfläche (`src/`). Läuft auf Windows, Linux und als Android-Vorschau.

## Zusammenarbeit

- Mit dem Nutzer immer auf Deutsch kommunizieren, auch in Zwischenmeldungen.
- Änderungen an der Oberfläche zuerst als Entwurf zeigen, erst nach Zustimmung einbauen.
- Übungsansicht und Vorbereitung (Bearbeiten) klar trennen: In der Übungsansicht nur, was man
  beim Spielen braucht (Video, Noten mit Spurwahl, Waveform/Transport, Übungseinstellungen,
  Spurmixer, Vollbild-Knöpfe). Alles zum Bearbeiten (Songtext, Tempo/Takt, Analyse, Noten
  synchronisieren oder editieren, Taktraster) gehört nur in die Vorbereitung.
- Nichts nach GitHub pushen, außer der Nutzer bittet ausdrücklich darum.
- Neue Funktionen sollen auf Android machbar bleiben: Rust oder ONNX statt Python oder
  externer Programme.
- Lizenzen: AGPL- und CC-BY-NC-Abhängigkeiten sind akzeptiert (z. B. MuScriptor, MMS-Aligner).
  Neue nicht-kommerzielle Modelle in der Oberfläche vor dem Download nennen.

## Branches und Arbeitsordner

- `main` ist die einzige Linie für alle Plattformen (Windows, Linux, Android, iOS); Code nur für
  eine Plattform steht hinter `cfg(target_os = …)` bzw. `platform.ts`. `feature/android` ist seit
  8.12. darin aufgegangen und wird nicht mehr weitergeführt.
- Jede neue Funktion bekommt einen eigenen Branch in einem eigenen Arbeitsordner:
  `git worktree add .wt/<name> -b feature/<name> main`.
- Claude arbeitet über eine Linux-Umgebung auf dem Windows-Ordner. Dort erscheinen wegen der
  Windows-Zeilenenden im Hauptordner rund 300 Dateien als geändert. Deshalb im Hauptordner
  `C:\Repositories\LoopStudio` **kein** checkout, merge, reset oder `checkout -- .` ausführen.
  Merges nach `main` macht der Nutzer in PowerShell, bevorzugt als
  `git merge --ff-only <branch>`; dafür den Feature-Branch vorher auf den aktuellen `main`
  bringen.
- Arbeitsordner, die Claude nicht selbst angelegt hat, nicht verändern.
- Von Claude angelegte Arbeitsordner tragen Linux-Pfade. Windows-Git hält sie für verwaist:
  `git worktree prune` unter Windows meldet sie alle ab (die Branches bleiben). Deshalb unter
  Windows kein `prune`; Builds aus diesen Ordnern brauchen kein Git und funktionieren trotzdem.
- Git braucht in der Linux-Umgebung die Erlaubnis, seine `.lock`-Dateien zu löschen
  (`device_request_delete_permission`). Liegengebliebene Sperrdateien nur entfernen, wenn sie
  nachweislich von einem eigenen, abgebrochenen Befehl stammen.
- Commits mit dem Autor des letzten `main`-Commits:
  `git -c user.name="$(git log -1 --format=%an main)" -c user.email="$(git log -1 --format=%ae main)" commit …`

## Prüfen vor jedem Commit

Im Arbeitsordner (ohne eigene `node_modules` über die des Hauptordners, `../../node_modules`):

- `tsc -p tsconfig.json --noEmit`
- `vitest run` (enthält den Übersetzungstest)
- `prettier --check src`
- `eslint` für geänderte Dateien. Bekannte ältere Warnungen: 7 in `src/main.tsx`, 2 in
  `src/AnalysisPanel.tsx`; neue dürfen nicht dazukommen.
- Sind die `node_modules` des Hauptordners unter Windows installiert, fehlen die Linux-Binärdateien
  (rollup, esbuild). Dann eine eigene Testumgebung außerhalb des Repos anlegen: `package.json`
  und `package-lock.json` in einen Ordner unter `$HOME` kopieren, dort `npm ci --ignore-scripts`,
  `src/`, `vendor/`, `src-tauri/capabilities`, `src-tauri/*.json` und die Konfigurationsdateien
  hineinkopieren und die Prüfungen dort laufen lassen.
- Rust: In der Linux-Umgebung gibt es kein `cargo`. Der Nutzer führt `cargo fmt`,
  `cargo check` und `cargo test <modul>` aus; die Ausgabe auswerten und Formatierungsänderungen
  mit committen.
- `build-local.ps1` baut mit `--locked`: Nach neuen Rust-Abhängigkeiten muss `Cargo.lock`
  (von `cargo check` geschrieben) mit committet werden.
- Nach Konflikten, bei denen beide Seiten übernommen wurden: `prettier --check` und
  `cargo check` laufen lassen. Dabei gingen schon schließende Klammern in CSS und ganze
  `[[package]]`-Blöcke in `Cargo.lock` verloren.

## Entwickeln in einem Arbeitsordner (Windows)

```powershell
cd C:\Repositories\LoopStudio\.wt\<name>
.\scripts\dev.ps1            # -Install für npm ci, -NoAsio ohne ASIO, -Fast ohne volle Optimierung
```

`scripts\dev.ps1` setzt `LOOPSTUDIO_RUNTIME` und `LOOPSTUDIO_TOOLS_RUNTIME` auf die Laufzeiten im
Hauptordner, richtet ASIO ein und startet `npm.cmd run tauri dev -- --features asio`. Der Rust-Code
wird dabei mit opt-level 3 gebaut (über `CARGO_PROFILE_DEV_*`), damit sich Ton und Last beurteilen
lassen; `-Fast` baut wie früher mit opt-level 1.
Auf dem PC wird immer mit ASIO gebaut (Rust-Feature `asio`): auch `build-local.ps1`,
`build-windows-installer.ps1` und der Windows-Teil von `installers.yml`; abschalten mit `-NoAsio`.
Voraussetzung einmalig: `winget install LLVM.LLVM`. `scripts\setup-asio.ps1` lädt das ASIO-SDK
einmal nach `.installer\asio-sdk` im Hauptordner (Arbeitsordner nutzen es mit) und setzt
`CPAL_ASIO_DIR` und `LIBCLANG_PATH`, dazu `CL` und `BINDGEN_EXTRA_CLANG_ARGS` mit der SDK-Wurzel
(ab SDK 2.3.5 nötig, asio-sys 0.4 findet sonst `host/pc/asiolist.h` nicht). Von Hand immer `npm.cmd`, nicht `npm`: Das PowerShell-Skript
`npm.ps1` verschluckt das erste `--`, dann fehlt das Feature ohne Fehlermeldung.

Die Analyse-Laufzeit (ONNX Runtime, Modelle) liegt nur im Hauptordner; ohne die Variablen
meldet die App „Native Analyse noch nicht bereit“.
`build-local.ps1` kopiert das neu gebaute Analyseprogramm nur nach `C:\Repositories\LoopStudio-runtime`,
nicht nach `src-tauri\target\release\LoopStudio-runtime`. Nach Änderungen an `native-analysis`
deshalb zusätzlich
`Copy-Item src-tauri\target\release\loopstudio-analysis.exe src-tauri\target\release\LoopStudio-runtime\ -Force`
im Hauptordner ausführen, sonst laufen Arbeitsordner mit dem alten Programm (z. B. 180-s-Grenze beim
Spurtrennen, fehlendes `--stems-offset`). Der Vite-Zwischenspeicher ist pro Ordner
getrennt (`%TEMP%\loopstudio-vite-<hash>`); bei EPERM-Fehlern trotzdem den Ordner löschen,
während kein Dev-Server läuft.

## Android bauen und installieren

Kurzform: `.\build-android-apk.ps1` (Stand `origin/main`, eigener Arbeitsordner
`.wt\android-build`, APK nach `installers\android\`; `-Ref <branch>` für ungepushte Stände,
`-Install` installiert per adb). Windows-Setups: `.\build-windows-installer.ps1`
(`-Variant Light|Offline`, `-SkipNpm`, `-SkipNative`). Die Einzelschritte:

```powershell
$java = (Get-ChildItem C:\Repositories\LoopStudio\.installer\android\java -Directory | Select-Object -First 1).FullName
.\scripts\build-android-preview.ps1 -Targets aarch64 -SdkPath C:\Repositories\LoopStudio\.installer\android\sdk -JavaPath $java
C:\Repositories\LoopStudio\.installer\android\sdk\platform-tools\adb.exe install -r .\installers\android-preview\LoopStudio-0.9.10-Android-aarch64-Preview.apk
```

- In einem neuen Arbeitsordner vorher `.installer\android\user\debug.keystore` aus dem
  Hauptordner kopieren, sonst scheitert `install -r` an der Signatur (Deinstallieren löscht die
  App-Daten auf dem Tablet).
- Die App zielt auf SDK 37. Ab Android 17 blockiert das System Verbindungen ins lokale Netz
  ohne `ACCESS_LOCAL_NETWORK`. Das Build-Skript trägt die Berechtigung ins Manifest ein; erteilt
  wird sie bisher von Hand:
  `adb shell pm grant local.loopstudio.preview android.permission.ACCESS_LOCAL_NETWORK`.
- `-Targets aarch64` reicht für echte Tablets; `x86_64` nur für den Emulator.

## iPhone bauen

Unsignierte IPA über GitHub Actions: `gh workflow run ios-device.yml --ref <branch>` (läuft auf
`macos-15-intel`), Artefakt `LoopStudio-ios-device-ipa`; installiert wird unter Windows mit
Sideloadly und kostenloser Apple-ID. Auf dem iPhone ist im Native-Modus die Audio-Engine der
Taktgeber (`driven` in `useMediaPlayer.ts`), das Video-Element bleibt pausiert. iPhone und iPad
laufen auch im Browser auf WebKit (`iosDevice`); Handy-Oberfläche in `PhoneUi.tsx` und
`styles/25-phone.css` (kürzere Seite ≤ 520 px).

## GitHub Actions

Alle Workflows starten nur von Hand. Ausnahme: Die Linux-Prüfungen der CI (Frontend und
Rust-Crates, ohne den Windows-Job) laufen bei jedem Push auf `main` und bei Pull Requests. „Build
installers“ hat ein Häkchen pro Plattform (standardmäßig nur Windows); Android und iPhone haben
eigene Workflows (`android.yml`, `ios-device.yml`), der Mac ebenfalls (`macos.yml`, DMG für
Apple Silicon und Intel, siehe `MACOS.md`). Das gilt auch für BandSession.
`scripts/prepare-installer.py` versucht Downloads bei Netzfehlern und 5xx bis zu fünfmal und legt
jede geprüfte Datei nach SHA-256 in `.runtime-downloads/installer/sha256` ab. Die Installer
enthalten kein Python (das Skript prüft es); Python läuft nur beim Bauen. Windows- und
Mac-Builds halten diesen Ordner im Actions-Cache.

## Regeln im Code

- Oberflächentexte auf Englisch über `t('…')`, deutsche Übersetzung in `src/i18n.de.ts`. Ein
  Test prüft, dass jeder Text übersetzt ist; doppelte Schlüssel (z. B. `Song`) brechen die
  Typprüfung. Im Rust-Kern `crate::tr!` / `crate::trf!` mit englischem und deutschem Text.
- ONNX Runtime erlaubt nur eine Umgebung pro Prozess: neue Modelle über
  `fingering_command::shared_environment()` (Desktop: Analyse-Laufzeit; Android:
  `libonnxruntime.so` aus der APK).
- Projekte sind Ordner mit `project.loopstudio`, Aufnahme, `materials/*.json` (inhaltsadressiert)
  und `assets/` (Stems). Pfade im Projekt immer relativ; zum Anlegen `projects::destination`
  verwenden.
- Songtexte als LRC mit `[mm:ss.xx]` pro Zeile und `<mm:ss.xx>` pro Wort (`src/lyrics.ts`).

## Export und Import (.lspack)

- `src-tauri/src/project_exchange.rs`, `src/projectExchange.ts`, `src/ExchangePanels.tsx`: Ein
  Projekt oder eine Setlist mit allen Projekten als eine `.lspack`-Datei (ZIP, ungepackt
  gespeichert, Crate `zip` ohne Features). Darin `pack.json` (Projektliste mit SHA-256 je Datei,
  Setlist als Indizes) und `projects/<n>/<relativer Pfad>`.
- Welche Dateien mitgehen, bestimmt `projects::export_parts`: Projektdatei, Aufnahme, referenzierte
  `materials/`, deren Stems und der Rest von `assets/`; Takes nur auf Wunsch, eigene Dateien des
  Nutzers und versteckte Dateien nie.
- Import: neue Projekte entstehen in einem versteckten `.import-*`-Ordner und werden erst am Ende
  umbenannt. „Gleicher Stand“ = gleicher Name, gleiche Aufnahme, gleiche Session (ohne `key` und
  `speed`) und alle Dateien gleich. Eine Setlist gleichen Namens wird aktualisiert.
- Handy: Der Import kommt über die Dateiauswahl der Web-Ansicht und wird in den Cache kopiert.
  Export: iPhone nach `Documents/Exporte`; Android über den Speichern-Dialog, der eine
  `content://`-Adresse liefert (erst in den Cache packen, dann über `tauri-plugin-fs` kopieren).

## Band-Session

Konzept: https://claude.ai/artifact/YNxXdSd5W624SEPdpSSohF

- Master betreibt einen Hub auf Port 47800 (WebSocket für Nachrichten, HTTP `GET /files/<sha256>`
  für Projektdateien). Auch die Oberfläche des Masters verbindet sich über `127.0.0.1`; nur
  Clients von dort dürfen `anchor` senden.
- Uhrenabgleich: Offset aus Ping/Pong, Median der fünf schnellsten der letzten 30 Messungen.
  Gemessen im WLAN: Laufzeit 4,2 ms, Unsicherheit 3,8 ms.
- Song folgen: Master teilt jedes geöffnete Projekt (`project.open` mit Dateiliste und SHA-256),
  Slaves spiegeln es nach `<App-Daten>/band-cache/<key>` und öffnen es normal.
- Wiedergabe: Master sendet Anker (Zeit T, Position P, Tempo, läuft, A/B-Loop) bei jeder
  Änderung und alle 2 s; Slaves gleichen unter 250 ms über ±3 % Tempo aus, darüber per Sprung.
  Slaves sind standardmäßig stumm.
- Dateien: `src-tauri/src/band_sync.rs`, `band_fetch.rs`, `src/bandSync.ts`, `bandSession.ts`,
  `bandTransport.ts`, `useBandTransport.ts`, `BandSyncLab.tsx`, `BandBar.tsx`.
- Offen: Bedienung am Slave sperren, Spurauswahl pro Musiker mit Zuordnung GP-Spur → Stem,
  Komfort-Phase (Wiederverbinden, Setlist, mDNS), Karaoke-Vollbild, lokaler Ton am Slave.

## Web-Zugang (Browser-Clients)

Konzept: https://claude.ai/artifact/YCgKLn9Vx2ZCGPpy2QHZpb

- Ein Master (APK oder Desktop) betreibt unter Globale Einstellungen → Web-Zugang einen HTTP-Server
  auf Port 47810 (`src-tauri/src/web_access.rs`). Er liefert die eingebaute Oberfläche (im
  Debug-Build aus `dist/` oder `LOOPSTUDIO_WEB_DIST`), `/api/projects`, `/api/projects/<id>`,
  `/api/projects/<id>/materials/<sha256>` und `/p/<id>/<Pfad>` mit Byte-Bereichen.
- Beitritt per Code (QR-Code mit `?code=`), danach Token im Browser; Code und Tokens in
  `web-access.json` in den App-Daten.
- Die ausgelieferte Seite trägt `<meta name="loopstudio-web">`; daran erkennt `platform.ts` den
  Web-Client (`webClient`). Projekte werden nur gelesen: Übungsstand, eigene Loops und Notendaten
  bleiben in IndexedDB (`src/webClient.ts`, Zusammenführung in `src/webPractice.ts`).
- Im Browser nur die Übungsansicht; kein HTTPS, daher kein `crypto.subtle`, kein Mikrofon, kein
  Web MIDI (`crypto.randomUUID` wird ergänzt).

## PC-Heimdienst (eigene Geräte)

Konzept: https://claude.ai/artifact/C32ru7YBbk7fuQRDN7MJhZ

- Läuft im Server des Web-Zugangs (Port 47810), aber mit eigenem Schalter (Globale Einstellungen →
  PC-Heimdienst): Der Server läuft, solange einer der beiden Teile an ist, und lässt nur Tokens
  der eingeschalteten Teile herein. Eigener Gerätecode (Wort + 4 Ziffern, nach falschem Code 1 s
  Sperre für alle), Geräte-Tokens mit `kind: "device"` in `web-access.json`.
- Nur Geräte-Tokens dürfen `/api/device/…`: `POST /api/device/pair`, `GET /api/device/hello`,
  `DELETE /api/device`. Der PC kündigt sich per mDNS als `_loopstudio-home._tcp` an.
- Geräteseite: `src-tauri/src/home_link.rs` (Verbindung in `home-link.json`), Oberfläche in
  `src/HomeServicePanel.tsx`. Stufe 1 = Koppeln, Prüfen, Trennen.
- Stufe 2 = Rechenaufträge: `src-tauri/src/home_jobs.rs` (Blobs, Warteschlange am PC mit dessen
  Analyse-Einstellungen), `/api/blobs/…` (PUT gestreamt) und `/api/jobs/…`; am Gerät
  `home_analyze` in `home_link.rs`, Oberfläche in `AnalysisPanel.tsx` auf `mobileApp`.
  Einzelheiten und Stand: `docs/heimdienst.md`.
- Stufe 3 = Abgleich („PC als private Cloud“, PC maßgeblich): `src-tauri/src/home_sync.rs`,
  `/api/sync…`, Kennung je Projekt in `.loopstudio-sync-id`, Stand am Gerät in `home-sync.json`;
  Oberfläche `src/HomeSyncBar.tsx` (Projektliste am Gerät) und `src/homeSync.ts`.
  Effekt-Presets und Bibliothek gleichen sich mit ab (`src-tauri/src/home_sync/sound.rs`):
  gleiche Preset-IDs auf allen Geräten, MIDI-Plätze folgen dem PC.

## Automatische Songtext-Synchronisation

- `src-tauri/src/lyrics_align.rs`, `src/lyricsAlign.ts`: MMS-Forced-Aligner (int8-ONNX,
  356 MB, CC BY-NC) wird beim ersten Gebrauch geladen und per SHA-256 geprüft; CTC-Viterbi
  liefert Wortzeiten. Bevorzugt den Gesangs-Stem, wenn er den ganzen Song abdeckt.
