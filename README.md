# LoopStudio

**Das Übungsstudio für Gitarre und Band.** Song oder Video öffnen, eine Passage als A/B-Loop
markieren und sie so lange üben, bis sie sitzt: langsamer, transponiert, mit Noten, Tabs,
Songtext, getrennten Instrumentenspuren und dem eigenen Gitarrensound. Für die Bandprobe folgen
Tablets und Browser einem Master-Gerät synchron.

LoopStudio läuft lokal. Aufnahmen, Analysen und Projekte bleiben auf dem eigenen Rechner.

![LoopStudio beim Vorbereiten: Loops, Wellenform und Übungseinstellungen](docs/manual/img/02-vorbereiten.jpg)

| | |
| --- | --- |
| **Version** | 0.9.6 |
| **Plattformen** | Windows x64, Linux x64 (DEB, AppImage), Android und iPhone (Vorschau), Browser (über einen Master) |
| **Technik** | Tauri 2 mit Rust-Kern, React/TypeScript, alphaTab |
| **Sprache** | Englisch und Deutsch, umschaltbar unten in der Seitenleiste |
| **Handbuch** | [MANUAL.md](MANUAL.md) · [PDF](docs/manual/LoopStudio-Handbuch.pdf) |

## Funktionen

**Üben**
- A/B-Loops setzen, ziehen und auf ganze Takte einrasten lassen; beliebig viele Loops pro Song speichern
- Tempo 25–200 % ohne Tonhöhenänderung, Tonhöhe ±12 Halbtöne, Feinstimmung in Cent
- Speed-Trainer (Tempo steigt mit jedem Durchlauf), Einzähler, Einstellungen pro Loop gespeichert
- Zwei klar getrennte Modi: Üben (dunkle Bühne, Taste F) und Vorbereiten (Werkbank mit den Seiten Loops, Songtext, Noten, Klang)
- Solo übernehmen: Soloabschnitte markieren, beim Üben als Wechsel, untereinander oder als Tab-Block mitten in Akkorde + Text

**Heraushören und Noten**
- Spurtrennung in sechs Spuren (Gesang, Gitarre, Bass, Schlagzeug, Piano, Rest) für ganze Songs bis 10 Minuten, mit Spurmixer
- Notenerkennung mit Basic Pitch oder MuScriptor als prüfbarer Vorschlag; Griffberechnung für Gitarre
- Guitar Pro (GP, GP5) und MIDI laden, automatisch mit der Aufnahme synchronisieren (Takt für Takt, mit Prüfstellen) oder von Hand
- Noten & Tabulatur, Griffbrett, Piano-Waterfall, Taktansicht mit Akkorden, eingebauter Noteneditor (Fretwork), Bearbeitung in Guitar Pro
- Werkzeuge: Tabs aus PDF/Bild, Tab-Zeile (OMR), Tabs aus Video, Noten aus Foto (homr in Rust)

**Songtext**
- Text, LRC oder UltraStar laden, synchronisierte Texte in LRCLIB suchen
- Synchronisieren per Tippen (Zeile oder Wort) oder automatisch aus dem Gesangs-Stem
- Songtext über dem Video, Karaoke-Vollbild für den Gesang, Songtext-Vollbild mit Akkorden

**Klang und Aufnahme**
- Native Audio-Engine mit ASIO (Windows) bzw. AAudio (Android)
- Takes pro Loop-Durchgang aufnehmen, mit Vorzähler; Takes folgen Tempo und Tonhöhe
- Effektketten als Signalweg: Gate, Kompressor, Amp (NAM A1/A2), Cabinet (Impulsantwort), EQ, Hall, Chorus, Delay, Tonhöhe (virtuelles Kapo); Presets auf Plätzen 1–99 mit Szenen, pro Loop zugeordnet; Live-Mithören für Gitarre und Gesang
- Stimmgerät (Gitarre, 7-Saiter, Bass), hört den Eingang vor der Effektkette

