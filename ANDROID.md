# Android-Prüfung und Vorschau

Stand: 7. November 2026. Eine Android-Version lässt sich mit dem vorhandenen Tauri-/Rust-Kern bauen. Es wurden APKs für ARM64 (`aarch64`, typische aktuelle Telefone) und x86_64 (Emulator) erzeugt. Diese Dateien sind ausdrücklich eine **Android-Vorschau**, kein Ersatz für die vollständige Desktop-Anwendung.

Die Vorschau hat die separate Anwendungs-ID `local.loopstudio.preview` und Versionsbezeichnung `0.9.10`. Sie verwendet einen Debug-Schlüssel. Für eine reguläre Veröffentlichung wären ein verwalteter Release-Schlüssel, weitere Geräteprüfungen und die folgenden Portierungsarbeiten nötig.

## Tatsächlich auf diesem Rechner geprüft

Android-16-Emulator, x86_64, Google-APIs-Systemimage, WHPX-Hardwarebeschleunigung. Kein physisches Android-Gerät war über ADB verbunden; die ARM64-Datei wurde gebaut, nicht auf einem echten ARM64-Telefon ausgeführt.

Der Test `scripts/smoke-android.mjs` prüft in der installierten App:

- Start und sichtbare Vorschaukennzeichnung bei 412 CSS-Pixeln ohne horizontalen Seitenüberlauf.
- Demo laden, Notenansicht aufbauen und Audiowiedergabe mit fortschreitender Medienzeit.
- Eine erzeugte WAV-Datei über den Dateiinput importieren und abspielen.
- A/B-Marken bei 0,2 und 1,5 Sekunden setzen und die tatsächliche Wiederholung prüfen.
- Einen Loop speichern und über den nativen Befehl aus den gespeicherten Sessions zurücklesen.
- Eine erzeugte MIDI-Datei importieren, nach GP7 übertragen und die Note E4 anzeigen.

Die Dateitests verwenden DevTools zum Setzen des Dateiinputs und ausschließlich erzeugte Dateien im privaten Testverzeichnis der Vorschau. Der vollständige Ablauf durch verschiedene Android-Dokumentanbieter und Cloud-Dateiauswahlen ist damit noch nicht nachgewiesen. Hintergrundwiedergabe, Energiesparverhalten, Telefonunterbrechungen, ältere Android-Versionen und reale ARM64-Geräte sind ebenfalls nicht geprüft.

## Seit Vorschau 2 auf Android

- **Automatische Griffzuordnung**: Das Build-Skript nimmt die offizielle ONNX Runtime für Android (`com.microsoft.onnxruntime:onnxruntime-android:1.23.2`, MIT) ins APK auf und prüft, dass `libonnxruntime.so` für jede Architektur enthalten ist. Das Griffmodell (1,3 MB) wird beim ersten Gebrauch wie am Desktop mit fester Revision geladen.
- **Downloads**: Android stellt rustls keine System-Zertifikate bereit; dort werden die Mozilla-Wurzelzertifikate (`webpki-roots`) verwendet. Betrifft das Griffmodell und die optionale Klangbibliothek „MS Basic“ (51 MB).
- **Übungsfunktionen und Klänge**: Speed-Trainer, Einzähler, Audio-Engine (WebAssembly-AudioWorklet) und der SoundFont-Notenplayer laufen im WebView und brauchen keine eigene Portierung. Auf Geräten noch zu prüfen: Latenz und Last der Audio-Engine.

## Seit Vorschau 3 auf Android

