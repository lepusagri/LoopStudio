# PC-Heimdienst – Konzept, Stand und Übergabe

Stand: 14.12.2026 · Branch `feature/heimdienst` (Arbeitsordner `.wt/heimdienst`, abgezweigt von
`main` bei `5be490b`) · Stufe 1 committet in `0bcbda4`, Stufe 2 (Rechenaufträge) danach, siehe
Abschnitt 7. Stufe 3 (Abgleich) auf `feature/home-sync`, siehe Abschnitt 8.

Diese Datei ist die Übergabe für die Weiterarbeit (anderer Claude-Account, anderer PC). Sie fasst
das Konzept, alle getroffenen Entscheidungen, den umgesetzten Stand, die Prüfungen und die
nächsten Schritte zusammen. Das ausführlichere Konzept mit Schaubild liegt zusätzlich als
Artifact vor: https://claude.ai/artifact/C32ru7YBbk7fuQRDN7MJhZ (privat, nur für den Besitzer
sichtbar – der andere Account sieht es nur, wenn es geteilt wird; alles Wesentliche steht hier).

---

## 1. Worum es geht

Auf Tablet und Handy (Android, iOS) gibt es keine Spurtrennung und keine Notenerkennung: Die
Analyse-Laufzeit (ONNX Runtime, `htdemucs_6s.onnx`, `loopstudio-analysis`) gibt es nur am
Desktop. Außerdem fehlt eine Möglichkeit, den Workspace (alle Projekte) zwischen Geräten
abzugleichen.

**Idee:** Der PC des Nutzers wird zum **Heimdienst** für dessen eigene Geräte, mit zwei Aufgaben:

1. **Rechenaufträge:** Das Mobilgerät schickt die Aufnahme, der PC trennt Spuren bzw. erkennt
   Noten oder synchronisiert Songtexte, das Gerät holt das Ergebnis ab.
2. **Workspace-Abgleich:** Der PC hält den maßgeblichen Stand aller Projekte, jedes Gerät gleicht
   sich mit ihm ab („persönliche Cloud“ ohne fremden Server).

Beides läuft über **einen** Dienst, **eine** Kopplung und dieselbe Dateiübertragung.

## 2. Getroffene Entscheidungen

| Frage | Entscheidung | Begründung |
|---|---|---|
| Eigener Server oder Web-Zugang erweitern? | Im Server des Web-Zugangs (`web_access.rs`, Port 47810), aber mit **eigenem Schalter** | Kopplung, Tokens, Dateiauslieferung mit Byte-Bereichen gibt es dort schon |
| Gleicher Code wie Web-Zugang? | **Nein, eigener Gerätecode** | Der Web-Zugangs-Code wird an die Band weitergegeben; Schreibrechte dürfen damit nicht entstehen |
| Codelänge | Wort + **4 Ziffern** (`OWL-6342`), nach falschem Code 1 s Sperre für alle | 2 Ziffern wären im LAN in Minuten durchprobiert; so dauert es Tage |
| Wie findet das Gerät den PC? | mDNS (`_loopstudio-home._tcp`) + Code eintippen; Adresse von Hand als Ausweg | Die App hat keinen QR-Scanner; ein QR-Code würde am Handy den Browser öffnen, nicht die App |
| Übertragungsformat Stems | **Ogg Vorbis wie heute** (q6, ~190 kbit/s, ~30–35 MB für 6 Spuren à 4 min) | Die App dekodiert in Rust (Symphonia), Formate des Betriebssystems sind egal. FLAC (3–4× so groß) ist nicht nötig, Opus kann Symphonia 0.5 nicht dekodieren |
| Safari/Web-Client | Kein Thema | Der Web-Client spielt keine Stems ab (`readStems` nutzt `invoke`); es geht nur um die Apps |
| Git als Versionsverwaltung des Workspace | **Nein** | Große Binärdateien, Repo wächst endlos, zeilenweises Mergen zerstört JSON. Ein Verlauf lässt sich später aus Abgleichsständen + inhaltsadressierten Dateien bauen |
| Reihenfolge | **Stufe 2 vor Stufe 3** (Entscheidung 14.12.) | Stufe 2 löst die fehlende Spurtrennung auf Mobilgeräten sofort |
| Oberfläche Stufe 2 | Entwurf freigegeben (14.12.): https://claude.ai/artifact/DUrx9Wd5Tyx3BRxNBQJMa4 | Knöpfe „Am PC trennen/erkennen lassen“, Fortschritt in vier Schritten, Auftragsliste am PC, Spurmixer auf Tablet/Handy freigeschaltet |
| Konflikte in `project.loopstudio` (für Stufe 3) | Empfehlung, noch nicht endgültig bestätigt: feldweise gegen den letzten gemeinsamen Stand zusammenführen, im Zweifel gewinnt der PC und die Gerätefassung bleibt als Kopie „Song (Tablet)“ | Materialien und Stems sind inhaltsadressiert und kommen sich nie in die Quere |

