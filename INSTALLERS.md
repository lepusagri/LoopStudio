# LoopStudio-Installer

Es gibt zwei Varianten für Windows x64 und Linux x64:

| Variante | Inhalt |
| --- | --- |
| Light | Anwendung mit Tab-Erkennung samt Modellen und den Programmen für Audioanalyse und Notenerkennung. Deren große Modelle lädt die App bei Bedarf nach. |
| Offline | Zusätzlich Demucs `htdemucs_6s`, das Tab-Labeler-Modell und die Modelle der Notenerkennung (homr). |

Die Installer enthalten kein Python und brauchen keins. Tab-Erkennung, Notenerkennung und Audioanalyse sind Rust-Programme mit ONNX Runtime, PDFium und OpenVINO.

MuScriptor-Modelle sind in beiden Varianten ein separater, optionaler Download. Guitar Pro wird nicht mitgeliefert. Unter Linux benötigt die Guitar-Pro-Anbindung eine vorhandene Wine-Installation und Guitar Pro.

## Installation

Windows: die jeweilige `Setup.exe` starten. Die Installation erfolgt für den aktuellen Benutzer. Wer über eine Version bis 0.9.9 installiert, wird deren mitgelieferte Python-Laufzeit dabei los.

Linux: Das Debian-Paket richtet die Anwendung samt Desktop-Eintrag ein. Auf Ubuntu 24.04 beispielsweise `sudo apt install ./LoopStudio-0.9.10-Linux-x64-Light.deb` verwenden. Alternativ das AppImage ausführbar machen und starten (`chmod +x LoopStudio*.AppImage`). AppImages benötigen FUSE 2 oder können mit `--appimage-extract-and-run` gestartet werden. Die Pakete werden auf Ubuntu 24.04 gebaut; ältere Distributionen sind nicht zugesichert.

AppImage und DEB enthalten dieselben Programme, Bibliotheken, FFmpeg und Modelle. Das DEB nimmt nur die Bibliotheken für Oberfläche, Audio und OpenCL aus Ubuntu-Paketen; `apt` installiert sie automatisch. Für die Erstinstallation müssen sie über Internet, einen lokalen Paketspiegel oder einen Paketcache verfügbar sein. In einem Paket-Installationsskript wird nichts heruntergeladen.

Bei Light in den globalen Einstellungen **Standardmodelle einrichten** wählen und die Anwendung anschließend neu starten. Das lädt Demucs und den Tab-Labeler und prüft sie per SHA-256. Die Modelle der Notenerkennung (etwa 140 MB) bietet **Noten aus Foto / Scan** beim ersten Öffnen zum Herunterladen an. Offline enthält alle diese Modelle bereits. Unter Linux liegen nachgeladene Modelle im beschreibbaren Anwendungsdatenverzeichnis; die Ressourcen des Installationspakets werden darüber eingebunden.

Die Installer sind nicht mit einem Herausgeberzertifikat signiert. Prüfsummen befinden sich neben den Paketen in `SHA256SUMS.txt`.

## Reproduzierbarer Build

Voraussetzungen: Node.js 22, Rust stable, Python 3.12 oder neuer nur zum Vorbereiten der Pakete (es kommt nicht hinein); unter Windows zusätzlich die MSVC-Buildwerkzeuge. Die Laufzeitversionen und Downloads sind in `scripts/prepare-installer.py` festgelegt und mit SHA-256 geprüft.

Kurzform unter Windows: `.\build-windows-installer.ps1` baut beide Setups nach `installers\light` und `installers\offline` (`-Variant Light` oder `-Variant Offline` für nur eine Variante). Die Einzelschritte:

PowerShell unter Windows:

```powershell
npm ci
$env:CARGO_TARGET_DIR = Join-Path $PWD 'src-tauri/target'
cargo build --manifest-path native-analysis/Cargo.toml --release --locked
cargo build --manifest-path native-tab-tools/Cargo.toml --release --locked
cargo build --manifest-path native-omr/Cargo.toml --release --locked
cargo build --manifest-path native-jam/Cargo.toml --release --locked
python scripts/prepare-installer.py
npm.cmd run tauri build -- --config .installer/tauri-light.json --features asio -- --locked
# Ausgabe vor dem nächsten Build separat sichern.
python scripts/prepare-installer.py --models
npm.cmd run tauri build -- --config .installer/tauri-offline.json --features asio -- --locked
```

Die Windows-Ausgabe liegt in `src-tauri/target/release/bundle/nsis/`. Beide Builds verwenden denselben Ausgabedateinamen. Ohne ASIO (`--features asio` weglassen) braucht der Build kein LLVM und kein ASIO-SDK.

Die Guitar-Tab-OMR-Modelle liegen als Release `models-omr-1` in diesem Repository (ONNX-Umwandlung von `kk9293/guitar-tab-omr`, siehe `tooling/export_tab_omr.py`). Dieses Release nie löschen: Windows, Linux, Mac und Raspberry Pi laden es beim Bauen.

GitHub Actions: Den Workflow **Build installers** manuell starten. Der Windows-Job erstellt die beiden NSIS-Setups (Light und Offline) als Artifact `LoopStudio-Windows-x64-installers`. Der Linux-Job erstellt AppImage und DEB, jeweils als Light und Offline, installiert die DEBs und lässt die installierten Programme eine Testtabulatur und Testnoten lesen.

Unter Linux baut `npm run tauri build -- --config .installer/tauri-light.json -- --locked` nach `python scripts/prepare-installer.py` beide Pakete. Die Paketabhängigkeiten des DEBs stehen in `DEB_DEPENDS` in `scripts/prepare-installer.py`.

`prepare-installer.py` lässt am Ende die bereitgestellten Programme laufen (Tabs aus Bild und PDF, mit `--models` auch Notenerkennung und Spurtrennung) und bricht ab, wenn noch eine Python-Datei im Paket liegt. Das ersetzt keinen Installationstest auf einem frischen Zielsystem.

Den früheren Python-Konverter (PDF-to-GP5) gibt es nur noch für Vergleiche in der Entwicklung: `build-local.ps1 -PythonTabTools`.

## Raspberry Pi 5 (Linux ARM64)

Der Workflow *Build installers* baut zusätzlich im Job `linux-arm64` ein leichtes DEB für Raspberry Pi OS 64-Bit (Bookworm oder Trixie), gedacht als Band-Master mit Web-Clients. Es enthält die Tab-Erkennung samt Modellen und kein Python; die übrigen Standardmodelle lädt die App bei Bedarf nach. Installation auf dem Pi: `sudo apt install ./LoopStudio_<version>_arm64.deb`.

Für einen schnellen Test direkt auf dem Pi: `scripts/build-pi.sh` (dauert auf dem Pi deutlich länger als in GitHub Actions). Spurtrennung und Notenerkennung laufen auf dem Pi langsam; Projekte besser am PC vorbereiten.