- **Song und Spuren vorausgerechnet**: Die native Engine rechnet auf Android die Aufnahme und die Mixer-Spuren (Tempo, Tonhöhe) auf einem eigenen Thread rund 0,25 s im Voraus (`native_audio/ahead.rs`). Im Audio-Callback laufen nur noch das Mischen, die Takes und die Effektkette. Lautstärke und Stumm wirken sofort, Tempo und Tonhöhe rund 0,25 s später. War ein Block nicht rechtzeitig fertig, zählen die Audio-Einstellungen im Modus „Nativ“ unter „Läuft gerade“ einen Aussetzer; bei „USB direkt“ wird dieser Zähler nicht angezeigt (die Aussetzer unter „Details“ sind fehlende Samples vom Eingang).
- **Originaltempo ohne Tempo-Berechnung (Versuch)**: Bei 100 % ohne Transponieren umgehen Aufnahme und Spuren den Stretcher; nur die Abtastrate wird umgerechnet (`native_audio/direct.rs`). Einstellungen → USB direkt → Details zeigt die Last des Rechen-Threads und einen Schalter zum Vergleichen (gilt bis zum Neustart der App).
- **Noten aus Foto / Scan / PDF** (Werkzeuge → „Noten aus Foto“): Die Rust-Portierung von homr (`native-omr`, AGPL-3.0) ist als Bibliothek in die App eingebaut und läuft im App-Prozess, weil Android keine Hilfsprogramme aus beschreibbaren App-Ordnern starten lässt. Sie nutzt dieselbe ONNX Runtime wie die Griffzuordnung. Die drei homr-Modelle (etwa 140 MB) lädt die App beim ersten Gebrauch auf Knopfdruck aus den homr-Releases und prüft jede Datei per SHA-256; danach arbeitet die Erkennung offline. PDFs rendert PDFium (`bblanchon/pdfium-binaries`, chromium/8179, BSD-3-Clause/Apache-2.0); das Build-Skript lädt die Android-Bibliothek mit fester Prüfsumme und prüft, dass `libpdfium.so` im APK liegt.
- Im Container geprüft: Die Erkennung im Prozess liefert für die Testseiten dasselbe MusicXML wie das Desktop-Programm (`notes_ocr_mobile`-Tests). Auf Geräten noch zu prüfen: Speicherbedarf (Segmentierung einer ganzen Seite), Dauer und Wärme auf ARM64-Telefonen. „MusicXML speichern“ ist auf Android ausgeblendet, „Im Übungsraum öffnen“ funktioniert.
- Die anderen Werkzeuge (PDF-to-GP5, Guitar Tab OMR) bleiben auf Android gesperrt.

## Projekte und Jellyfin auf Android

- **Projekte**: „Neues Projekt“ und „Aktuelle Sitzung als Projekt speichern“ sind freigeschaltet. Die Aufnahme kommt aus der Android-Dateiauswahl (bis 512 MB) oder aus Jellyfin und wird ins Projekt kopiert. Projekte liegen im privaten App-Speicher (`app_data_dir/projects`), weil Android keinen frei beschreibbaren gemeinsamen Ordner bietet; eine Ordnerwahl gibt es dort nicht. Geöffnet werden sie über „Zuletzt verwendet“. „Projekt öffnen“ für beliebige `.loopstudio`-Dateien bleibt dem Desktop vorbehalten (Content-URIs des Storage Access Framework werden noch nicht unterstützt).
- **Jellyfin**: Anmelden, Bibliotheken durchsuchen und Videos/Songs holen funktioniert wie am Desktop, im Übungsraum und bei „Neues Projekt“.
- **Weitere Funktionen ohne KI**: Globale Einstellungen (Sprache; die Analyse-Modelle sind auf Android ausgeblendet), Werkzeuge in der Handy-Navigation, „Mit leerer Partitur beginnen“, Partitur entfernen und die Tempo-/Takterkennung. Diese dekodiert den Loop auf Android im WebView (mono, 22050 Hz) statt mit ffmpeg und verwendet dieselbe Schätzung (`estimate_rhythm_samples`).
- Weiterhin gesperrt: KI-gestützte Analyse (Spurtrennung, Notenerkennung) und die Tab-Erkennung (PDF-to-GP5, Guitar Tab OMR, Video-Ausschnitte). Exporte in gemeinsame Ordner (z. B. „MusicXML speichern“) brauchen noch den Storage Access Framework.
- Noch auf Geräten zu prüfen: Wiedergabe großer Projekt- und Jellyfin-Videos über das Asset-Protokoll, Speicherbedarf beim Kopieren großer Aufnahmen.

## Noch nicht portierte Funktionen

