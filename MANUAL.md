# LoopStudio – Handbuch

Version 0.9.3 · Stand Dezember 2026

LoopStudio ist ein Übungsstudio für Gitarre und Band. Du öffnest einen Song oder ein Video,
markierst eine schwierige Stelle als Loop und übst sie, bis sie sitzt: langsamer, in anderer
Tonart, mit Noten, Tabs und Songtext, ohne die Gitarre im Original oder mit deinem eigenen Sound.
In der Bandprobe folgen alle Tablets und Browser einem Master-Gerät.

Alles läuft lokal auf deinem Gerät. Nur wenn du es ausdrücklich auslöst, lädt LoopStudio etwas aus
dem Netz: Analysemodelle, bessere Instrumentenklänge, Songtexte aus LRCLIB oder Songs von deinem
Jellyfin-Server.

## Inhalt

1. [Installation und erster Start](#1-installation-und-erster-start)
2. [Die Oberfläche](#2-die-oberfläche)
3. [Projekte](#3-projekte)
4. [Player und Loops](#4-player-und-loops)
5. [Üben & Mix](#5-üben--mix)
6. [Instrumente heraushören](#6-instrumente-heraushören)
7. [Noten und Tabs](#7-noten-und-tabs)
8. [Songtext und Karaoke](#8-songtext-und-karaoke)
9. [Übungsansicht und Vollbilder](#9-übungsansicht-und-vollbilder)
10. [Audio, Aufnahme und Sound](#10-audio-aufnahme-und-sound)
11. [Werkzeuge](#11-werkzeuge)
12. [Zusammenspielen](#12-zusammenspielen)
13. [MIDI-Steuerung](#13-midi-steuerung)
14. [Tastenkürzel](#14-tastenkürzel)
15. [Probleme lösen](#15-probleme-lösen)

---

## 1. Installation und erster Start

### Windows

Es gibt zwei Setups:

- **Light**: die App selbst. Die großen Modelle für Spurtrennung und Notenerkennung lädst du bei
  Bedarf nach.
- **Offline**: enthält diese Modelle bereits, ist entsprechend größer.

Setup starten; installiert wird für den aktuellen Benutzer. Die Setups sind nicht mit einem
Herausgeberzertifikat signiert, Windows warnt deshalb beim ersten Start. Prüfsummen liegen in
`SHA256SUMS.txt` neben den Paketen.

Nach der Light-Installation: **Globale Einstellungen → Modelle und Erkennung → Standardmodelle
herunterladen / prüfen** (etwa 450 MB), danach LoopStudio neu starten.

### Linux

- **DEB** (Ubuntu 24.04): `sudo apt install ./LoopStudio-0.9.3-Linux-x64-Light.deb`. apt richtet
  die nötigen Systempakete mit ein.
- **AppImage**: `chmod +x LoopStudio*.AppImage` und starten. Ohne FUSE 2 mit
  `--appimage-extract-and-run`.

### Android

Die APK ist eine Vorschau für Tablets (ARM64). Üben, Noten, Songtext und Band-Session funktionieren; Spurtrennung, Notenerkennung, Werkzeuge und Effektketten
gibt es bisher nur am PC. Ab Android 17 braucht die App die Berechtigung für das lokale Netzwerk,
sonst findet sie keinen Master.

### Sprache

Die Oberfläche startet auf Englisch. Unten in der Seitenleiste unter **Language** auf **Deutsch**
umstellen; die Wahl gilt sofort, auch für Meldungen der Analyse.

---

## 2. Die Oberfläche

![Projektübersicht](docs/manual/img/01-projekte.jpg)

Die **Seitenleiste** links führt zu den Bereichen:

| Bereich | Wofür |
| --- | --- |
| **Projekte** | Übungsprojekte anlegen, öffnen, Setlists verwalten |
| **Editor** | Der Übungsraum: Player, Loops und die Vorbereitung in vier Abschnitten |
| ↳ Instrumente heraushören | Spuren trennen, Noten erkennen |
| ↳ Songtext | Text laden, synchronisieren, Karaoke |
| ↳ Noten | Guitar Pro / MIDI laden, synchronisieren, bearbeiten |
| ↳ Klang | Sound-Presets pro Loop |
| **Werkzeuge** | Tabs aus PDF, Bild oder Video; Noten aus Fotos |
| **Klang** | Effektketten und Bibliothek (Amp-Modelle, Impulsantworten) |
| **Globale Einstellungen** | Sprache, Audio, MIDI, Band-Session, Web-Zugang, Jam, Modelle |

Darunter stehen die **gespeicherten Loops** des offenen Projekts, **Hilfe & Tastenkürzel** und die
Sprachwahl.

Rechts im Editor liegt das Panel **Üben & Mix** (Taste **P** blendet es ein und aus). Oben rechts
schaltet **Übungsansicht** (Taste **F**) in den reinen Spielmodus.

> **Grundidee:** Der Editor ist zum *Vorbereiten*, die Übungsansicht zum *Spielen*. Alles, was mit
> Bearbeiten zu tun hat (Analyse, Songtext synchronisieren, Noten einpassen, Taktraster), bleibt in
> der Vorbereitung.

---

## 3. Projekte

Ein Projekt fasst eine Aufnahme mit allen Loops, Noten, Songtexten und getrennten Spuren zusammen.

### Neues Projekt

1. **Projekte → Neues Projekt**.
2. Projektname eingeben.
3. Quelle wählen: **Audio-/Videodatei** von deinem Rechner oder **Von Jellyfin**.
4. Übergeordneten Ordner wählen (Vorgabe `Dokumente/LoopStudio/Projekte`).
5. **Projekt anlegen**. Die Aufnahme wird in den Projektordner kopiert.

**Projekt öffnen** öffnet eine `.loopstudio`-Datei, **Zuletzt verwendet** listet bekannte
Projekte. Über **Weitere Aktionen** (⋯) lässt sich ein Projekt aus der Liste entfernen oder ganz
löschen. Einträge, deren Ordner fehlt, werden markiert.

### Jellyfin

Beim ersten Mal meldest du dich mit Serveradresse, Benutzername und Passwort an; gespeichert wird
nur ein Anmelde-Token. Danach Bibliotheken durchblättern oder suchen. Der gewählte Song oder das
Video wird im Originalformat geholt (mit Fortschritt) und ins Projekt kopiert. Formate, die der
Player nicht abspielt, sind markiert. Unterstützt wird Jellyfin ab 10.9.

### Speichern, sichern, umziehen

Änderungen werden automatisch gespeichert; der Status steht über dem Player. Schlägt das Speichern
fehl, wiederholt **Jetzt speichern** den Versuch. Beim Schließen wartet die App, bis alles
geschrieben ist.

Zum Sichern oder Umziehen kopierst du den **ganzen Projektordner** und öffnest dort
`project.loopstudio`. Alle Pfade im Projekt sind relativ, Analysen müssen nicht neu laufen.

```text
Mein Song/
  project.loopstudio   Projektdatei
  media/               die Aufnahme
  materials/           Noten und Loop-Daten
  assets/audio/        getrennte Spuren
  assets/notation/     Partituren
```

### Setlists

Unter **Projekte → Setlists → Neue Setlist** legst du die Songreihenfolge einer Probe fest:
Songs hinzufügen, mit den Pfeilen sortieren, **Setlist starten**. **Nächster Song** öffnet dann ein
Projekt nach dem anderen. In einer Band-Session laden alle Tablets die Songs der Setlist vorab.

---

## 4. Player und Loops

![Editor mit gespeichertem Loop](docs/manual/img/02-editor-loop.jpg)

Oben im Editor stehen Projektname, Länge und das **Song-Tempo** (BPM und Taktart). Ein Klick auf
das Tempo öffnet Eingabe, Tippen, Taktart und eine Schätzung aus dem Bereich A–B. Halbes oder
doppeltes Tempo kommt vor; mit ½ / ×2 und dem Metronom prüfst du nach.

Darunter: **Akkordleiste** (aus den Noten, mit **Kapo**-Auswahl, die die Griffbilder umrechnet),
die **Wellenform** und der Transport.

### Loop setzen

- Beim Hören **A** drücken (Loop-Anfang), später **B** (Loop-Ende). Oder die Knöpfe
  **Start setzen** / **Ende setzen**.
- **L** schaltet die Wiederholung ein und aus, **Leertaste** spielt und pausiert, **← / →** springen
  5 Sekunden.
- A und B lassen sich an ihren Griffen in der Wellenform ziehen. Bei bekanntem Tempo rasten sie auf
  ganze Takte ein; mit gedrückter **Alt**-Taste frei.
- Den ganzen Loop verschiebst du am Griff ⟷ über der Wellenform oder mit **‹‹ ‹ › ››**
  (ein Schlag bzw. 10 ms). Die Länge bleibt gleich.

### Loop speichern

Namen eingeben (z. B. „Refrain“) und **Speichern**. Gespeicherte Loops erscheinen farbig über der
Wellenform und links in der Seitenleiste; ein Klick wählt sie. Änderungen an einem gewählten Loop
werden automatisch übernommen, **Als neuen Loop speichern** legt eine Kopie an.

### Zoom und Taktraster

- **Auf Loop zoomen** (oder **Z**, oder Doppelklick auf einen Loop) zeigt den Loop mit einem Takt
  davor und danach. **Ganzer Song** bzw. erneut **Z** zurück.
- **Strg + Mausrad** zoomt an der Mausposition, das Mausrad verschiebt den Ausschnitt.
- **Taktraster** blendet Takt- und Schlagstriche ab A ein.

---

## 5. Üben & Mix

![Üben & Mix](docs/manual/img/03-ueben-mix.jpg)

Das Panel rechts hat zwei Reiter.

### Üben

| Einstellung | Wirkung |
| --- | --- |
| **Tempo** | 25–200 %, die Tonhöhe bleibt gleich |
| **Tonhöhe** | ±12 Halbtöne, z. B. −1 für Songs in Es-Stimmung |
| **Feinstimmung** | in Cent, für Aufnahmen, die nicht auf A = 440 Hz gestimmt sind |
| **Speed-Trainer** | Starttempo, Zieltempo, Schrittweite, „alle … Durchläufe“. Das Tempo steigt bei jedem Rücksprung von B nach A |
| **Einzähler** | ein oder zwei Takte Klicks im Loop-Tempo vor dem Start |

Tempo, Tonhöhe, Speed-Trainer und Einzähler **gehören zum gewählten Loop**: Wählst du den Loop
später wieder, ist alles wie zuvor. Die Loop-Liste zeigt die Einstellungen kurz an
(z. B. „75 % · −2 HT“).

Für Tonhöhe und lückenlose Loops muss die **Audio-Engine** an sein (siehe
[Abschnitt 10](#10-audio-aufnahme-und-sound)). Der Einzähler braucht ein bekanntes Loop-Tempo.

### Mischung

Nach dem Spurtrennen erscheint hier der **Spurmixer**: Lautstärke, Stumm (M) und Solo (S) für
Gesang, Gitarre, Bass, Schlagzeug, Piano und Rest. So hörst du z. B. den Song ohne Gitarre und
spielst selbst dazu. **Mix zurücksetzen** stellt alles auf Anfang, **Original** schaltet auf die
unbearbeitete Aufnahme.

---

## 6. Instrumente heraushören

![Instrumente heraushören](docs/manual/img/04-instrumente.jpg)

Unter **Editor → Instrumente heraushören** arbeitest du in zwei getrennten Schritten:

**1 · Spuren trennen** zerlegt die Aufnahme in sechs Spuren (Demucs). Das ändert keine Noten.
Am besten den **ganzen Song wählen**: Danach haben alle Loops ihre Spuren, ohne neu zu rechnen. Die
Grenze liegt bei 10 Minuten; bei längeren Aufnahmen wählst du einen A–B-Abschnitt.

**2 · Noten erkennen (optional)** nutzt die getrennten Spuren und erzeugt einen **Vorschlag**. Den
prüfst und bearbeitest du unter „Erkannte Noten“, dann übernimmst du ihn ganz, nur für eine Spur,
mit A/B verknüpft – oder verwirfst ihn. Die vorherigen Noten lassen sich wiederherstellen.

Die Instrumentauswahl (alle, nur Gitarre, nur Piano) begrenzt die Erkennung. Modell und Gerät
stellst du in den **Globalen Einstellungen → Modelle und Erkennung** ein:

![Modelle und Erkennung](docs/manual/img/16-modelle.jpg)


- **Basic Pitch**: schnell, läuft auf der CPU.
- **MuScriptor Small / Medium / Large**: genauer, braucht OpenVINO; Download nach Freischaltung bei
  Hugging Face. Die Gewichte stehen unter CC BY-NC 4.0 (nicht kommerziell).
- **Berechnung**: CPU oder Intel-GPU (OpenVINO); Automatik bevorzugt die GPU.

Erkannte Noten sind Schätzungen. Leise Instrumente und Piano sind oft unvollständig, Schlagzeug
bekommt keine Noten.

---

## 7. Noten und Tabs

![Noten-Abschnitt](docs/manual/img/05-noten.jpg)

### Noten laden

**MIDI / Guitar Pro laden** liest MIDI, GP und GP5. Die Originaldatei bleibt im Projekt erhalten,
gearbeitet wird mit einer GP7-Fassung. Alternativ kommen Noten aus der Erkennung, aus den
Werkzeugen oder als **leeres Notenblatt** (eine Gitarrenspur passend zu Länge, Takt und Tempo des
Loops).

Pro Loop gibt es genau eine Notenfassung. **Noten entfernen** löscht sie nach Rückfrage; sie lässt
sich wiederherstellen.

### Ansichten

- **Noten & Tabulatur**: eine horizontal scrollende Zeile mit Cursor; umschaltbar zwischen Noten,
  Tab und beidem. Spur über **Notenspur** wählen.
- **Griffbrett**: zeigt, wo die aktuelle Note gegriffen wird (aus der GP-Datei oder berechnet).
- **Piano Waterfall**: die Tonhöhen der gewählten Spur fallen auf eine Klaviatur, fünf Sekunden
  Vorschau.

![Piano Waterfall](docs/manual/img/07-waterfall.jpg)

**Noten abspielen** spielt die Partitur unabhängig von der Aufnahme mit Instrumentenklängen. Unter
**Klang** wählst du pro Spur Flügel, E-Gitarre clean, Overdrive, Distortion, Western-,
Konzertgitarre oder E-Bass. **Bessere Klänge laden (51 MB)** holt einmalig eine größere
Klangbibliothek.

### Mit dem ganzen Song synchronisieren

Guitar-Pro-Dateien laufen selten genau mit der Aufnahme. Der Bereich **Mit dem ganzen Song
synchronisieren** zeigt Notenlänge, Songlänge und die Abweichung an und bietet:

1. **Erster Takt beginnt bei** – Zeit eintragen oder während der Wiedergabe **Hier setzen** drücken,
   genau wenn Takt 1 beginnt.
2. **Tempo** – direkt eingeben, **Songtempo übernehmen** oder **An Songlänge anpassen** (Noten
   enden mit der Aufnahme; Intro und Ausklang machen das ungenau).
3. **Anker** – für Songs mit Tempo-Schwankungen: Aufnahme an den Beginn eines Takts stellen, Takt
   wählen, **Anker an der Aufnahmeposition setzen**. Zwischen den Ankern wird das Tempo berechnet.
4. **Aufnahme folgen** – die Noten laufen mit der Aufnahme. Die Notendatei bleibt unverändert.

**Abschnitt verknüpfen (A/B)** verbindet stattdessen nur eine Notenpassage mit dem Loop. Dann
startet der große Play-Button Aufnahme und Noten gemeinsam.

### Notenspuren und getrennte Spuren

Hat die GP-Datei mehrere Spuren (etwa zwei Gitarren), ordnest du unter **Notenspuren und getrennte
Spuren** jeder Notenspur eine getrennte Audiospur zu. **Automatisch** sucht anhand des
Instruments. So hört man beim Wechsel der Notenspur das passende Instrument.

### Noten bearbeiten

![Noteneditor](docs/manual/img/06-noteneditor.jpg)

**Noten bearbeiten** öffnet den eingebauten Editor: Note anklicken, Bund/Saite oder Tonhöhe und
Notenwert ändern, anhören, rückgängig machen (Strg+Z). **Übernehmen & schließen** speichert in den
Loop, **Schließen** verlässt den Editor ohne Übernahme.

**In Guitar Pro bearbeiten** exportiert die Partitur und öffnet sie in Guitar Pro (falls
installiert). Dort mit **Strg+S in derselben Datei** speichern und in LoopStudio **Änderungen aus
Guitar Pro übernehmen**. Frühere Fassungen werden gesichert.

---

## 8. Songtext und Karaoke

![Songtext-Abschnitt](docs/manual/img/09-songtext.jpg)

### Text holen

- Text einfügen, eine gesungene Zeile pro Zeile. Reiner Text oder LRC mit Zeitmarken.
- **Text-, LRC- oder UltraStar-Datei laden**. UltraStar-Duette und Melodiebalken werden übernommen.
- **In LRCLIB suchen** findet Songtexte mit fertigen Zeitmarken in der freien LRCLIB-Datenbank.

### Synchronisieren

**Von Hand:** **Zeile** oder **Wort** wählen, **Sync starten**, Aufnahme abspielen und bei jedem
Einsatz **Marker setzen** drücken (oder Taste **M**). **Zeile zu Ende** markiert das Ende einer
Zeile vor einer längeren Pause. **Einen Schritt zurück** korrigiert.

**Automatisch:** **Automatisch synchronisieren** hört den getrennten Gesang ab und setzt die Marker
selbst. Beim ersten Mal lädt LoopStudio dafür ein Modell (356 MB, CC BY-NC). Unsichere Zeilen
werden zum Nachprüfen angezeigt. Vorher die Spuren des ganzen Songs trennen.

### Anzeigen

- **Lyrics über dem Video anzeigen**: als **Eine Zeile** oder **Laufschrift**, Größe wählbar.
- **Karaoke-Vollbild**: der Text bildschirmfüllend für den Gesang, Wort für Wort eingefärbt, mit
  Countdown vor jedem Einsatz. Größer/kleiner und heller/dunkler Hintergrund unten rechts.
- **Songtext-Vollbild**: der ganze Text mit Akkorden, läuft mit der Wiedergabe mit.

![Karaoke-Vollbild](docs/manual/img/10-karaoke.jpg)

---

## 9. Übungsansicht und Vollbilder

![Übungsansicht](docs/manual/img/11-uebungsansicht.jpg)

**Übungsansicht** (Taste **F**) blendet alles Bearbeiten aus und zeigt nur, was du beim Spielen
brauchst: Video, Songtext, Akkorde, Noten mit Spurwahl, eine flache Wellenform mit Transport und das
Panel Üben & Mix. **Vorbereiten** oder **Esc** führt zurück.

Oben rechts:

- **Karaoke-Vollbild** – für den Gesang.
- **Songtext-Vollbild** – ganzer Text mit Akkorden.
- **Noten im Vollbild** – die eigene Spur bildschirmfüllend, Seite für Seite, für die
  Instrumentalisten.
  Oben wechselst du das Instrument. Ein Tipp auf die Noten blendet die Wiedergabe (±5 s, Play,
  Loop) und rechts das Panel Üben & Mix (**P** klappt es ein und aus) für zwei Sekunden ein.

---

## 10. Audio, Aufnahme und Sound

### Wiedergabe

![Wiedergabe-Einstellungen](docs/manual/img/14-wiedergabe.jpg)

**Globale Einstellungen → Wiedergabe → Wiedergabe über:**

| Weg | Eigenschaften |
| --- | --- |
| **Browser** | einfacher Weg über den Player. Mit **Audio-Engine (Beta)** lückenlose Loops und Tonhöhe |
| **Nativ** | eigene Audio-Engine über das System-Audio; Voraussetzung für Takes und Effekte |
| **ASIO** | wie Nativ, über den ASIO-Treiber des Audio-Interfaces. Niedrigste Latenz – zum Mitspielen mit Effekten empfohlen |

Bei Nativ und ASIO wählst du **Treiber**, **Gerät**, **Samplerate** und **Puffer**. Kleiner Puffer
heißt weniger Verzögerung, aber mehr Risiko für Aussetzer. Geht das Gerät verloren, wechselt die
Wiedergabe zurück auf den Player und meldet das.

### Takes aufnehmen

Unter **Globale Einstellungen → Aufnahme** den **Eingang** wählen (z. B. Gitarre oder Gesang am
Audio-Interface).

Im Editor nimmt **●** (oder Taste **R**) auf – nach einem Vorzähler. Läuft der Loop mehrmals, wird
**jeder Durchgang ein eigener Take**. Die Take-Leiste zeigt die Takes des Loops:

- **Gut** markiert einen Take; gute Takes bleiben immer, von den übrigen die letzten zehn pro Loop.
- **Take allein** spielt nur den Take, ohne Song.
- **Löschen** entfernt ihn.
- Bei anderem Tempo oder anderer Tonhöhe wird der Take mitgestreckt.

Klingt ein Take gegenüber dem Song zu spät, trägst du unter Aufnahme einen **Take-Versatz (ms)**
ein.

### Effektketten (Bereich Klang)

Der Bereich **Klang** in der Seitenleiste zeigt Effektketten als **Signalweg** von links nach rechts:

- **Dynamik**: Noise Gate, Kompressor
- **Amp**: Amp-Modelle im NAM-Format (`.nam`, A1 und A2), Full oder Lite
- **Cabinet**: Impulsantworten (`.wav`)
- **EQ** und **Hall**
- **Modulation**: Chorus (Geschwindigkeit, Tiefe, Mischung), etwas dunkler und leicht gesättigt
  wie ein Eimerketten-Pedal
- **Delay**: Zeit 20–2000 ms, Wiederholungen, Mischung, Klang (wie dunkel die Wiederholungen
  werden), Modulation (leichtes Leiern wie beim Bandecho) und Ping-Pong. Mit **Tippen** gibst du
  die Zeit im Takt vor (mindestens zweimal tippen). Per MIDI geht das mit der Aktion
  **Tap-Tempo (Delay)**: Sie setzt alle Delays der Gitarrenkette für den aktuellen Song, ohne das
  Preset zu ändern.

Mit **+** fügst du Blöcke hinzu, ziehst sie in die gewünschte Reihenfolge und schaltest sie an oder
aus. Ausgeschaltete Blöcke kosten keine Rechenzeit. **Speichern** bzw. **Speichern unter …** legt
die Kette als **Preset** ab. Unter **Bibliothek** importierst du Amp-Modelle und Impulsantworten;
Presets verweisen darauf.

### Sound pro Loop

![Klang pro Loop](docs/manual/img/08-klang-pro-loop.jpg)

**Editor → Klang** ordnet jedem Loop ein Preset für **Gitarre** und eines für **Gesang** zu, dazu
gibt es einen Projekt-Standard. So klingt die Strophe clean und der Refrain verzerrt. Takes klingen
immer mit dem Sound ihres Loops.

### Live mithören

Im Panel Üben & Mix schaltest du **Mithören** pro Eingang ein: Du hörst Gitarre bzw. Gesang live
durch ihre Kette. Schalte dabei das Direct Monitoring am Interface aus, sonst hörst du dich doppelt.

---

## 11. Werkzeuge

Die Werkzeuge arbeiten unabhängig vom Übungsraum. Ergebnisse prüfst du im eigenen Notenplayer und
übernimmst sie mit **Bearbeitete Fassung im Übungsraum öffnen**, oder speicherst sie als GP5.

| Werkzeug | Eingabe | Ergebnis |
| --- | --- | --- |
| **Tabs aus PDF / Bild** | PDF, PNG, JPEG, WebP mit Tabulatur (bis 40 MB) | Guitar Pro 5 |
| **Tab-Zeile (OMR)** *Beta* | eine sauber ausgeschnittene Tab-Zeile | erkannte Noten, Prüfbericht |
| **Tabs aus Video** | eigenes Video mit eingeblendeten Tabs | Ausschnitte → Noten |
| **Noten aus Foto** | Fotos, Scans oder PDFs gedruckter Noten (bis acht Seiten) | spielbare Partitur, MusicXML |

![Tabs aus Video](docs/manual/img/12-tabs-video.jpg)

**Tabs aus Video:** Video wählen, Zeitstelle anfahren (±0,1 s), **Standbild übernehmen**, die
Tab-Zeile mit der Maus markieren und erkennen lassen. Jeder erkannte Ausschnitt wird an die
vorhandene Partitur angehängt, so baust du den Song Stück für Stück auf.

![Noten aus Foto](docs/manual/img/13-noten-foto.jpg)

**Noten aus Foto:** Instrument wählen. Bei **Klavier** bleibt der Notensatz erhalten; bei
**Gitarre** werden die Töne eine Oktave tiefer gesetzt (Gitarre klingt tiefer als notiert) und
bekommen eine Tabulatur. Erkannt werden Violin- und Bassschlüssel, Vorzeichen, Rhythmen, Akkorde und
Klaviersatz. Handschrift und Tabulaturen nicht. Fotos am besten gerade, gut ausgeleuchtet, ohne
Schatten.

Die Werkzeuge brauchen ihre optionalen Laufzeiten; fehlt eine, nennt die App das passende
Setup-Skript.

---

## 12. Zusammenspielen

### Band-Session

![Band-Session](docs/manual/img/15-band-session.jpg)

Alle Geräte einer Band im selben WLAN: ein **Master** steuert, die anderen folgen.

1. Am Master oben auf **Master** tippen (im Editor, in der Übungsansicht und bei den Projekten).
   Das startet die Band-Session und gleich den Web-Zugang für Browser. Der Knopf wird grün und
   zeigt, wie viele Geräte folgen; ein Tipp darauf zeigt den QR-Code und **Master beenden**.
   Den Gerätenamen legst du unter **Globale Einstellungen → Band-Session** fest, dort lässt sich
   der Master ebenfalls starten.
2. An den anderen Geräten: Der Master erscheint unter **Master im WLAN**, antippen und
   **Beitreten**. Notfalls die Adresse von Hand eintragen.
3. Am Master ein Projekt öffnen: Alle Geräte holen es sich (falls nicht vorhanden) und öffnen es.

Ab dann **steuert nur der Master**: Song, Wiedergabe, Tempo und A/B-Loop. Die Geräte laufen
synchron mit (Abweichung im WLAN wenige Millisekunden). Jeder Musiker wählt selbst:

- **Meine Notenspur** – welche Spur auf seinem Gerät angezeigt wird (optional über
  „Spurname enthält“, z. B. „Lead“).
- **Ton auch auf diesem Gerät** – sonst spielt nur der Master Ton, und die getrennten Spuren werden
  gar nicht übertragen. Mit eigenem Ton kann jeder seine Spuren selbst mischen.

Das Sänger-Tablet zeigt das Karaoke-Vollbild, die Instrumentalisten **Noten im Vollbild**. Der
Master sieht alle verbundenen Geräte und kann einzelne **Neu laden** lassen oder
**Entfernen**. Bricht die Verbindung ab, verbinden sich die Geräte selbst wieder.

Mit einer **Setlist** öffnet „Nächster Song“ am Master den nächsten Song auf allen Geräten.

### Web-Zugang

Wer LoopStudio nicht installiert hat, macht im Browser mit.

1. Am Master: **Master** oben tippen, oder ohne Band-Session **Globale Einstellungen →
   Web-Zugang → Server an**. Ist der Web-Zugang dort eingeschaltet, bleibt er auch nach
   **Master beenden** an.
2. Der Master zeigt Adresse, **Code** und einen QR-Code. QR-Code scannen oder Adresse öffnen, Code
   eingeben.
3. Im Browser stehen die Projekte des Masters zum Üben bereit. Eigene Loops und Übungsstand
   speichert der Browser auf dem jeweiligen Gerät. Läuft am Master eine Band-Session, folgt der
   Browser ihr mit Noten und Songtext.

Im Browser gibt es nur die Übungsansicht – keine Analyse, keine Aufnahme, kein MIDI. **Neuer Code**
sperrt alle bisherigen Browser aus, einzelne lassen sich **Entfernen**.

### Jam übers Netz

Für Proben mit Leuten an anderen Orten und für Fernunterricht: **Globale Einstellungen → Jam übers
Netz**. Das Plugin `loopstudio-jam` läuft nur während einer Session und spricht das
JackTrip-Protokoll – die Gegenseite kann LoopStudio oder ein normales JackTrip sein.

- **Was gesendet wird:** *Bandprobe – jeder hat den Song selbst* (nur dein Spiel) oder
  *Unterricht – der Lehrer braucht das Projekt nicht* (Song und dein Spiel).
- Eine Seite wählt **Auf Gegenseite warten**, die andere **Mit Gegenseite verbinden** (Adresse und
  Port).
- Beide Seiten brauchen dieselbe Samplerate, Bits pro Sample und Frames pro Paket. Kleiner Puffer =
  weniger Verzögerung, größer = weniger Aussetzer.
- Für eine Gegenseite ohne LoopStudio zeigt die App den passenden JackTrip-Befehl zum Kopieren.

Während der Session zeigt eine Statusanzeige Verbindung und Aussetzer; im Mixer gibt es eine eigene
Zeile für die Gegenseite.

---

## 13. MIDI-Steuerung

**Globale Einstellungen → MIDI-Steuerung**, Haken bei **LoopStudio mit einem MIDI-Gerät steuern**.
Angeschlossene Geräte werden automatisch erkannt. Für jede Aktion **Zuweisen** drücken und dann den
Taster am Gerät betätigen (Note, CC oder Program Change).

Zuweisbar: Abspielen/Pause, Loop-Anfang (A), Loop-Ende (B), Loop an/aus, zurück zum Loop-Anfang,
5 Sekunden zurück/vor, vorheriger/nächster gespeicherter Loop, langsamer/schneller (±5 %),
Übungsansicht an/aus, Songtext-Marker setzen, vorheriger/nächster Song der Setlist.

Ideal mit einem Fußschalter: Hände an der Gitarre, Loops per Fuß.

---

## 14. Tastenkürzel

| Taste | Aktion |
| --- | --- |
| Leertaste | Abspielen / Pause |
| A / B | Loop-Anfang / Loop-Ende setzen |
| L | Loop an / aus |
| ← / → | 5 Sekunden zurück / vor |
| R | Take aufnehmen |
| F / Esc | Übungsansicht an / aus |
| P | Panel Üben & Mix ein / aus |
| M | Songtext-Marker setzen |
| Z | Auf Loop zoomen / ganzer Song |
| Strg + Mausrad | Hinein- / herauszoomen |
| Alt beim Ziehen | A/B frei, ohne Einrasten |
| Pfeiltasten am A/B-Griff | 0,1 s verschieben, mit Umschalt 1 s |

![Hilfe & Tastenkürzel](docs/manual/img/17-hilfe.jpg)

---

## 15. Probleme lösen

**„Native Analyse noch nicht bereit“** – Die Analyse-Laufzeit fehlt. Bei der Light-Installation
unter **Modelle und Erkennung** die Standardmodelle einrichten und neu starten.

**Spürbare Verzögerung beim Mitspielen** – Unter Wiedergabe **ASIO** wählen und den Puffer
verkleinern. Über den Browser-Weg ist die Latenz deutlich höher.

**Ich höre mich doppelt** – Direct Monitoring am Audio-Interface ausschalten, wenn du in LoopStudio
mithörst.

**Takes liegen zu spät** – Unter Aufnahme einen Take-Versatz in Millisekunden eintragen.

**Noten laufen der Aufnahme davon** – Unter Noten → Mit dem ganzen Song synchronisieren Startpunkt
setzen, Tempo anpassen und bei Tempo-Schwankungen Anker setzen.

**Tablet findet den Master nicht** – Beide Geräte im selben WLAN? Unter Android 17 der App die
Berechtigung für das lokale Netzwerk geben. Notfalls die Adresse des Masters von Hand eintragen.

**Safari zeigt die Notenzeile nicht** – Einmal ins Vollbild und zurück wechseln.

**Format wird nicht abgespielt** – Welche Formate gehen, hängt von WebView2 (Windows) bzw. WebKitGTK
(Linux) ab. AVI zum Beispiel nicht; die Datei vorher z. B. nach MP4 umwandeln.