## 3. Ausbaustufen

| Stufe | Inhalt | Stand |
|---|---|---|
| 1 | Heimdienst + Kopplung: Geräte-Token neben Lese-Token, Server nimmt POST/DELETE an, Einstellungen am PC, „Mit PC verbinden“ am Gerät | **erledigt** (`0bcbda4`), noch nicht auf echten Geräten getestet |
| 2 | Rechenaufträge: Hochladen per SHA-256 (fortsetzbar), Warteschlange am PC, Fortschritt, Abholen | **gebaut** (14.12.), `cargo check`/Tests unter Linux grün; am Gerät getestet: Spuren trennen am PC funktioniert (14.12.), Rest offen |
| 3 | Abgleich von Hand: Manifest, Vergleich gegen letzten gemeinsamen Stand, Hoch-/Herunterladen, Zusammenführen der Projektdatei, Papierkorb für Gelöschtes | offen |
| 4 | Automatik und unterwegs: Abgleich beim Öffnen/Schließen, nur im WLAN, Warnung bei fremder Adresse, Anleitung Tailscale/WireGuard, Dienst im Infobereich | offen |

## 4. Umgesetzt in Stufe 1

### 4.1 PC-Seite: `src-tauri/src/web_access.rs`

- **Zwei Teile in einem Server:** `Shared` hat `browsers_on` und `home_on` (`AtomicBool`).
  `switch(app, state, kind, on)` startet den Server beim ersten eingeschalteten Teil und stoppt
  ihn, wenn beide aus sind. `Shared::touch` lässt ein Token nur herein, wenn sein Teil an ist.
- **Token-Arten:** `enum Kind { Browser, Device }`, gespeichert als `kind` in
  `web-access.json` (App-Daten). Alte Einträge ohne `kind` gelten als `browser` (Test
  `stored_tokens_without_kind_are_browsers`). Geräte haben zusätzlich `platform`
  (`"android"`/`"ios"`).
- **Gerätecode:** `device_code` in `web-access.json`, erzeugt von `new_device_code()`
  (Wort + 1000–9999). Vergleich wie beim Browsercode tolerant (`same_code`: Groß/klein,
  Bindestriche, Leerzeichen egal).
- **Brute-Force-Schutz:** `pair_blocked_until` – nach falschem Code lehnt `pair()` 1 s lang
  jeden Versuch mit 429 ab (global, nicht pro Verbindung).
- **Anfragen mit Inhalt:** `read_head` liefert jetzt Kopf + bereits gelesenen Teil des Inhalts,
  `read_body` liest bis `Content-Length` (höchstens `MAX_BODY` = 64 KiB, sonst 413). Ohne
  `Content-Length` gibt es keinen Inhalt. POST/DELETE nur unter `/api/device…`, sonst 405.
  **Für Uploads in Stufe 2 muss das gestreamt werden** (nicht in den Speicher lesen).
- **Endpunkte:**
  - `POST /api/device/pair` – ohne Token. Inhalt `{code, name, platform}` → `{token, name}`
    (`name` = PC-Name). Fehler: 403 „Falscher Code“, 429 „bitte warten“, 403 „Heimdienst aus“.
  - `GET /api/device/hello` – Geräte-Token → `{name, version, analysisReady}`
    (`analysis_ready()` aus `analysis.rs`).
  - `DELETE /api/device` – Gerät meldet sich selbst ab.
  - Browser-Tokens bekommen an `/api/device/…` 403. Geräte-Tokens dürfen die lesenden
    Browser-Routen (`/api/projects`, `/p/…`) mitbenutzen.
