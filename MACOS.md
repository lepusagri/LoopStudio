# macOS (Mac mit Apple Silicon oder Intel)

Stand: 19. Dezember 2026. Arbeitszweig `feature/macos`.

## Pakete

Je Prozessor eine DMG-Datei, beide in der Offline-Variante (mit Modellen, kein Download nötig):

| Datei | Für |
| --- | --- |
| `LoopStudio-<Version>-macOS-Apple-Silicon.dmg` | Macs mit M1, M2, M3, M4 … |
| `LoopStudio-<Version>-macOS-Intel.dmg` | Macs mit Intel-Prozessor (auch Hackintosh) |

Mindestens macOS 12 (Monterey). Alles läuft in Rust mit ONNX Runtime, ohne Python:

- Spurtrennung (Demucs `htdemucs_6s`) und Notenerkennung aus Audio (Basic Pitch) mit FFmpeg,
- Tab-Erkennung aus PDF und Video (PDFium, PP-OCRv4, Guitar Tab OMR als ONNX, Tab-Labeler),
- Notenerkennung aus Bildern/PDFs (Rust-Portierung von homr 0.7.1),
- Jam-Plugin (JackTrip-Anbindung).

MuScriptor und der Songtext-Aligner (MMS) bleiben wie unter Windows ein optionaler Download in
der App. Die native Audio-Engine nutzt CoreAudio (Audio-Interfaces wie die Scarlett Solo werden
direkt erkannt, ASIO gibt es nur unter Windows).

## Installation und erster Start

1. DMG öffnen und LoopStudio in den Ordner „Programme“ ziehen.
2. Die App ist nur ad hoc signiert (kein Apple-Entwicklerkonto). macOS meldet beim ersten Start,
   dass die App nicht geprüft werden kann. Dann entweder
   - Systemeinstellungen → Datenschutz & Sicherheit → unten „Dennoch öffnen“ und bestätigen, oder
   - im Terminal: `xattr -dr com.apple.quarantine /Applications/LoopStudio.app`
3. Beim ersten Aufnehmen/Mithören fragt macOS nach dem Mikrofon, bei Band-Session und
   Heimdienst nach dem lokalen Netzwerk. Beides erlauben.

Meldet macOS „LoopStudio ist beschädigt“, hilft ebenfalls der `xattr`-Befehl oben.

Kommt beim Mithören nichts an: Systemeinstellungen → Datenschutz & Sicherheit → Mikrofon,
LoopStudio einschalten. Nach einem Update fragt macOS eventuell erneut (ad-hoc-Signatur);
notfalls mit `tccutil reset Microphone local.loopstudio.desktop` zurücksetzen und neu starten.

## Aufbau

- `.github/workflows/macos.yml`: baut je Prozessor auf einem eigenen Runner (`macos-15` für
  Apple Silicon, `macos-15-intel` für Intel), testet die Hilfsprogramme mit der fertigen
  Laufzeit (Spurtrennung eines Testtons, Tab-PDF, Noten-PNG/-PDF) und legt die DMG als Artefakt
  ab. Häkchen „prerelease“ veröffentlicht zusätzlich ein Pre-Release `macos-<commit>`.
- `release.yml` baut die beiden DMGs mit (Häkchen „macos“) und hängt sie ans Release.
- `scripts/prepare-macos.py`: legt Hilfsprogramme, ONNX Runtime, PDFium, FFmpeg und Modelle nach
  `.installer/macos/resources` und schreibt `.installer/tauri-macos-offline.json`.
- Die Tab-OMR-Modelle (`encoder.onnx`, `decoder.onnx`, `manifest.json`) liegen im Release
  `models-omr-1` dieses Repos. **Dieses Release nie löschen**, ohne es baut der Mac nicht.
  `release.yml` prüft es gleich zu Beginn; `macos.yml` hält alle Downloads zusätzlich im
  Actions-Cache (nach SHA-256), damit ein kurzer Ausfall einer Quelle den Build nicht stoppt.
