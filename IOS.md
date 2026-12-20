# iOS (iPhone/iPad)

Stand: 1. Dezember 2026. Arbeitszweig `feature/ios`, abgezweigt von `feature/android` (mobile Linie).

## Aufbau

- `src-tauri/tauri.ios.conf.json`: App-ID `local.loopstudio.ios`, Version, iOS 16 als Mindestversion.
- `src-tauri/Info.ios.plist`: wird beim Bauen in die Info.plist der App übernommen – lokales Netz
  und Bonjour-Dienst `_loopstudio._tcp` für die Band-Session, Mikrofon (spätere Aufnahme),
  Projekte in der Dateien-App, Wiedergabe bei gesperrtem Bildschirm.
- Downloads nutzen wie unter Android die Mozilla-Wurzelzertifikate (`webpki-roots`).
- `.github/workflows/ios.yml`: prüft den Rust-Kern für iOS und baut eine unsignierte App für den
  iOS-Simulator (Artefakte `LoopStudio-ios-simulator-AppleSilicon` und `-Intel`, jeweils auf einem Runner der passenden Architektur gebaut).

## Lokal auf dem Mac

```bash
xcode-select --install            # bzw. Xcode aus dem App Store
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
brew install xcodegen
npm ci
npm run tauri ios init
npm run tauri ios dev             # Simulator; mit --open in Xcode
```

Simulator-Artefakt aus GitHub: ZIP entpacken und die `.app` auf das laufende Simulator-Fenster ziehen.

Echtes iPad: in Xcode unter *Signing & Capabilities* das eigene Team wählen (kostenlose Apple-ID:
App läuft 7 Tage; Developer-Account: dauerhaft und TestFlight).

## Kostenlos aufs eigene iPhone (ohne Mac, ohne Developer-Account)

1. GitHub → Actions → „Build iOS device app (unsigned IPA)“ (läuft bei jedem Push auf
   `feature/ios`) → Artefakt `LoopStudio-ios-device-ipa` laden und entpacken.
2. Windows: iTunes und iCloud **von apple.com** installieren (nicht die Store-Versionen), dann
   Sideloadly (sideloadly.io).
3. iPhone per USB anschließen, „Diesem Computer vertrauen“. In Sideloadly die `.ipa` wählen,
   Apple-ID eintragen, Start. Die Apple-ID-Anmeldung geht an Apple, nicht an Sideloadly-Server
   (bei Bedenken eine zweite, kostenlose Apple-ID nehmen).
4. iPhone: Einstellungen → Datenschutz & Sicherheit → Entwicklermodus an (Neustart), dann
   Einstellungen → Allgemein → VPN & Geräteverwaltung → eigene Apple-ID → Vertrauen.

Grenzen der kostenlosen Apple-ID: App läuft 7 Tage (danach in Sideloadly neu installieren,
Daten bleiben), höchstens 3 selbst signierte Apps gleichzeitig.

## Native Audio-Engine

Läuft wie unter Android über cpal, hier auf CoreAudio (`src-tauri/src/native_audio/`). Vor dem
ersten Stream stellt `ios_session.rs` die Audiositzung auf Wiedergabe + Aufnahme
(PlayAndRecord, Lautsprecher statt Hörmuschel, 48 kHz bevorzugt). Ein USB-C-Interface
(z. B. Scarlett Solo) wird dann für Ein- und Ausgabe genutzt; iOS kennt nur ein Gerät, die
Eingänge erscheinen als Kanäle. Puffergröße aus den Audio-Einstellungen geht als bevorzugte
IO-Dauer an die Sitzung. In der App: Globale Einstellungen → Audio → Modus „Native“.

## Effekt-Plugins (AUv3)

Prototyp seit 20.12.2026 (Branch `feature/auv3-ios`): Audio-Unit-Erweiterungen installierter Apps
(z. B. kostenlose Amp-Simulationen aus dem App Store) laufen in der Effektkette wie AU auf dem Mac.

- Code: `src-tauri/src/native_audio/fx/external/au.rs` (gemeinsam mit dem Mac, über die AUv2-API
  und Apples Brücke), Fenster in `ios_window.rs`. Kein Swift nötig, keine Berechtigung.
- Erweiterungen laufen in einem eigenen Prozess: Erzeugen geht asynchron
  (`AudioComponentInstantiate`, außerhalb des Hauptthreads abgewartet), das Fenster kommt als
  View-Controller (`kAudioUnitProperty_RequestViewController`) und wird im Vollbild mit „Fertig“
  gezeigt. Der Zustand reist wie am Mac als `ClassInfo`-Plist im Preset.
- Oberfläche: im Effekt-Hinzufügen-Blatt der Reiter „Audio Units“; keine Ordner.
- Grenzen: kein Latenzausgleich, keine Plugin-Regler pro Szene, Apples eingebaute Effekte haben
  kein eigenes Fenster.

## Offen

- ONNX Runtime für iOS (Griffzuordnung, Noten aus Foto, Spurtrennung) – iOS lädt keine
  nachgeladenen Bibliotheken, die Laufzeit muss fest eingebunden werden.
- Oberfläche: mobile Kennzeichnung (`src/platform.ts` erkennt bisher nur Android).
- Signierte Builds und TestFlight in GitHub Actions.