- **Tauri-Befehle (neu):** `home_service_start`, `home_service_stop`, `home_service_status`,
  `home_service_new_code`, `home_service_remove`. Bestehende `web_access_*` steuern nur noch den
  Browser-Teil; `web_access_status().running` heißt jetzt „Browser-Teil an“.
- `host_name()` liefert `COMPUTERNAME`/`HOSTNAME` (Fallback „LoopStudio“); wird auch von
  `/api/info` benutzt.

### 4.2 Ankündigung im Netz: `src-tauri/src/band_discovery.rs`

- `announce()` und `discover()` nehmen jetzt den Dienstnamen als Parameter.
- Neu: `HOME_SERVICE = "_loopstudio-home._tcp.local."`, `home_announce()`,
  `home_announce_stop()` (vom Schalter in `web_access::switch` aufgerufen) und der Befehl
  `home_discover(wait_ms)` (liefert dieselbe `FoundMaster`-Liste wie die Band-Suche).
- Android braucht dafür die Multicast-Sperre: Die Oberfläche ruft `setMulticast(true)` aus
  `bandSession.ts` und gibt sie nur frei, wenn keine Band-Session läuft.

### 4.3 Geräteseite: `src-tauri/src/home_link.rs` (neu)

- Verbindung in `home-link.json` in den App-Daten: `{address, port, token, name}`.
- Befehle: `home_link_status` (ohne Token), `home_link_pair(address, port?, code, name,
  platform)`, `home_link_check` (→ `state: "ok" | "unreachable" | "unknown"`; `unknown` = PC kennt
  das Gerät nicht mehr → neu koppeln), `home_link_unpair` (DELETE am PC, best effort, dann Datei
  löschen).
- HTTP über das vorhandene `reqwest::blocking` in `spawn_blocking`. **reqwest ist ohne
  `json`-Feature gebaut** – JSON wird über `serde_json` und `.body()`/`.bytes()` gemacht
  (`json_of`). Timeouts 4 s Verbindung / 10 s gesamt.
- `parse_address` versteht `192.168.1.20`, `…:5000`, `http://pc:47810/`, IPv6 mit und ohne
  Klammern (Tests `addresses_are_read_as_typed`, `ipv6_addresses_get_brackets`).

### 4.4 Oberfläche

- `src/HomeServicePanel.tsx` (neu): am PC `HomeServiceCard` (Schalter, Gerätecode, „Neuer Code“,
  gekoppelte Geräte mit Entfernen, „Im Netz zu finden als …“), auf Mobilgeräten `HomeLinkCard`
  (gefundene PCs, Code, „Adresse eingeben“, nach dem Koppeln Status, Version, Analyse bereit,
  „Verbindung prüfen“, „Trennen“). `restoreHomeService()` schaltet den Dienst beim Start wieder
  ein (localStorage `loopstudio.homeService.on`, nur Desktop).
- `src/GlobalSettingsPanel.tsx`: neuer Bereich `home` in der Gruppe „App“ – am PC
  „PC-Heimdienst“, auf Mobilgeräten „Mit PC verbinden“; nur in der App (`isTauri()`).
- `src/main.tsx`: Panel eingehängt, `restoreHomeService()` beim Start.
- `src/i18n.de.ts`: alle neuen Texte übersetzt. `src/styles/20-web.css`: Klassen `home-code`,
  `home-actions`, `home-input`, `home-state` (nutzt sonst die Klassen des Web-Zugangs).
- Der Entwurf wurde vor dem Einbau gezeigt und freigegeben. Abweichungen: 4-stelliger Code
  statt 2; das Gerät koppelt unter einem festen Namen („Android-Gerät“, „iPhone“, „iPad“), ein
  eigener Name ist noch nicht einstellbar.

### 4.5 Bekannte Grenzen von Stufe 1