- `src-tauri/Entitlements.macos.plist` und `hardenedRuntime: false`: Mit der gehärteten Laufzeit
  (Tauri-Standard) bekommt die App ohne Berechtigung `audio-input` nur Stille vom Eingang, das
  Mithören blieb stumm (19.12.).
- `src-tauri/Info.macos.plist`: Mikrofon, lokales Netz und Bonjour-Dienste, wird in die
  Info.plist der App übernommen.
- Die Laufzeiten liegen in `LoopStudio.app/Contents/Resources` (schreibgeschützt). Beim Start
  verlinkt die App sie nach `~/Library/Application Support/local.loopstudio.desktop/runtimes`
  (wie bei AppImage/DEB unter Linux), dort landen auch Zwischenspeicher und nachgeladene Modelle.

## Plugins (Audio Units und VST3)

- Die Effektkette lädt auf dem Mac Audio Units (Effekte `aufx`/`aumf`, auch AUv3 über die
  Systembrücke) und VST3-Plugins aus `~/Library/Audio/Plug-Ins/VST3` und
  `/Library/Audio/Plug-Ins/VST3`. Audio Units listet das System, ohne sie zu laden; sie stehen
  in der Liste als ein Eintrag „Audio Units“.
- Alle Plugin-Aufrufe außer der Klangberechnung laufen auf dem Hauptthread (libdispatch,
  `fx/external/thread.rs`); Fenster sind `NSWindow`s mit der Plugin-Ansicht
  (`fx/external/mac_window.rs`). AU ohne eigene Oberfläche bekommen die allgemeine
  (`AUGenericView`).
- Zustand einer Audio Unit: ihre `ClassInfo` als binäre plist (Base64 im Preset).
- Hardened Runtime bleibt aus, sonst dürften fremde Plugins nicht geladen werden.

## Spurentrennen: Geschwindigkeit messen

Demucs rechnet auf Macs mit Apple-Chip auf dem Prozessor, mit allen Leistungskernen (mindestens
vier Threads). CoreML (Grafik und Neural Engine) kann das Analyseprogramm mit `--device coreml`,
bei Fehlern übernimmt der Prozessor. Zwei Operationen der inversen Fourier-Transformation rechnet
CoreML falsch; sie bleiben auf dem Prozessor (`native-analysis/src/coreml_model.rs`). „Automatisch“ nutzt CoreML erst, wenn Messungen auf echten
Macs zeigen, dass es schneller ist und gleich klingt.

Die Messung vergleicht alle Wege mit dem bisherigen (vier Threads) und braucht keine Musikdatei.
Mit installierter App im Terminal, LoopStudio dabei schließen und das Netzteil anstecken:

```sh
xattr -dr com.apple.quarantine /Applications/LoopStudio.app
LOOPSTUDIO_LANGUAGE=de /Applications/LoopStudio.app/Contents/Resources/LoopStudio-runtime/loopstudio-analysis bench --report ~/Desktop/LoopStudio-Messung.txt
```

Der Bericht liegt danach auf dem Schreibtisch. `macos.yml` misst mit dem Häkchen „bench“ auch auf
dem virtuellen Mac von GitHub; das zeigt nur, was läuft, nicht das Tempo echter Macs.

## Lokal auf einem Mac bauen

Die Hilfsprogramme in einen eigenen Ordner (`target-workers`) bauen: macOS unterscheidet keine
Groß-/Kleinschreibung, das Programm `loopstudio-jam` würde sonst mit dem Ressourcenordner
`LoopStudio-jam` in `src-tauri/target/release` kollidieren.

```sh
npm ci
for crate in native-analysis native-tab-tools native-omr native-jam; do
  cargo build --manifest-path "$crate/Cargo.toml" --release --locked --target-dir target-workers
done
python3 scripts/prepare-macos.py --models
npm run tauri build -- --config .installer/tauri-macos-offline.json -- --locked
```

Die DMG liegt danach in `src-tauri/target/release/bundle/dmg/`.