**Zusammenspielen**
- Band-Session im WLAN: Master wählt Song, Setlist, Tempo und Loop; Tablets folgen synchron, jeder wählt seine Notenspur
- Web-Zugang: weitere Musiker üben oder spielen im Browser mit, ohne Installation (QR-Code)
- Jam übers Netz: Bandprobe oder Unterricht über JackTrip-kompatibles Plugin
- Eigener Bereich „Verbinden“ für Band-Session, Jam, Browser und PC-Heimdienst (Tablets und Handys lassen am PC rechnen und gleichen Projekte ab)
- Projekte und Setlists als eine `.lspack`-Datei exportieren und importieren; Assistent für neue Projekte
- MIDI-Steuerung (Fußschalter, Pads), Jellyfin als Quelle für Songs und Videos

## Installation

Fertige Pakete entstehen über GitHub Actions (Workflow **Build installers**, Veröffentlichung als
GitHub-Release) oder lokal:

| Paket | Bauen |
| --- | --- |
| Windows-Setup (Light / Offline) | `.\build-windows-installer.ps1` → `installers\light`, `installers\offline` |
| Android-APK | `.\build-android-apk.ps1` → `installers\android` |
| Linux DEB / AppImage | GitHub Actions, siehe [INSTALLERS.md](INSTALLERS.md) |

**Light** lädt die großen Analysemodelle bei Bedarf nach (Globale Einstellungen → Modelle und
Erkennung → Standardmodelle einrichten, etwa 450 MB). **Offline** enthält sie bereits. Details:
[INSTALLERS.md](INSTALLERS.md), Android: [ANDROID.md](ANDROID.md).

## Aus dem Quellcode starten (Windows)

Voraussetzungen: Node.js 22, Rust ab 1.92, Windows-C++-Buildtools mit Windows SDK, WebView2 und
für ASIO einmalig `winget install LLVM.LLVM`.

```powershell
npm ci
./setup-analysis.ps1          # Analyse-Laufzeit: ONNX Runtime, OpenVINO, Demucs-Modell
./setup-tab-tools.ps1 -SkipOmr # optional: native Tab-Werkzeuge
./setup-notes-ocr.ps1          # optional: Noten aus Foto (homr in Rust)
./build-local.ps1              # baut App, Analyse-, Tab- und Jam-Programm, mit ASIO
```

Zum Entwickeln: `.\scripts\dev.ps1` (setzt die Laufzeitpfade, richtet ASIO ein und startet
`tauri dev`, der Rust-Code voll optimiert; `-Fast` baut schneller, aber ohne volle Optimierung,
`-NoAsio` ohne ASIO, `-Install` führt vorher `npm ci` aus).

Laufzeitordner neben der EXE, alternativ über Umgebungsvariablen:

| Ordner | Inhalt | Variable |
| --- | --- | --- |
| `LoopStudio-runtime` | Spurtrennung, Notenerkennung, FFmpeg | `LOOPSTUDIO_RUNTIME` |
| `LoopStudio-tools-runtime` | Tab-Werkzeuge (PDF, OCR, OMR) | `LOOPSTUDIO_TOOLS_RUNTIME` |
| `LoopStudio-omr-runtime` | Noten aus Foto | `LOOPSTUDIO_OMR_RUNTIME` |
| `LoopStudio-jam` | Jam-Plugin `loopstudio-jam` | – |

Modellgewichte und Laufzeitbibliotheken liegen nicht im Repository; die Setup-Skripte laden sie
mit festen Revisionen und SHA-256-Prüfsummen.

## Projektaufbau

```text
src/               Oberfläche (React/TypeScript), Texte englisch, Deutsch in src/i18n.de.ts
src-tauri/         Rust-Kern: Projekte, Audio-Engine (native_audio/), Band-Session, Web-Zugang, Jellyfin
native-analysis/   Spurtrennung (Demucs ONNX), Basic Pitch, MuScriptor, Griffsuche
native-tab-tools/  Tab-Erkennung aus PDF, Bild und Video
native-omr/        Notenerkennung aus Fotos (Rust-Portierung von homr)
native-jam/        Jam-Plugin, JackTrip-kompatibel
vendor/fretwork/   eingebetteter Noteneditor
```