- Fehlermeldungen vom PC kommen in der Sprache des PCs (`crate::tr!` läuft dort).
- Kein HTTPS: Tokens gehen im Klartext durchs Heimnetz. Für unterwegs Tailscale/WireGuard statt
  Portfreigabe (Stufe 4).
- Der Dienst braucht die offene App am PC (Dienst im Infobereich wäre Stufe 4).
- Nicht auf echten Geräten getestet (siehe 6.).

## 5. Prüfungen (alle grün vor dem Commit)

Unter Windows direkt im Arbeitsordner ausgeführt (die `node_modules` des Hauptordners passen
hier, `cargo` ist installiert):

```powershell
cd C:\Repositories\LoopStudio\.wt\heimdienst
..\..\node_modules\.bin\tsc -p tsconfig.json --noEmit
..\..\node_modules\.bin\vitest run          # 297 Tests grün
..\..\node_modules\.bin\prettier --check src
..\..\node_modules\.bin\eslint src/HomeServicePanel.tsx src/GlobalSettingsPanel.tsx src/main.tsx src/i18n.de.ts
cd src-tauri; cargo fmt; cargo check; cargo test --lib -- web_access home_link band_discovery
```

`eslint`: nur die bekannten älteren Warnungen in `src/main.tsx` (6), keine neuen.
`cargo check`: nur 7 ältere Warnungen in anderen Modulen.

## 6. Als Nächstes testen (noch nicht gemacht)

1. PC: `.\scripts\dev.ps1` im Arbeitsordner, Globale Einstellungen → PC-Heimdienst einschalten,
   Gerätecode notieren. Prüfen, dass der Web-Zugang davon unabhängig an/aus geht.
2. Tablet: APK vom Branch bauen (`.\build-android-apk.ps1 -Ref feature/heimdienst -Install`;
   im neuen Arbeitsordner vorher `.installer\android\user\debug.keystore` kopieren) und
   `ACCESS_LOCAL_NETWORK` erteilen:
   `adb shell pm grant local.loopstudio.preview android.permission.ACCESS_LOCAL_NETWORK`.
3. Tablet: Einstellungen → Mit PC verbinden. Taucht der PC auf (mDNS)? Code eingeben, koppeln,
   „Verbindung prüfen“. Am PC erscheint das Gerät in der Liste.
4. Fälle: falscher Code (Meldung, 1 s Sperre), Heimdienst am PC aus (→ „Nicht erreichbar“ bzw.
   abgewiesen), Gerät am PC entfernen (→ Tablet zeigt „Neu koppeln“), Trennen am Tablet (→
   verschwindet am PC), Adresse von Hand.
5. iPhone: IPA über `gh workflow run ios-device.yml --ref feature/heimdienst`. Lokales Netz
   unter iOS braucht `NSLocalNetworkUsageDescription` und `NSBonjourServices`: In
   `src-tauri/Info.ios.plist` ist `_loopstudio-home._tcp` jetzt neben `_loopstudio._tcp`
   eingetragen und der Hinweistext nennt auch den eigenen PC. Am iPhone noch nicht getestet.

## 7. Stufe 2 (Rechenaufträge): umgesetzt

- **PC, `src-tauri/src/home_jobs.rs` (neu):** Aufnahmen als Blobs in `<App-Cache>/home-blobs/`
  (`<sha256>.part` → `<sha256>.media` nach SHA-256-Prüfung), Warteschlange `Jobs` mit eigenem
  Arbeits-Thread. Ein Auftrag läuft nur, wenn `analysis::claim` den einen Analyse-Platz bekommt
  (sonst „Wartet, bis die Analyse am PC fertig ist“); dann `analysis::run_job` mit den
  **Einstellungen des PCs** (`global_settings::analysis_options`: Modell, Gerät, Modelldatei,
  Token). Aufträge leben nur im Speicher (Neustart des PCs → Gerät schickt neu), fertige und
  Blobs werden nach 7 Tagen aufgeräumt, höchstens 20 offene Aufträge.