| Bereich | Aktueller Stand und nötige Arbeit |
| --- | --- |
| Demucs, Basic Pitch, MuScriptor, Rhythmusanalyse | Die Desktop-App startet externe Programme und benutzt Desktop-Laufzeitbibliotheken. Für Android sind passende NDK-Bibliotheken und eine mobile Ausführung innerhalb der App sowie Speicher-/Leistungstests nötig. |
| PDF-to-GP5 und Guitar Tab OMR | Die Desktop-Python-Laufzeit wird nicht in das APK gepackt. Der bisherige Python-Konverter und seine Bibliotheken können nicht unverändert übernommen werden. Eine Android-Laufzeit oder eine nachgewiesen gleichwertige native/ONNX-Pipeline müsste eigens integriert werden. (Die Notenerkennung aus Fotos ist seit Vorschau 3 portiert.) |
| Projektimport/-export | Projekte im App-Speicher funktionieren (siehe oben). Projekte und Setlists lassen sich als `.lspack`-Datei importieren und exportieren; der Export geht über den Speichern-Dialog von Android (Downloads, Cloud-Speicher). Einzelne `.loopstudio`-Projekte von außen öffnen braucht noch den Storage Access Framework statt Desktop-Dateipfaden. |
| Externer Guitar-Pro-Editor | Die Desktop-Integration startet Guitar Pro beziehungsweise Wine. Android benötigt eine eigene Intent-/Dokumentübergabe und ein abgestimmtes Verfahren für den Rückimport. |
| Benutzeroberfläche | Grundansicht und Wiedergabe funktionieren. Eine vollständige Prüfung von Touch-Bedienung, Tablets, Tastatur, Drehung und allen Notenbearbeitungsfunktionen steht aus. |

Die Desktop-Werkzeuge sind in der Android-Vorschau gesperrt; sie bleiben auf Windows und Linux verfügbar. Ein Hinweis in der App nennt die Einschränkungen. Die Android-Prüfung ersetzt keine der vorhandenen Desktop-Versionen.

## Nachbauen unter Windows

Benötigt werden Node.js 22+, Rust mit Android-Targets, Java 17+, Android SDK Platform 37/37.0, Build Tools, NDK `28.2.13676358` und für Tests ein Emulator mit Systemimage. Die auf diesem Rechner installierten Werkzeuge liegen isoliert unter `.installer/android/`; die vorhandene Java-Installation und Windows Developer Mode wurden nicht verändert.

```powershell
npm ci
./scripts/build-android-preview.ps1
# Alternativ vorhandene SDK-/JDK-Verzeichnisse angeben:
./scripts/build-android-preview.ps1 -SdkPath C:/Android/Sdk -JavaPath C:/Java/jdk-17
```

Ausgabe: `installers/android-preview/`, einschließlich SHA-256-Prüfsummen. Das Android-Projekt in `src-tauri/gen/android` wird erzeugt und nicht ins Repository aufgenommen. Wer die Anwendungs-ID ändert, muss ein bestehendes generiertes Android-Projekt vorher separat sichern und neu erzeugen.

Auf diesem Windows-System kann der offizielle Tauri-Build keine Symlinks anlegen. Das Skript lässt den Rust-Build laufen, prüft auf genau diesen Fehler, kopiert danach die fertige Bibliothek nach `jniLibs` und führt die passende Gradle-Aufgabe aus. Die bereits erledigte Rust-Aufgabe wird dabei übersprungen. Andere Buildfehler werden nicht übergangen. Debug-Symbole werden nur aus der kopierten APK-Bibliothek entfernt.

Beispieltest auf dem Emulator:

```powershell
.installer/android/sdk/platform-tools/adb.exe -s emulator-5554 install -r installers/android-preview/LoopStudio-0.9.10-Android-x86_64-Preview.apk
node scripts/smoke-android.mjs --adb .installer/android/sdk/platform-tools/adb.exe --serial emulator-5554 --output .installer/evidence/android
```

Das Skript erstellt Testdateien und Loops ausschließlich in der angegebenen Vorschau-App. Für weitere Entwicklung sind die AVD `LoopStudio-Test` und die SDK-Werkzeuge vorhanden. Die Linux-Pakettests liegen in den separaten WSL-Distributionen `LoopStudio-Packaging` und `LoopStudio-DebTest`.

## Primärquellen

- [Tauri: Android-Voraussetzungen](https://v2.tauri.app/start/prerequisites/#android).
- [Tauri: mobiler Bibliothekseinstieg](https://docs.rs/tauri-macros/latest/tauri_macros/attr.mobile_entry_point.html).
- [Tauri: Android-Dateiauswahl liefert Content-URIs](https://v2.tauri.app/plugin/dialog/).
- [Android: Einschränkungen für ausführbare Dateien im beschreibbaren App-Verzeichnis](https://developer.android.com/about/versions/10/behavior-changes-10#execute-permission).