Ein Übungsprojekt ist ein Ordner:

```text
Mein Song/
  project.loopstudio   Name, Loops, Tempo und letzter Arbeitsstand
  media/               Kopie der Aufnahme
  materials/           Noten und Loop-Daten (inhaltsadressiert)
  assets/audio/        getrennte Spuren (Ogg Vorbis)
  assets/notation/     GP7-Partituren, MIDI-Originale
```

Pfade sind relativ; zum Sichern oder Umziehen den ganzen Ordner kopieren.

## Prüfen

```powershell
npm test                     # Vitest, inkl. Übersetzungstest
npm run check                # Prettier, ESLint, TypeScript, Tests
cargo test --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path native-analysis/Cargo.toml --locked
cargo test --manifest-path native-tab-tools/Cargo.toml --locked
```

Integrationstests mit echten Modellen sind mit `--ignored` markiert und brauchen die
eingerichteten Laufzeiten (`LOOPSTUDIO_TEST_RUNTIME`, `LOOPSTUDIO_TOOLS_RUNTIME`).

## Branches

`main` ist die Desktop-Linie, `feature/android` die Android-Linie; `main` wird regelmäßig nach
`feature/android` gemergt. Neue Funktionen entstehen auf eigenen `feature/…`-Branches. Hinweise
für die Arbeit mit Claude stehen in [CLAUDE.md](CLAUDE.md).

## Quellen und Lizenzen der Abhängigkeiten

| Komponente | Lizenz | Verwendung |
| --- | --- | --- |
| [Demucs](https://github.com/facebookresearch/demucs), [htdemucs_6s ONNX](https://huggingface.co/StemSplitio/htdemucs-6s-onnx) | MIT | Spurtrennung |
| [basic-pitch-rs](https://github.com/AThevon/basic-pitch-rs) | Apache-2.0 | Notenerkennung |
| [MuScriptor](https://github.com/muscriptor/muscriptor) | Code MIT, Gewichte **CC BY-NC 4.0** | Notenerkennung (optional) |
| [tab-labeler v3](https://huggingface.co/cstr/tab-labeler-onnx) | CC BY 4.0 | Griffzuordnung |
| [homr](https://github.com/liebharc/homr) | **AGPL-3.0** | Noten aus Foto (`native-omr`) |
| [Guitar Tab OMR](https://huggingface.co/kk9293/guitar-tab-omr) | Modelllizenz „other“ | Tab-Zeile (experimentell) |
| [PDF-to-GP5](https://github.com/F100Pilot/PDF-to-GP5), [RapidOCR / PP-OCRv4](https://github.com/RapidAI/RapidOCR) | MIT, Apache-2.0 | Tabs aus PDF/Bild |
| MMS Forced Aligner (int8-ONNX) | **CC BY-NC** | automatische Songtext-Synchronisation |
| [alphaTab](https://github.com/CoderLine/alphaTab) | MPL-2.0 | Notendarstellung |
| [Fretwork](vendor/fretwork/UPSTREAM.md) | MIT | Noteneditor |
| [Signalsmith Stretch](https://signalsmith-audio.co.uk/code/stretch/) | MIT | Time-Stretch und Pitch-Shift |
| [spessasynth_lib](https://github.com/spessasus/spessasynth_lib), MuseScore „MS Basic“ | Apache-2.0, MIT | Instrumentenklänge |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime), [OpenVINO](https://github.com/openvinotoolkit/openvino) | MIT, Apache-2.0 | Modell-Laufzeit |
| [PDFium-Builds](https://github.com/bblanchon/pdfium-binaries) | BSD-3/Apache-2.0 | PDF lesen |
| [FFmpeg-Build](https://www.gyan.dev/ffmpeg/builds/) | enthält GPL-Komponenten | Audio/Video dekodieren |

Gepinnte Revisionen und Prüfsummen stehen in den Setup-Skripten, in `scripts/prepare-installer.py`
und in `native-analysis/src/muscriptor/mod.rs`. Nicht-kommerzielle Modelle (CC BY-NC) werden in
der App vor dem Download genannt.