- **PC, `web_access.rs`:** nur Geräte-Tokens; `PUT` ist jetzt erlaubt und wird **gestreamt**
  (kein `read_body`):
  - `GET /api/blobs/<sha256>` → `{have, complete}`
  - `PUT /api/blobs/<sha256>?offset=&total=` (Stück direkt auf die Platte; 409 mit `have`, wenn
    `offset` nicht passt; 422, wenn die fertige Datei nicht zum SHA-256 passt)
  - `POST /api/jobs` `{recording, start, end, instruments ("none" = nur trennen), title}`
  - `GET /api/jobs/<id>` → `{state: queued|running|done|failed|cancelled, position, message,
    percent, error, result, files: [{sha256, size}]}`; im `result` steht bei jeder Spur statt des
    Pfads der Index in `files`
  - `GET /api/jobs/<id>/files/<n>` (mit Byte-Bereichen), `DELETE /api/jobs/<id>`
  - `/api/device/hello` meldet zusätzlich `acceptsJobs`.
  - Befehle am PC: `home_service_accept_jobs`, `home_service_cancel_job`; `home_service_status`
    liefert `acceptJobs` und `jobs`. Schalter „Aufträge annehmen“ steht als `acceptJobs` in
    `web-access.json` (Standard an).
- **Gerät, `home_link.rs`:** `home_analyze(source, start, end, jobId, instruments, title)` hasht
  die Aufnahme, lädt sie in 4-MiB-Stücken hoch (fortsetzbar), stellt den Auftrag ein, fragt alle
  2 s nach und holt die Spuren nach `<App-Cache>/analysis/<Auftrags-ID>/` (fortsetzbar, per
  SHA-256 geprüft). Das Ergebnis ist danach wie ein lokales (`authorize_analysis`, Speichern ins
  Projekt wie gewohnt). Fortschritt kommt als `analysis-progress` mit `stage`
  (`upload|queue|run|fetch|wait`). PC nicht erreichbar → alle 30 s neu versuchen.
  Gesendete Aufträge stehen in `home-jobs.json`; `home_analysis_pending(source)` listet sie,
  `home_analysis_cancel(jobId, keep)` bricht ab (mit `keep` nur Nachverfolgen beenden, der PC
  rechnet weiter – so beim Schließen des Projekts).
- **Oberfläche:** `AnalysisPanel.tsx` auf `mobileApp` im Modus „PC“ (Knöpfe „Am PC trennen
  lassen“/„Am PC erkennen lassen“, vier Schritte, Hinweis ohne Kopplung mit Link „Mit PC
  verbinden“, Fortsetzen offener Aufträge: passt der A–B-Abschnitt, läuft er von selbst weiter,
  sonst Link „Diesen Abschnitt wählen und das Ergebnis abholen“). `main.tsx`: AnalysisPanel,
  Spurmixer, Notenprüfung und „ganzen Song trennen“ nicht mehr auf `!mobileApp` beschränkt.
  `HomeServicePanel.tsx`: Auftragsliste am PC.
- **Abweichungen vom Entwurf:** Songtext-Sync läuft nicht über den PC – der MMS-Aligner läuft
  schon auf dem Gerät (ONNX aus der APK), sein Lizenzhinweis erscheint dort wie bisher.
  Noten erkennen am PC trennt den Abschnitt neu (keine Wiederverwendung der Stems vom Gerät).
- **Testen:** wie Abschnitt 6, dann am Tablet in der Vorbereitung „Instrumente heraushören“ →
  „Am PC trennen lassen“ (ganzer Song) und „Am PC erkennen lassen“ (Abschnitt ≤ 3 min). Fälle:
  PC aus während des Hochladens (→ „Wartet auf …“, setzt fort), App schließen während der PC
  rechnet und wieder öffnen (→ holt ab), Abbrechen am Tablet und am PC, „Aufträge annehmen“ aus.
  Offen ist, ob die Spurwiedergabe im Mixer auf Android/iPhone sauber läuft (dort bisher nie
  benutzt).

### Ursprünglicher Plan für Stufe 2

- **Blobs:** `HEAD /api/blobs/<sha256>` (hat der PC die Datei?), `PUT /api/blobs/<sha256>?offset=`
  stückweise und fortsetzbar, Prüfung per SHA-256, Ablage z. B. in `<App-Daten>/home-blobs/`.
  Dafür muss der Server Inhalte **streamen** statt `read_body` (64-KiB-Grenze).
- **Aufträge:** `POST /api/jobs` mit `{kind, recording: sha256, range, options}`; `options` wie
  `AnalysisOptions` in `analysis.rs` (`transcriber`, `instruments`, `reuse_stems`, …).
  Arten: Spuren trennen, Spuren + Noten, Noten aus vorhandenen Stems (`--reuse-stems`),
  Songtext synchron (`lyrics_align.rs`). Antwort `{id, state, position}`.
- **Warteschlange am PC:** nacheinander mit dem vorhandenen Analyseprogramm; wartet, wenn am PC
  selbst eine Analyse läuft (`AnalysisState`). `GET /api/jobs/<id>` für Fortschritt (Gerät fragt
  alle 2 s, solange die App offen ist), `DELETE` zum Abbrechen.
- **Ergebnis:** Dateiliste mit SHA-256 wie `project.open` der Band-Session; das Gerät lädt mit
  der Logik aus `band_fetch.rs` (fortsetzbar, geprüft) und legt über `projects::destination` in
  `assets/` und `materials/` ab. Offene Aufträge in den App-Daten des Geräts merken und beim
  Öffnen der App abholen (iOS rechnet im Hintergrund nicht).
- **Oberfläche (erst als Entwurf zeigen!):** in der **Vorbereitung** (nicht in der Übungsansicht)
  beim Spurtrennen „Am PC rechnen lassen“ mit Fortschritt; ist der PC nicht erreichbar, „Wird
  gesendet, sobald der PC erreichbar ist“. Den MMS-Aligner (CC BY-NC, 356 MB) lädt dann der PC;
  der Lizenzhinweis muss trotzdem am Gerät erscheinen.
- `main.tsx` hat `SEPARATE_MAX_SECONDS` und blendet Spurtrennen auf `mobileApp` aus – dort
  einhaken.

## 8. Stufe 3 (Abgleich): umgesetzt und getestet

Branch `feature/home-sync` (von `main` bei `b3b4490`). Entscheidung 14.12.: „PC als private
Cloud“ – der PC ist maßgeblich und hält alle Projekte, Geräte halten Kopien und gleichen
automatisch ab. Verworfen: Band-Session mit Übernehmen, fremde Cloud. Entwurf:
https://claude.ai/artifact/RtLPr5W7qvSTF2qybtu2YT

- `src-tauri/src/home_sync.rs` (neu), PC-Teil `PcSync` im Server des Heimdienstes, Geräteteil
  `home_sync` / `home_sync_status`.
- Umfang je Projekt wie `projects::export_parts` (Takes nur mit Einstellung). Revision = SHA-256
  über Name, Aufnahme, Session ohne `speed` (Schlüssel sortiert) und Pfad→SHA-256 aller Dateien
  außer der Projektdatei. Arbeitsstand (`workspace`) und `updatedAt` zählen nicht.
- Kennung pro Projekt in der versteckten Datei `.loopstudio-sync-id` im Projektordner (beide
  Seiten). Kopierte Ordner bekommen beim nächsten Abgleich eine eigene. Ungekoppelte Geräte-
  projekte mit gleichem Namen und gleicher Aufnahme (SHA-256) wie ein PC-Projekt werden mit
  diesem verbunden.
- PC: `GET /api/sync?takes=0|1` (Projekte mit Dateien, dazu `deleted` = Kennungen gelöschter
  Projekte aus `home-sync-deleted.json`), `GET /api/sync/<id>/file?path=…` (mit Range),
  `POST /api/sync/<id>` (`baseRev`, `manifest`, `folder`, `takes`, `files`; Dateien vorher über
  `/api/blobs/…`; 409 bei anderer Revision am PC), `DELETE /api/sync/<id>?rev=…` (in den
  Papierkorb von Windows über `projects::delete_project_files`). Neue Projekte landen im
  Standard-Projektordner. `home-sync-pc.json` merkt Kennung → Projektdatei, damit Projekte nicht
  verschwinden, wenn sie aus der Liste genommen werden. Schalter „Geräte dürfen Projekte
  abgleichen“ (`allowSync` in `web-access.json`), Verlauf der letzten 30 Änderungen.
- Gerät: `home-sync.json` hält pro Kennung den Stand des letzten Abgleichs (Revision, Songdaten,
  Dateien). Nur hier geändert → senden; nur am PC → holen; beide → zusammenführen
  (`merge_song`: Loops per ID, sonst Feld für Feld; `merge_files`: pro Pfad). Wo beide dasselbe
  geändert haben, gewinnt der PC und das Gerät behält seine Fassung als neues Projekt
  „Song (Tablet)“. Hier gelöscht und am PC unverändert → am PC löschen; am PC gelöscht (steht in
  `deleted`) und hier unverändert → hier löschen. Fehlt ein früher abgeglichenes Projekt am PC
  ohne Löschvermerk (z. B. Laufwerk weg), bleibt es unangetastet. Projekte, die gerade nicht
  lesbar sind, und das im Übungsraum geöffnete werden übersprungen. Band-Cache-Projekte nie.
- Hash-Zwischenspeicher `home-sync-hashes.json` (Pfad, Größe, Änderungszeit) im App-Cache: große
  Dateien werden nur einmal gelesen.
- Oberfläche: Projektliste am Gerät mit Abgleichleiste (`HomeSyncBar.tsx`, automatisch beim
  Öffnen der Liste, höchstens einmal pro Minute), Liste „Nur am PC“ mit „Auf dieses Gerät holen“,
  Kennzeichen „PC“ an abgeglichenen Projekten. Einstellungen am Gerät (`homeSync.ts`,
  localStorage): automatisch, alle Projekte halten, Takes, nur im WLAN (über
  `navigator.connection.type`). Am PC: Schalter und Verlauf in der Heimdienst-Karte.
- Abweichung vom Entwurf: kein eigener Papierkorb mit Wiederherstellen in LoopStudio, sondern
  der Papierkorb von Windows (ein wiederhergestellter Ordner wird als neues Projekt erkannt).
- Effekt-Presets (15.12., Branch `feature/home-presets`, `src-tauri/src/home_sync/sound.rs`):
  Bei jedem Abgleich (nicht beim Holen eines einzelnen Projekts) gleicht das Gerät zuerst alle
  Presets und die Bibliothek (Amp-Modelle, Impulsantworten) ab. Presets behalten auf allen
  Geräten ihre ID, damit Projekte und Loops sie finden. Version = Hash des Presets mit
  Bibliotheksdateien nur über den Dateinamen (`project_exchange::portable`), Stand am Gerät in
  `home-sync.json` (`presets`). Regeln wie bei Projekten (`sound::step`): einseitig geändert →
  rüber, beidseitig → PC gewinnt, Gerät behält Kopie „Name (Tablet)“ ohne MIDI-Platz;
  einseitig gelöscht und anderswo unverändert → löschen. MIDI-Plätze folgen dem PC: Ist der
  Platz am PC belegt, speichert der PC das Preset ohne Platz; holt das Gerät ein Preset mit
  Platz, gibt ein anderes Geräte-Preset diesen Platz ab. Bibliotheksdateien kommen nur dazu,
  gelöscht wird dort nichts. Endpunkte: `GET /api/sync/sound`, `GET /api/sync/library/<datei>`,
  `POST /api/sync/library` (nach Upload über `/api/blobs/…`), `PUT /api/sync/presets/<id>`
  (`base`, `preset`; 409, wenn sich das Preset am PC inzwischen geändert hat),
  `DELETE /api/sync/presets/<id>?hash=…`. Keine Änderung an der Oberfläche: Die Änderungen
  erscheinen in der Abgleichleiste als „Preset „Name““.
- Setlists (30.12., Branch `feature/setlist-sync`, `src-tauri/src/setlists.rs` und
  `src-tauri/src/home_sync/setlists.rs`): Sie liegen jetzt in `setlists.json` im Datenordner der
  App (vorher nur im Speicher der Oberfläche; beim ersten Start übernommen). Songs tragen neben dem
  Pfad die Abgleichkennung ihres Projekts; ohne Projekt auf dem Gerät ist der Pfad leer („Nur am
  PC“). Abgeglichen wird nach den Projekten, Regeln wie bei Presets, Version = Hash über Name und
  Songs (Kennung, Name). Abweichung: Nie abgeglichen und verschieden → Kopie statt Überschreiben.
  Gleicher Name und gleiche Songs auf beiden Seiten vor dem ersten Abgleich → eine Setlist mit der
  Kennung des PCs. Laufende Setlist und Position bleiben je Gerät. Endpunkte:
  `GET /api/sync/setlists` (`null`, solange die Oberfläche des PCs sie noch nicht übergeben hat),
  `PUT` und `DELETE /api/sync/setlists/<id>`. Ein älterer PC antwortet 404, dann passiert nichts.
  Fehlende Songs holt `src/setlistFetch.ts` nacheinander über `home_sync` mit `only`.
- Bekannte Grenzen: Ändert ein Gerät ein Projekt, das am PC gerade offen ist, überschreibt das
  nächste Speichern am PC die Änderung (das Ereignis `home-sync-changed` wird gesendet, aber
  noch nicht ausgewertet). Trennen am Gerät vergisst den Abgleichstand; nach neuem Koppeln wird
  ohne Kopien zusammengeführt.
- Tests: `cargo test home_sync` (Zusammenführen, Revision, Pfadkodierung). Der Ablauf zwischen
  zwei Geräten ist nur am echten Gerät prüfbar.

### Testfälle

Getestet 14.12. mit Tablet SM-T870 (APK aus f013876) und PC auf `feature/home-sync`:
Tom: „funktioniert super“.

1. Am PC Heimdienst an, Tablet gekoppelt: Projektliste am Tablet öffnen → PC-Projekte stehen
   unter „Nur am PC“, Tablet-Projekte erscheinen danach am PC.
2. Ein Projekt aufs Tablet holen, dort einen Loop anlegen → nach dem nächsten Abgleich am PC.
3. Am PC einen Loop ändern, am Tablet einen anderen anlegen → beide Änderungen auf beiden Seiten.
4. Denselben Loop auf beiden Seiten ändern → PC-Fassung, Tablet behält „Song (Tablet)“.
5. Am Tablet löschen → am PC im Windows-Papierkorb; am PC löschen → am Tablet weg.
6. Presets: am PC ein Preset mit NAM-Modell und IR auf MIDI-Platz anlegen → nach dem Abgleich am
   Tablet, Modell und IR in dessen Bibliothek; am Tablet ändern → am PC; dasselbe Preset auf
   beiden Seiten ändern → PC-Fassung, Tablet behält „Name (Tablet)“; ein Loop mit Preset
   klingt am Tablet wie am PC.
7. Setlists: am PC eine Setlist mit Songs anlegen, die am Handy fehlen → nach dem Abgleich am
   Handy, fehlende Songs „Nur am PC“; ▶ holt den ersten Song und öffnet ihn. Umbenennen,
   umsortieren und löschen auf beiden Seiten; dieselbe Setlist auf beiden Seiten ändern →
   PC-Fassung, Handy behält „Name (iPhone)“.

## 9. Offene Fragen an den Nutzer

- Soll der Dienst ohne Fenster im Infobereich laufen können?
- Dürfen auch andere Desktops (Laptop) Aufträge schicken?
- Mehrere PCs: immer einer maßgeblich?
- Eigenen Gerätenamen beim Koppeln eingeben lassen?

## 10. Arbeitsweise im Projekt (Erinnerung)

- Mit dem Nutzer auf Deutsch; Oberflächenänderungen zuerst als Entwurf zeigen.
- Nichts pushen ohne ausdrückliche Bitte; Merges nach `main` macht der Nutzer
  (`git merge --ff-only feature/heimdienst`, vorher auf aktuellen `main` bringen).
- Commits mit dem Autor des letzten `main`-Commits (siehe `CLAUDE.md`).
- `CLAUDE.md` enthält einen Kurzabschnitt „PC-Heimdienst (eigene Geräte)“.
