# LoopStudio – Handbuch

Version 0.9.10 · Stand 28. Dezember 2026

LoopStudio ist ein Übungsstudio für Gitarre und Band. Du öffnest einen Song oder ein Video,
markierst eine schwierige Stelle als Loop und übst sie, bis sie sitzt: langsamer, in anderer
Tonart, mit Noten, Tabs und Songtext, ohne die Gitarre im Original oder mit deinem eigenen Sound.
In der Bandprobe folgen alle Tablets und Browser einem Master-Gerät.

Alles läuft lokal auf deinen Geräten. Nur wenn du es ausdrücklich auslöst, lädt LoopStudio etwas
aus dem Netz: Analysemodelle, bessere Instrumentenklänge, Songtexte aus LRCLIB oder Songs von
deinem Jellyfin-Server.

## Inhalt

1. [Installation und erster Start](#1-installation-und-erster-start)
2. [Die Oberfläche: Üben und Vorbereiten](#2-die-oberfläche-üben-und-vorbereiten)
3. [Projekte](#3-projekte)
4. [Loops](#4-loops)
5. [Üben & Mix](#5-üben--mix)
6. [Songtext und Karaoke](#6-songtext-und-karaoke)
7. [Noten und Tabs](#7-noten-und-tabs)
8. [Übungsansicht und Vollbilder](#8-übungsansicht-und-vollbilder)
9. [Audio, Aufnahme und Klang](#9-audio-aufnahme-und-klang)
10. [Werkzeuge](#10-werkzeuge)
11. [Verbinden](#11-verbinden)
12. [MIDI-Steuerung](#12-midi-steuerung)
13. [Tastenkürzel](#13-tastenkürzel)
14. [Probleme lösen](#14-probleme-lösen)

---

## 1. Installation und erster Start

### Windows

Es gibt zwei Setups:

- **Offline**: enthält die Modelle für Spurtrennung und Tab-Erkennung bereits. Das ist das Setup,
  das auf der Release-Seite liegt; Spuren trennen geht damit sofort, ohne Download.
- **Light**: nur die App. Die großen Modelle lädst du bei Bedarf nach.

Setup starten; installiert wird für den aktuellen Benutzer. Die Setups sind nicht mit einem
Herausgeberzertifikat signiert, Windows warnt deshalb beim ersten Start. Prüfsummen liegen in
`SHA256SUMS.txt` neben den Paketen.

Nach der Light-Installation: **Globale Einstellungen → Modelle und Erkennung → Standardmodelle
herunterladen / prüfen** (etwa 450 MB), danach LoopStudio neu starten.

### Linux

- **DEB** (Ubuntu 24.04): `sudo apt install ./LoopStudio-0.9.10-Linux-x64-Light.deb`. apt richtet
  die nötigen Systempakete mit ein.
- **AppImage**: `chmod +x LoopStudio*.AppImage` und starten. Ohne FUSE 2 mit
  `--appimage-extract-and-run`.

### Android

Die APK ist eine Vorschau für Tablets und Handys (ARM64). Üben, Loops, Noten, Songtext, Karaoke,
Band-Session, Stimmgerät und Effektketten (mit eigener Audio-Engine, auf Wunsch **USB direkt** über
ein Audio-Interface) funktionieren. Spuren trennen und Noten erkennen schafft das Gerät selbst
nicht: Das übernimmt dein PC, sobald du das Gerät unter **Verbinden → Mit PC verbinden** gekoppelt
hast ([Abschnitt 11](#pc-heimdienst-und-mit-pc-verbinden)). Von den Werkzeugen gibt es auf dem
Gerät **Noten aus Foto**.

Ab Android 17 braucht die App die Berechtigung für das lokale Netzwerk, sonst findet sie weder
Master noch PC.

### iPhone und iPad

Die App gibt es als unsignierte IPA. Installiert wird sie unter Windows mit Sideloadly und einer
kostenlosen Apple-ID; Einzelheiten stehen in `IOS.md`. Der Funktionsumfang entspricht Android.
Exporte landen in der Dateien-App unter **Auf meinem iPhone › LoopStudio**.

### Sprache

Die Oberfläche startet auf Englisch. Unter **Globale Einstellungen → Allgemein** (oder unten in der
breiten Seitenleiste unter **Language**) auf **Deutsch** umstellen; die Wahl gilt sofort, auch für
Meldungen der Analyse.

---

## 2. Die Oberfläche: Üben und Vorbereiten

LoopStudio kennt zwei Arbeitsweisen, und man sieht sofort, in welcher man ist:

| Modus | Aussehen | Wofür |
| --- | --- | --- |
| **Üben** (Bühne) | dunkle Bühne mit warmem Licht | spielen: Video, Noten, Songtext, Wiedergabe, Üben & Mix |
| **Vorbereiten** (Werkbank) | hellere Werkbank mit Werkzeugleiste | Loops anlegen, Songtext synchronisieren, Noten laden und abgleichen, Klang zuordnen |

Der Umschalter **Üben | Vorbereiten** steht immer ganz rechts oben an derselben Stelle. Taste **F**
wechselt zum Üben, **Esc** zurück zum Vorbereiten.

> **Grundidee:** Vorbereiten ist zum *Einrichten*, Üben zum *Spielen*. Alles, was mit Bearbeiten
> zu tun hat (Analyse, Songtext synchronisieren, Noten einpassen, Taktraster, Tempo), bleibt in der
> Vorbereitung.

![Vorbereiten am PC: schmale Leiste links, Werkzeugleiste mit den vier Seiten](docs/manual/img/02-vorbereiten.jpg)

### Am PC

Ohne offenen Song zeigt die **Seitenleiste** links die Bereiche mit Namen:

| Bereich | Wofür |
| --- | --- |
| **Projekte** | Projekte anlegen, öffnen, exportieren und importieren; Setlists |
| **Editor** | der Song: Üben und Vorbereiten |
| **Werkzeuge** | Tabs aus PDF, Bild oder Video; Noten aus Fotos |
| **Klang** | Effektketten, Bibliothek (Amp-Modelle, Impulsantworten), Stimmgerät |
| **Verbinden** | Band-Session, Jam übers Netz, PC-Heimdienst, Im Browser üben |
| **Globale Einstellungen** | Sprache, Wiedergabe, Aufnahme, MIDI, Modelle |

Darunter stehen die **gespeicherten Loops** des offenen Songs, **Hilfe & Tastenkürzel** und die
Sprachwahl. Läuft eine Verbindung (Band-Session oder Jam), zeigt **Verbinden** einen Punkt mit der
Anzahl.

Ist ein Song offen, schrumpft die Seitenleiste zu einer **schmalen Symbolleiste** (Projekte, Song,
Werkzeuge, Klang, Verbinden, unten Hilfe und Einstellungen), beim Üben wie beim Vorbereiten. So
bleibt mehr Platz für Noten und Video.

Oben rechts im Song liegen außerdem **Master** (startet die Band-Session mit einem Tipp, siehe
[Abschnitt 11](#11-verbinden)) und die **Stimmgabel** für das Stimmgerät.

Beim Vorbereiten führt die **Werkzeugleiste** links zu den vier Seiten:

| Seite | Inhalt |
| --- | --- |
| **Loops** | der große Player, A/B-Loops, Zoom, Taktraster, Tempo |
| **Songtext** | Text holen, synchronisieren, Anzeige und Karaoke |
| **Noten** | Noten laden, mit der Aufnahme abgleichen, Instrumente heraushören, Soloabschnitte |
| **Klang** | welches Preset und welche Szene jeder Loop für Gitarre und Gesang benutzt |

Auf den Seiten Songtext und Noten wird der Player zu einer schmalen Leiste, auf der Seite Klang
verschwindet er ganz. Rechts liegt das Panel **Üben & Mix** (Taste **P** blendet es ein und aus).

### Am Handy

- Unten führt eine Leiste zu **Projekte**, **Üben**, **Klang**, **Werkzeuge**, **Verbinden** und
  **Einstellungen**.
- In der Übungsansicht führt das **Haus-Symbol** oben links zur Projektliste. Daneben öffnet der
  **Vollbild-Knopf** die Vollbilder (Noten, Karaoke, Songtext).
- Das **⋯-Menü** enthält Stimmgerät, **Klang** (die Effektkette des Loops) und **Einstellungen**,
  darunter die Gruppe **Verbinden** (Band-Session, Jam, Mit PC verbinden, Im Browser üben) und
  ganz unten **Vorbereiten**.
- Beim Vorbereiten stehen die vier Seiten als Reiter oben, die Wiedergabe unten; **Üben** in der
  Kopfzeile führt zurück.
- Ein Blatt von unten (zum Schließen nach unten wischen) enthält Üben & Mix.

![Das ⋯-Menü am Handy mit der Gruppe Verbinden](docs/manual/img/19-handy-menue.jpg)

Während der Song läuft und bis zehn Minuten nach dem Anhalten bleibt der Bildschirm an, damit du
eine Stelle ausprobieren kannst, ohne dass das Gerät sperrt.

---

## 3. Projekte

Ein Projekt fasst eine Aufnahme mit allen Loops, Noten, Songtext und getrennten Spuren zusammen.
Jede Aufnahme wird zum Projekt: Öffnest oder ziehst du eine Datei hinein, startet gleich der
Assistent für ein neues Projekt.

Am PC und Mac zeigen gestrichelte Flächen, wo du Dateien hineinziehen kannst, zum Beispiel in der
Projektliste, im Assistenten, beim Songtext und bei den MIDI-Spuren. Sobald du eine passende Datei
über das Fenster ziehst, leuchtet die Fläche auf.

![Projektübersicht](docs/manual/img/01-projekte.jpg)

### Neues Projekt (Assistent)

**Projekte → + → Neues Projekt** führt in fünf Schritten durch alles, was ein Song zum Üben braucht.
Die Schritte 3 bis 5 sind optional und lassen sich überspringen.

1. **Name** – meist der Songtitel; er steht in der Projektliste und in Setlists. Am PC wählst du
   dazu den übergeordneten Ordner (Vorgabe `Dokumente/LoopStudio/Projekte`); auf Handy und Tablet
   liegen Projekte im Speicher der App.
2. **Aufnahme** – Audio oder Video von deinem Gerät oder **Von Jellyfin**. Die Datei wird ins
   Projekt kopiert, das Original bleibt unverändert. Mit diesem Schritt wird das Projekt angelegt.
   Falsche Datei? Mit **Zurück** oder einem Tipp auf **Aufnahme** kommst du auch später wieder
   hierher und wählst eine andere; Songtext und Noten bleiben, getrennte Spuren fallen weg.
3. **Songtext** – einfügen, Datei laden (Text, LRC, UltraStar) oder in LRCLIB suchen. Fehlen die
   Zeitmarken, setzt **Danach automatisch synchronisieren** sie selbst.
4. **Noten** – eine Guitar-Pro- oder MIDI-Datei wählen. Keine Notendatei? Einfach überspringen.
5. **Instrumente heraushören** – trennt den ganzen Song in Spuren für den Mixer (Songs bis
   10 Minuten). Hast du Noten geladen, werden sie danach automatisch mit den getrennten Spuren
   synchronisiert; das ist am genauesten. Auf Handy und Tablet schickt **An PC senden** die
   Aufnahme an deinen PC; du kannst die App solange schließen.

**Fertig** sagt, wohin es geht: in die Übungsansicht oder, wenn eine Songtext-Synchronisation
läuft, auf die Seite Songtext. Was noch rechnet, läuft im Hintergrund weiter; üben kannst du schon.

### Projekte öffnen und verwalten

**Alle Projekte** zeigt jedes Projekt aus dem Projektordner, am PC und Mac zusätzlich die, die du
aus anderen Ordnern geöffnet hast (**+ → Projekt öffnen**). Sortiert wird nach „Zuletzt geübt“ oder
nach Name, die Lupe sucht. Ganz oben steht der zuletzt geübte Song zum Weiterüben.

Über **⋯** lässt sich ein Projekt exportieren oder ganz löschen; Projekte aus anderen Ordnern lassen
sich auch nur aus der Liste entfernen. Am PC und Mac sind Einträge, deren Ordner fehlt, markiert.

Falsche Datei erwischt? **⋯ → Aufnahme ersetzen** tauscht sie gegen eine andere. Name, Songtext,
Noten, Tempo und Sound bleiben; Loops, Takes, getrennte Spuren und die Feinstimmung fallen weg.
Passen Noten oder Songtext danach nicht mehr genau, synchronisiere sie neu. **⋯ → Vorige Aufnahme
zurückholen** macht den letzten Tausch rückgängig, mit allem, was dabei weggefallen ist.

Fertig vorbereitet? **⋯ → Verriegeln** schützt ein Projekt vor versehentlichen Änderungen: Es trägt
dann ein kleines Schloss und lässt sich nur noch üben. Tempo und Tonhöhe je Loop merkt sich
LoopStudio weiter, Takes und Export gehen auch. Loops, Noten, Songtext und Klang bleiben, wie sie
sind: Verschiebst du beim Üben den Rand eines Loops oder probierst einen anderen Klang, wird das nicht
gespeichert. Auch die zuletzt gewählte Notenspur bleibt die vom Verriegeln. Aufnahme, Bild und
Löschen sind gesperrt. **Entriegeln** steht an derselben Stelle, im offenen Song am PC am Schloss neben
**Üben | Vorbereiten**, am Handy im ⋯-Menü. Ein Passwort gibt es nicht. Das Schloss wandert beim
Abgleich mit auf deine anderen Geräte, sobald dort diese Version läuft.

Das Bild eines Songs nimmt LoopStudio aus der Aufnahme (eingebettetes Cover), von Jellyfin oder aus
dem Video. Gibt es keins, zeigt die Kachel die Wellenform. Mit **⋯ → Bild wählen** nimmst du ein
eigenes Foto. **⋯ → Cover im Internet suchen** zeigt passende Alben und Singles zum Antippen; Titel
und Künstler gehen dabei nur an MusicBrainz, wenn du suchst. Ein gewähltes Bild wird mit dem Projekt
exportiert und abgeglichen.

### Jellyfin

Beim ersten Mal meldest du dich mit Serveradresse, Benutzername und Passwort an; gespeichert wird
nur ein Anmelde-Token. Danach Bibliotheken durchblättern oder suchen. Der gewählte Song oder das
Video wird im Originalformat geholt (mit Fortschritt) und ins Projekt kopiert. Formate, die der
Player nicht abspielt, sind markiert. Unterstützt wird Jellyfin ab 10.9.

### Speichern, sichern, umziehen

Änderungen werden automatisch gespeichert; der Status steht oben im Song. Schlägt das Speichern
fehl, wiederholt **Jetzt speichern** den Versuch. Beim Schließen wartet die App, bis alles
geschrieben ist.

Zum Sichern oder Umziehen kopierst du den **ganzen Projektordner** und öffnest dort
`project.loopstudio`. Alle Pfade im Projekt sind relativ, Analysen müssen nicht neu laufen.

```text
Mein Song/
  project.loopstudio   Projektdatei
  media/               die Aufnahme
  materials/           Noten und Songdaten
  assets/audio/        getrennte Spuren
  assets/notation/     Partituren
```

### Exportieren und importieren

**⋯ → Exportieren …** packt ein Projekt in **eine `.lspack`-Datei**: Aufnahme, Loops, Noten,
Songtext und getrennte Spuren. Auf Wunsch kommen deine Takes und der **Klang** (die benutzten
Presets mit Amp-Modellen und Impulsantworten) mit. Gekaufte Amp-Modelle und Impulsantworten dürfen
oft nicht weitergegeben werden.

**Importieren …** zeigt vor dem Einlesen, was die Datei enthält und was schon da ist: Gleiche
Stände werden wiederverwendet; gibt es ein Projekt gleichen Namens in anderer Fassung, wählst du
Kopie, Ersetzen, Behalten oder Überspringen. Ein abgebrochener Import hinterlässt kein halbes
Projekt. Das geht auch auf iPhone und Android.

### Setlists

Unter **Projekte → + → Neue Setlist** legst du die Songreihenfolge einer Probe fest:
Songs hinzufügen, mit den Pfeilen sortieren, starten. **Nächster Song** öffnet dann ein Projekt
nach dem anderen; öffnest du ein Projekt außerhalb der Setlist, endet sie. **Setlist exportieren …**
packt die Setlist mit allen Projekten in eine Datei. In einer Band-Session laden alle Tablets die
Songs der Setlist vorab.

Sind Handy oder Tablet mit dem PC gekoppelt, gleichen sich auch die Setlists ab. Songs, deren Projekt
hier noch fehlt, sind grau und tragen **Nur am PC**: Ein Tipp auf die Wolke holt einen Song, **…
fehlende Songs holen** alle. Startest du die Setlist oder tippst auf **Nächster Song**, wird ein
fehlender Song erst geholt und dann geöffnet. Exportieren geht, sobald alle Songs da sind.

### Abgleich mit dem PC

Ist ein Handy oder Tablet mit deinem PC gekoppelt, zeigt die Projektseite oben, wann zuletzt mit
dem PC abgeglichen wurde; ein Tipp darauf gleicht sofort ab. Projekte, die **Nur am PC** liegen,
stehen unter deinen eigenen; du holst sie mit **Auf dieses Gerät holen**. Einzelheiten in
[Abschnitt 11](#pc-heimdienst-und-mit-pc-verbinden).

---

## 4. Loops

Die Seite **Loops** beim Vorbereiten hat den großen Player. Oben im Song stehen Projektname,
Länge und das **Song-Tempo** (BPM und Taktart). Ein Klick auf das Tempo öffnet Eingabe, Tippen,
Taktart und eine Schätzung aus dem Bereich A–B. Halbes oder doppeltes Tempo kommt vor; mit
½ / ×2 und dem Metronom prüfst du nach.

### Loop setzen

- Beim Hören **A** drücken (Loop-Anfang), später **B** (Loop-Ende). Oder die Knöpfe
  **Start setzen** / **Ende setzen**.
- **L** schaltet die Wiederholung ein und aus, **Leertaste** spielt und pausiert, **← / →** springen
  5 Sekunden, **Pos1** (oder **|<** im Player) springt zum Songanfang.
- A und B lassen sich an ihren Griffen in der Wellenform ziehen. Bei bekanntem Tempo rasten sie auf
  ganze Takte ein; mit gedrückter **Alt**-Taste frei.
- Den ganzen Loop verschiebst du am Griff ⟷ über der Wellenform oder mit **‹‹ ‹ › ››**
  (ein Schlag bzw. 10 ms). Die Länge bleibt gleich.

A, B, L, Z und Aufnehmen wirken auf der Seite Loops und in der Übungsansicht.

### Loop speichern

Namen eingeben (z. B. „Refrain“) und **Speichern**. Gespeicherte Loops erscheinen farbig über der
Wellenform und links in der Seitenleiste; ein Klick wählt sie. Änderungen an einem gewählten Loop
werden automatisch übernommen, **Als neuen Loop speichern** legt eine Kopie an. Am Handy stehen die
Loops als Liste mit **Umbenennen** und **Löschen**.

Ein Loop ist eine Passage des Songs: Noten, Songtext, Synchronisation und getrennte Spuren gehören
zum ganzen Song und gelten in jedem Loop.

### Zoom und Taktraster

- **Auf Loop zoomen** (oder **Z**, oder Doppelklick auf einen Loop) zeigt den Loop mit einem Takt
  davor und danach. **Ganzer Song** bzw. erneut **Z** zurück.
- **Strg + Mausrad** zoomt an der Mausposition, das Mausrad verschiebt den Ausschnitt.
- **Taktraster** blendet Takt- und Schlagstriche ab A ein.
- Soloabschnitte (siehe [Abschnitt 7](#soloabschnitte)) haben eine eigene Spur über der
  Wellenform: Ein Tipp springt hin, ein Doppelklick setzt A und B.

---

## 5. Üben & Mix

![Üben & Mix](docs/manual/img/03-ueben-mix.jpg)

Das Panel rechts (am Handy ein Blatt von unten) hat die Reiter **Üben** und **Mischung**; während
einer Aufnahme kommt **Aufnahme** dazu.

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
[Abschnitt 9](#9-audio-aufnahme-und-klang)). Der Einzähler braucht ein bekanntes Loop-Tempo.

### Mischung

Nach dem Spurtrennen erscheint hier der **Spurmixer**: Lautstärke, Stumm (M) und Solo (S) für
Gesang, Gitarre, Bass, Schlagzeug, Piano und Rest. So hörst du z. B. den Song ohne Gitarre und
spielst selbst dazu. **Mix zurücksetzen** stellt alles auf Anfang, **Original** schaltet auf die
unbearbeitete Aufnahme.

---

## 6. Songtext und Karaoke

![Songtext-Seite](docs/manual/img/09-songtext.jpg)

### Text holen

Auf der Seite **Songtext** beim Vorbereiten:

- **Text einfügen oder tippen**, eine gesungene Zeile pro Zeile. Reiner Text oder LRC mit Zeitmarken.
- **Datei laden**: Text, LRC oder UltraStar. UltraStar-Duette und Melodiebalken werden übernommen.
- **In LRCLIB suchen** findet Songtexte, oft schon mit Zeiten, in der freien LRCLIB-Datenbank.

### Synchronisieren

**Per Tippen:** **Zeile** oder **Wort** wählen, **Zeiten per Tippen setzen**, Aufnahme abspielen und
bei jedem Einsatz tippen bzw. **Marker setzen** drücken (oder Taste **M**). **Zeile zu Ende**
markiert das Ende einer Zeile vor einer längeren Pause. **Einen Schritt zurück** korrigiert.

**Automatisch:** **Automatisch synchronisieren** hört den getrennten Gesang ab und setzt die Marker
selbst. Beim ersten Mal lädt LoopStudio dafür ein Modell (356 MB, CC BY-NC). Unsichere Zeilen
werden zum Nachprüfen angezeigt. Vorher die Spuren des ganzen Songs trennen.

### Anzeigen

- **Lyrics über dem Video anzeigen**: als **Eine Zeile** oder **Laufschrift**, Größe wählbar.
- **Karaoke-Vollbild** und **Songtext-Vollbild** siehe
  [Abschnitt 8](#8-übungsansicht-und-vollbilder).

---

## 7. Noten und Tabs

![Noten-Seite](docs/manual/img/05-noten.jpg)

Auf der Seite **Noten** beim Vorbereiten liegt alles rund um die Partitur. Es gibt eine
Notenfassung pro Song; sie gilt in allen Loops.

### Noten laden

**MIDI / Guitar Pro laden** (oder **Andere Noten laden**) liest MIDI, GP, GP5 und MusicXML. Die
Originaldatei bleibt im Projekt erhalten, gearbeitet wird mit einer GP7-Fassung. Alternativ kommen
Noten aus der Erkennung, aus den Werkzeugen oder als **leeres Notenblatt**.

**Noten entfernen** löscht die Partitur nach Rückfrage; **Vorherige Partitur wiederherstellen**
holt sie zurück.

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

### Mit der Aufnahme abgleichen

Guitar-Pro-Dateien laufen selten genau mit der Aufnahme. **Mit dem ganzen Song synchronisieren**
bringt sie zusammen; danach **folgen die Noten der Aufnahme**, die Notendatei bleibt unverändert.

**Automatisch synchronisieren** hört die getrennten Spuren des ganzen Songs (oder die Aufnahme) ab
und setzt jeden Takt selbst, auf die Schläge des Schlagzeugs. Das dauert ein paar Sekunden. Danach
zeigt LoopStudio:

- die gefundene **Stimmung der Aufnahme** (z. B. „+12 Cent“),
- eine **Taktleiste** mit einem Feld pro Takt: *sicher*, *bitte prüfen*, *von Hand* oder
  *Aufnahme ohne Noten*. Ein Tipp auf einen Takt springt in der Aufnahme dorthin,
- **Stellen zum Prüfen** mit **Anhören**,
- zum Korrigieren eines Takts: Aufnahme genau am Taktbeginn anhalten, **Takt N beginnt hier**,
  oder **Einen Schlag früher / später**. Ein so gesetzter Anker bleibt fest, die Takte drumherum
  folgen ihm.

Ohne getrennte Spuren ist das Ergebnis ungenauer; **Ganzen Song trennen** holt das nach.

**Von Hand** (unter **Startpunkt und Tempo**):

1. **Erster Takt beginnt bei** – Zeit eintragen oder während der Wiedergabe **Hier setzen**
   drücken, genau wenn Takt 1 beginnt.
2. **Tempo** – direkt eingeben, **Songtempo übernehmen** oder **An Songlänge anpassen**.
3. **Anker** – für Songs mit Tempo-Schwankungen: Aufnahme an den Beginn eines Takts stellen, Takt
   wählen, **Anker an der Aufnahmeposition setzen**. Zwischen den Ankern wird das Tempo berechnet.

### Notenspuren und getrennte Spuren

Hat die GP-Datei mehrere Spuren (etwa zwei Gitarren), ordnest du unter **Notenspuren und getrennte
Spuren** jeder Notenspur eine getrennte Audiospur zu. **Automatisch** sucht anhand des
Instruments. So hört man beim Wechsel der Notenspur das passende Instrument.

### Instrumente heraushören

![Instrumente heraushören](docs/manual/img/04-instrumente.jpg)

Ebenfalls auf der Seite Noten arbeitest du in zwei getrennten Schritten:

**1 · Spuren trennen** zerlegt die Aufnahme in sechs Spuren (Demucs). Das ändert keine Noten.
Am besten **Ganzen Song wählen**: Danach haben alle Loops ihre Spuren, ohne neu zu rechnen. Die
Grenze liegt bei 10 Minuten.

**2 · Noten erkennen (optional)** nutzt die getrennten Spuren und erzeugt einen **Vorschlag**
(Passagen bis 3 Minuten). Den prüfst und bearbeitest du unter „Erkannte Noten“, dann übernimmst du
ihn ganz oder nur für eine Spur – oder verwirfst ihn. Die vorherigen Noten lassen sich
wiederherstellen.

Auf Handy und Tablet heißen die Knöpfe **Am PC trennen lassen** und **Am PC erkennen lassen**: Die
Aufnahme geht einmal an deinen PC, du übst weiter, und die Spuren erscheinen im Mixer, sobald sie da
sind.

Modell und Gerät stellst du in den **Globalen Einstellungen → Modelle und Erkennung** ein:

![Modelle und Erkennung](docs/manual/img/16-modelle.jpg)

- **Basic Pitch**: schnell, läuft auf der CPU.
- **MuScriptor Small / Medium / Large**: genauer, braucht OpenVINO; Download nach Freischaltung bei
  Hugging Face. Die Gewichte stehen unter CC BY-NC 4.0 (nicht kommerziell).
- **Berechnung**: CPU oder Intel-GPU (OpenVINO); Automatik bevorzugt die GPU.

Erkannte Noten sind Schätzungen. Leise Instrumente und Piano sind oft unvollständig, Schlagzeug
bekommt keine Noten.

### Soloabschnitte

Für den Fall, dass ein Gitarrist in der Probe ein Solo übernimmt, das im Original jemand anderes
spielt. Unter **Soloabschnitte** (nur bei Partituren mit mehreren Spuren):

1. **Solospur** wählen, z. B. „Lead Guitar“.
2. **Solos finden** sucht die Takte, in denen diese Spur spielt; kurze Pausen werden überbrückt,
   einzelne Licks bleiben draußen (einstellbar: *Pausen überbrücken bis*, *Kürzestes Solo*,
   *Vor dem Solo zeigen*, *Hinweis … Takte vorher*).
3. Abschnitte an den Griffen verschieben (oder mit den Pfeiltasten), umbenennen, entfernen, oder
   mit **Abschnitt markieren** selbst setzen. **Als Loop speichern** macht aus einem Solo einen
   Loop.

Die Soloabschnitte werden mit den Noten gespeichert; in der Band-Session bekommen sie alle Tablets.
Wie sie beim Üben erscheinen, steht in [Abschnitt 8](#solo-übernehmen).

### Noten bearbeiten

![Noteneditor](docs/manual/img/06-noteneditor.jpg)

**Noten bearbeiten** öffnet den eingebauten Editor: Note anklicken, Bund/Saite oder Tonhöhe und
Notenwert ändern, anhören, rückgängig machen (Strg+Z). **Übernehmen & schließen** speichert,
**Schließen** verlässt den Editor ohne Übernahme.

**In Guitar Pro bearbeiten** exportiert die Partitur und öffnet sie in Guitar Pro (falls
installiert). Dort mit **Strg+S in derselben Datei** speichern und in LoopStudio **Änderungen aus
Guitar Pro übernehmen**. Frühere Fassungen werden gesichert.

---

## 8. Übungsansicht und Vollbilder

![Übungsansicht am PC](docs/manual/img/11-uebungsansicht.jpg)

**Üben** (Taste **F**) blendet alles Bearbeiten aus und zeigt auf der dunklen Bühne nur, was du
beim Spielen brauchst: Video, Noten mit Spurwahl, eine flache Wellenform mit Transport und das Panel
Üben & Mix. **Vorbereiten** oder **Esc** führt zurück.

Oben rechts öffnen sich die Vollbilder:

### Noten im Vollbild

Die eigene Spur bildschirmfüllend, Seite für Seite, für die Instrumentalisten. Oben wechselst du
das Instrument und die Darstellung:

- **Tab**, **Noten** oder **Beides**,
- **Takte**: die Akkorde Takt für Takt, groß, mit dem gesungenen Text klein darüber
  (2, 4 oder 8 Takte pro Zeile; am Handy 2). Ein Tipp auf einen Takt spielt ab dort.

Dazu Größe von Noten und Text und die **Songtextzeile** ein- oder ausblenden. Ein Tipp auf die
Noten blendet die Wiedergabe (Songanfang, ±5 s, Play, Loop) und rechts das Panel Üben & Mix (**P**) für zwei
Sekunden ein.

### Griffbrett

Der Knopf **Griffbrett** über den Noten (im Noten-Vollbild das Gitter-Symbol) zeigt unter den Noten
alle Töne des laufenden Takts dort, wo sie gegriffen werden. Die Zahl ist das **Intervall zum
Akkord**, der an dieser Stelle klingt: 1 ist der Grundton (orange), Akkordtöne sind blau. Der
gerade klingende Ton hat einen weißen Ring; ein gestrichelter Kreis kündigt die erste Note des
nächsten Takts an. Übernimmst du ein Solo, wechselt das Griffbrett mit zur Solospur.

- **Akkorde** kommen aus der Guitar-Pro-Datei. Stehen dort keine, liest LoopStudio sie aus den
  anderen Spuren; spielt nur ein Bass, gilt dessen erster Ton im Takt als Grundton. Ohne Akkord
  stehen Tonnamen statt Intervallen da.
- **CAGED** nennt die Form des Akkords, in deren Bünden die meisten Noten liegen. Sie wechselt mit
  dem Akkord, auch wenn die Hand bleibt.
- **Box** nennt die Pentatonik-Box (1–5), wenn mindestens 70 % der Noten des Takts darin liegen,
  oder die Box von **B.B. King** oder **Albert King**, wenn die Noten dazu passen.
- Das Regler-Symbol öffnet die Anzeige: Beschriftung (Intervalle, Töne, Bünde), was blass hinter
  den Noten steht (CAGED, Box, alle Akkordtöne), Ausschnitt oder ganzer Hals, Linkshändig.

Die Boxen richten sich nach der **Tonart**. LoopStudio schätzt sie aus den Noten; stimmt sie nicht,
stellst du sie beim Vorbereiten unter **Soloabschnitte → Tonart** um. Formen und Boxen gibt es für
die übliche Gitarrenstimmung, auch tiefer gestimmt oder mit Drop D, nicht für offene Stimmungen.
Am quer gehaltenen Handy steht das Griffbrett anstelle der Noten.

### Games

**Games** (neben **Noten im Vollbild**, am Handy im Menü **Vollbild**) sammelt drei Spiele, mit denen du
einen Loop oder ein Solo übst:

- **Notenbahn:** Die Noten laufen auf einem Griffbrett auf dich zu, du spielst zur Aufnahme mit.
- **Gitarrenflug:** Du lernst die Stelle Stück für Stück nach Gehör und steuerst ein Raumschiff.
- **Hüpfspiel:** Jeder richtige Ton ist ein Sprung des Rockers.

Oben wechselst du das Spiel, die Stelle bleibt dieselbe. Daneben steht, was du gerade spielst; ein Tipp
öffnet die Liste mit deinen Loops und den Soloabschnitten. Am PC liegen sie außerdem als Streifen über
der Länge des Songs, ein Klick genügt.

- Ist beim Üben ein Loop an, geht es mit ihm los, auch mit A–B ohne Speichern. Sonst beginnt das Spiel mit
  dem ersten Solo. Was du hier wählst, gilt danach auch beim Üben.
- Den **ganzen Song** gibt es vorerst nur in der Notenbahn.
- Für Loops im Gitarrenflug und im Hüpfspiel müssen die Noten mit der Aufnahme abgeglichen sein.
- Ein Loop kann auch ein Riff mit Akkorden sein. Gespielt wird deine Spur; hat sie dort Pause und
  spielt die Solospur, dann diese. Was sitzt, merkt sich LoopStudio auf diesem Gerät für jeden Loop
  und jedes Solo. Verschiebst du den Loop, fängt er neu an.
- Die Notenbahn läuft im Tempo der Übungsansicht, die beiden anderen haben ihr eigenes.

**Üben** (der Pfeil) oder **Esc** führt zurück.

### Notenbahn

Blöcke laufen auf einem Griffbrett auf dich zu und treffen vorne auf die Saiten. Jede Saite hat ihre
Farbe (von tief nach hoch: Rot, Gelb, Blau, Orange, Grün, Violett), der Block zeigt den Bund, die helle
Bahn die Lage der Greifhand. Slides (`/`), Bendings (`↑`), Vibrato (`~`), Hammer-on (`H`), Pull-off (`P`),
Palm Mute (`PM`) und tote Töne (`×`) kommen aus der Guitar-Pro-Datei; bei MIDI und Analysen gibt es nur
Bund und Länge. Ein Tipp ins Bild blendet Wiedergabe und Einstellungen ein: **Tiefe Saite oben** und
**Linkshändig** drehen die Ansicht, **Abstand** (− / +) zieht die Blöcke auseinander: mehr Platz, dafür
weniger Vorschau. Die Balken oben zeigen, wie viel in jedem Takt zu spielen ist; ein Tipp springt dorthin.

### Gitarrenflug

Der Gitarrenflug macht aus einem Solo oder Loop eine Übung. Du lernst die Stelle Stück für Stück,
ohne Noten zu lesen.

1. **Finden:** Hör dir das Stück an und such die Töne, ohne Zeitdruck. Die Kästchen oben stehen wie
   Stufen: je höher der Ton, desto höher das Kästchen. Unten steht die Lage mit
   den möglichen Tönen. Liegst du daneben, erfährst du nur, ob der Ton höher oder tiefer liegt.
   Bei wenigen Tönen zur Auswahl wird die erste Note gezeigt; spielen musst du sie trotzdem. Du
   darfst jederzeit wieder bei der ersten Note anfangen und dich bis zur gesuchten vorspielen.
   **Langsam** spielt langsamer vor. **Saite zeigen** färbt die richtige Saite, danach verrät
   **Ton zeigen** den Bund. Ein Pfeil (↑) heißt Bending: Gesucht ist der Bund, in dem es anfängt.
   Bendings, Slides und Vibrato kommen aus der Guitar-Pro-Datei.
2. **Im Takt:** Nach einem Takt Einzähler spielst du mit. Der weiße Strich an jeder Note zeigt, wann
   dein Anschlag kam. Ein Durchgang folgt auf den anderen, bis du stoppst oder das Stück sitzt.
   Zwei saubere Durchgänge machen es schneller, zwei verpatzte langsamer, aber
   nie langsamer als dein Anfangstempo. Ging etwas daneben,
   steht der Grund da, z. B. „Note 3: 180 ms zu spät“.
3. **Zusammen:** Sitzen zwei Stücke, spielst du sie am Stück, und so weiter bis zum ganzen Solo oder Loop. Die
   Reihe oben zeigt, was sitzt; ein Tipp springt dorthin. LoopStudio merkt sich den Stand auf
   diesem Gerät.

**Schwierigkeit** wählst du in beiden Spielen oben:

- **Leicht:** Das Griffbrett zeigt, welcher Ton oder welche Töne als Nächstes kommen, auch im Takt. In
  der Ansicht **Signal** stehen Saite und Bund daneben.
- **Mittel** (Vorgabe): Auf den Noten stehen die Namen, z. B. E oder A. Wo sie liegen, suchst du selbst.
- **Schwer:** Überall stehen Fragezeichen, du findest die Töne nur nach Gehör.

**Griffbrett:** In beiden Spielen liegt unter dem Bild das Griffbrett mit der Lage, im Gitarrenflug in der
Ansicht **Signal**. Mit dem Knopf **Griffbrett** blendest du es aus und wieder ein. Bei *Leicht* bleibt es
stehen, weil es dort den nächsten Ton zeigt, und beim Antippen, solange du die Töne suchst.

**Deadnotes:** Abgedämpfte Schläge (x) spielst du mit. Am Griffbrett steht ein x an der richtigen Stelle,
auf Box und Röhre steht **x(A)** für die A-Saite, und zwar in jeder Schwierigkeit. Es zählt der dumpfe
Anschlag zur richtigen Zeit, die Saite prüft LoopStudio nicht.

**Flageoletts** dürfen so klingen wie notiert oder wie der gegriffene Ton, in jeder Oktave.

**Von selbst vorspielen:** Jedes neue Stück wird einmal vorgespielt, sobald deine Gitarre still ist. Nach 3
Fehlversuchen, Stürzen oder misslungenen Durchgängen hörst du es noch einmal, danach geht es ohne Klick
weiter. In den Einstellungen des Spiels wählst du 1, 2, 3 oder 5 Versuche oder **Aus**.

**Lösung zeigen:** Suchst du ohne Takt und findest die Note nicht, erscheinen nach 2 Sekunden ihr Name
und ihre Stelle am Griffbrett. In den Einstellungen des Spiels wählst du 2, 5 oder 10 Sekunden oder **Nie**.

**Anhören per Fußschalter:** In den Einstellungen des Spiels auf **Zuweisen** tippen und den MIDI-Schalter
treten. Im Spiel spielt er nur das Stück vor, auch wenn er sonst ein Preset umschaltet. Außerhalb der
Spiele bleibt alles, wie es war. Andere MIDI-Tasten ändern im Spiel nur den Gitarrensound.

**Bereich wählen:** Mit **Stück … bis …** übst du mehrere Stücke am Stück, z. B. 2 bis 4. **Ganzes
Solo** (beim Loop **Ganzer Loop**) nimmt alle. Der Bereich läuft im Takt und wiederholt sich, bis er sitzt oder du etwas anderes
wählst. Ein einzelnes Stück suchst du wie gewohnt erst nach Gehör.

**Klingende Saiten und Akkorde:** Zerlegte Akkorde darfst du klingen lassen (Let Ring). Das Spiel
hört, welcher Ton mit jedem Anschlag dazukommt. Powerchords und volle Akkorde prüft es im Ganzen: Ein
anderer Akkord zählt nicht, eine fehlende Saite oder Oktave fällt nicht immer auf.

**Doppelgriffe:** Klingen zwei Saiten zusammen, stehen zwei Kästchen, zwei Röhren und zwei Punkte
übereinander. Auf dem Griffbrett tippst du beide nacheinander an, die Reihenfolge ist egal. Mit der
Gitarre spielst du beide zusammen; erkannt werden auch Doppelgriffe, die du ziehst und wieder
ablässt. Hört LoopStudio nur eine der beiden Saiten, sagt es das. Im Takt reicht bei *Locker* eine von
beiden. Zwei Saiten im Abstand einer Oktave lassen sich nicht sicher auseinanderhalten.

**Griffbrett** und **3D** zeigen dasselbe. In 3D kommen gesuchte Töne als Tore, die nur zeigen, wann
der Ton kommt, gefundene als farbige Blöcke.

**Signal** zeigt, was LoopStudio von deiner Gitarre hört. In **3D** fliegst du mit einem Raumschiff in
Form einer Gitarre durch drei Welten: Weltraum, Neonstadt und Inseln. Mit jedem Stück wechselt
das Level. Auf langsamen Geräten vereinfacht sich die Grafik von selbst.

- **Beim Finden** stehen die Röhren so hoch wie die nächsten Noten; ein
  Bending biegt sich nach oben. Die Punktlinie zeigt die gesuchte Höhe, der Pfeil am Schiff die
  Richtung. Passt dein Ton, leuchtet die Röhre auf und das Schiff fliegt hindurch. Ein falscher Ton lässt es
  nur kurz trudeln. Beim **Anhören** fliegt das Schiff vor.
- **Im Takt** ist jedes Tor der Anfang einer Note und die Röhre dahinter ihre Länge. Jede Röhre behält die
  Farbe ihrer Saite. Ein Treffer blitzt kurz auf, bei einem Fehler wackelt das Schiff, und was vorbei
  ist, löst sich auf. Nach dem Stoppen siehst du, welche Noten gefehlt haben. Deine Lautstärke
  wächst als Landschaft mit. Ging der Durchgang daneben, verschluckt ein schwarzes Loch das Schiff und
  spuckt es am Anfang des Stücks wieder aus.

Über dem Schiff schwebt eine runde Tafel mit der nächsten Note, in der Farbe ihrer Saite. Bei
Doppelgriffen stehen die Töne übereinander. Beim Finden steht dort ein Fragezeichen, solange der Ton geheim ist.
Abschalten kannst du sie in den Einstellungen unter **Nächste Note über dem Schiff**.

In **2D** liegen Tonhöhe und Lautstärke genau über dem Soll. Jeder erkannte Anschlag bekommt seinen
Abstand in Millisekunden (+ heißt zu spät) oder den falschen Ton. Es zählt nur der Anfang einer Note.
Nach **Stopp** blätterst du durch die letzten Durchgänge; lange Stücke schiebst du zur Seite.

Das Regler-Symbol öffnet die Einstellungen:

- **Antworten mit:** *Antippen* geht überall; im Takt zählt dabei nur der Zeitpunkt (irgendwo aufs
  Griffbrett tippen oder Leertaste). Mit *Gitarre* hört LoopStudio am Gitarreneingang mit, im Takt
  zählen dann Ton und Zeitpunkt. Das geht in der installierten App, nicht im Browser. Mit einem
  Mikrofon brauchst du Kopfhörer.
- **Eigene Gitarre hören:** Beim Antworten mit der Gitarre hörst du dich mit der Effektkette, die für
  den Loop oder Song eingestellt ist. Schalte es aus, wenn du dich schon über das Interface oder einen
  Verstärker hörst. Auf Handy und Tablet ist es zuerst aus, weil es ohne Kopfhörer pfeifen kann.
- **Begleitung im Takt:** *Aufnahme* (Vorgabe) lässt ab dem Einzähler den echten Song mitlaufen, im
  Tempo des Spiels und mit der Tonhöhe, die du beim Üben für den Song oder Loop eingestellt hast. Sind die Spuren getrennt, ist seine Gitarre
  sehr leise, sonst spielt sie mit. Die Aufnahme muss mit den Noten abgeglichen sein; ohne sie hörst
  du nur den Klick. *Nur Klick* und *Akkorde* gibt es auch.
- **Stimmung der Gitarre:** erscheint, wenn der Song tiefer oder höher gestimmt notiert ist. Mit
  *E-Standard* erwartet das Spiel deine normal gestimmte Gitarre, die Bünde bleiben gleich. *Wie in
  den Noten* nimmt die Stimmung der Datei.
- **Vorspielen klingt wie:** erscheint, wenn der Song anders klingt als deine Gitarre. *Song*
  (Vorgabe) spielt in der Stimmung der Noten und mit der eingestellten Tonhöhe der Aufnahme, zum
  Beispiel wenn dein Pitch-Effekt die Gitarre tiefer stimmt. *Meine Gitarre* spielt so, wie deine
  Gitarre ohne Effekt klingt. Notennamen und Erkennung bleiben gleich. Der Song merkt es sich.
- **Länge der Stücke** und **Töne zur Auswahl** (wenige, die Pentatonik-Box, jeder Bund).
- **Welt:** das Level der Signalansicht in 3D, im Wechsel oder immer dasselbe.
- **Klang der Gitarre:** *Crunch* (Vorgabe), *Verzerrt* oder *Clean*. Zu hören sind Aufnahmen einer
  echten E-Gitarre.
- **Saite zeigen:** nur als Tipp oder immer.
- **Genauigkeit:** wie pünktlich du im Takt spielen musst. *Locker* lässt 280 ms Abstand zu und
  überhört Nebengeräusche; von vier Noten darf eine fehlen. Ein Bending um einen Ganzton oder mehr
  zählt auch, wenn es einen Halbton danebenliegt. *Normal* lässt 140 ms zu, *Streng* 80 ms; dort
  ist je zehn Noten ein Patzer erlaubt, auch ein Anschlag zu viel ist einer. Die Werte gelten
  im Originaltempo; spielst du langsamer, darfst du entsprechend weiter danebenliegen.
- **Tempo:** womit du anfängst, um wie viel es schneller oder langsamer wird, nach wie vielen
  Durchgängen, und ab wann ein Stück sitzt.
- **Verzögerung der Anschläge:** Heißt es immer zu spät, obwohl du im Takt spielst, drück
  **Messen** und spiel oder tippe auf jeden Klick.

Geteilt wird nach dem Rhythmus: nach Pausen und langen Noten, sonst auf Taktgrenze oder Zählzeit.
Passt dir das nicht, öffne beim Vorbereiten unter **Soloabschnitte** beim Solo die **Aufteilung** und
tippe zwischen zwei Noten, um eine Grenze zu setzen oder zu löschen.

### Hüpfspiel

Ein Rocker mit E-Gitarre springt von Verstärker zu Verstärker, und jeder richtige Ton ist ein Sprung.

- **Anhören:** Ein Glühwürmchen springt das Stück vor. Die Verstärker stehen so hoch wie ihre Töne,
  ein Halbton ist überall gleich hoch.
- **Falscher Ton:** Bei **Finden** wackelt der Rocker und bleibt stehen. Du erfährst, ob der gesuchte Ton
  höher oder tiefer liegt, und versuchst ihn noch einmal. **Im Takt** stolpert er und läuft weiter. Am Ende
  steht da, welche Töne gefehlt haben, ihre Verstärker sind rot und tragen ein **!**, und es geht von vorn
  los. Soll er lieber zurückpurzeln, stell in den Einstellungen unter **Nach einem falschen Ton** ein, wie
  weit: ein Sprung, der Anfang des Stücks oder ganz zurück.
- **Notennamen** schweben über den Verstärkern und sind immer gleich gut lesbar, der nächste ist größer und
  heller. Wiederholt sich ein Ton schnell, steht der Name nur einmal da. Vor großen Tonsprüngen geht die
  Kamera rechtzeitig weiter weg, damit du die nächsten Verstärker siehst.
- **Nächste Note:** Über dem Rocker schwebt eine runde Tafel mit dem Ton, der als nächster dran ist, in der
  Farbe seiner Saite. Bei Doppelgriffen stehen die Töne übereinander, die höhere Saite oben. So kannst du den
  Ton auch lesen, wenn alles schnell vorbeizieht.
- **Monster:** Es sitzt vor jedem Bending. Spiel den Ton und zieh ihn hoch, dann fliegst du darüber.
  Ein Pfeil wie in der Tabulatur zeigt, wie weit du ziehen musst (1 = ein Ganzton), und füllt sich
  dabei. Beim Antippen hältst du den Ton gedrückt und ziehst nach oben oder unten. Bendings kommen aus der Guitar-Pro-Datei.
- **Slides:** Eine Rampe in der Farbe der Saite führt vom ersten Ton hinauf oder hinab auf die Höhe des
  Zieltons, und der Rocker rutscht darüber. Auf Verstärker und Tafel stehen beide Töne, zum Beispiel
  **D→E** oder **D→E→D**. Du schlägst nur den ersten an. Steht der Zielton danach auf einem eigenen Verstärker, schlägst du
  ihn neu an. Slides kommen aus der Guitar-Pro-Datei.
- **Ringe:** Sie hängen bei Hammer-ons, Pull-offs und großen Tonsprüngen. Du springst
  hindurch, ohne etwas Besonderes zu tun.
- **Rhythmus:** Der Weg ist eine Zeitachse, gleich lange Zeit ist ein gleich langer Weg. Eine Viertel ist
  also doppelt so lang wie eine Achtel. Dünne Striche zeigen die Zählzeiten, dicke den Anfang eines Takts.
  Am Anfang jeder Note steht ein Verstärker, dahinter liegt ein Steg, so lang wie der Ton klingt. Er leuchtet
  auf, während der Rocker darüber läuft. Ganz kurze Noten haben nur einen kleinen Verstärker.
  In Pausen klafft eine Lücke mit Pausenzeichen, in langen liegt darin ein Steg ohne Verstärker.
- Bei **Finden** läuft der Rocker nach jedem richtigen Ton so lange, wie der Ton dauert, und wartet dann am
  Rand auf dich.
- **Im Takt** (oder unten **Mitspielen**) läuft er nach einem Takt Einzähler von selbst und landet genau auf
  dem Schlag. Spiel jeden Ton in dem Moment, in dem er landet: mit der Gitarre, mit einem Tipp ins Bild oder
  der Leertaste.
  Das Tempo wählst du daneben.
- **Kamera:** Im Takt folgt sie dem Tempo. Langsam ist sie nah dran und zeigt wenige Verstärker, schnell geht
  sie weiter weg und zeigt mehr. Tafel und Kamera schaltest du in den Einstellungen ab.

Es gibt drei Level: **Canyon**, **Vulkan** und **Festival**. Im Wechsel liegt jedes Stück in einer
anderen Welt; in den Einstellungen legst du eine fest. Kommt ein Gerät mit der 3D-Grafik nicht mit,
lässt das Spiel von selbst erst das Leuchten und dann die Schatten weg.

**Doppelgriffe** zählen mit der Gitarre, wenn beide Saiten klingen, beim Antippen genügt eine davon.
Mit **Stück … bis …** läuft der Rocker einen ganzen Bereich durch und fängt dann wieder vorn an.

Am Ende steht der Rocker auf der Bühne. Die Pfeile neben **Stück** springen zu einem anderen Stück;
LoopStudio merkt sich auf diesem Gerät, wo du warst. Antippen oder Gitarre, eigene Gitarre hören, Begleitung, Stimmung, Länge der Stücke,
Töne zur Auswahl, Klang und Genauigkeit gelten für Gitarrenflug und Hüpfspiel gemeinsam.

### Song-Analyse

Oben im Griffbrett schaltest du zwischen **Takt** und **Song-Analyse** um. Die Analyse zeigt,
woraus der Song besteht, und läuft beim Spielen mit. Sie rechnet nur mit den Noten, ohne KI und
ohne Internet.

- **Tonart** des Abschnitts. Die Abschnitte kommen aus der Guitar-Pro-Datei („Strophe“,
  „Refrain“); stehen dort keine, teilt LoopStudio den Song an Tonartwechseln. Liegen zwei Tonarten
  dicht beieinander, stehen beide da.
- **Akkorde** mit ihrer Stufe, kleine Stufen sind Moll-Akkorde. Unterstrichelte Stufen gehören zu
  Akkorden mit Tönen außerhalb der Tonart.
- **Skala des Solos**, z. B. „A-Mixolydisch“, mit den Tönen auf dem Griffbrett: gefüllt sind die
  gespielten, umrandet die übrigen Töne der Skala. Vor einem Solo steht schon die Skala des nächsten
  da. Passen mehrere Skalen, werden sie genannt. Bendings zählen mit dem Ton, den sie erreichen (nur
  aus Guitar-Pro-Dateien).

Ein Tipp auf einen Abschnitt, Takt oder Teil des Solos springt dorthin. Das Info-Symbol zeigt die
Begründungen, wie lange jeder Ton klingt, und die Wahl der **Tonart** für den Abschnitt, falls die
Schätzung nicht stimmt (nicht im Vollbild und nicht bei verriegelten Projekten).

### Solo übernehmen

Sind in den Noten Soloabschnitte markiert, steht in der Übungsansicht und im Noten-Vollbild der
Knopf **Solo übernehmen** (Gitarren-Symbol). Dort schaltest du ein, welche Solos du auf diesem Gerät
spielst, und wählst die **Anzeige im Vollbild**:

| Anzeige | Was du siehst |
| --- | --- |
| **Wechseln** | eine Zeile: während des Solos zeigt sie die Solospur |
| **Untereinander** | die Solospur läuft unter deiner eigenen mit; außerhalb deiner Solos blass |
| **Akkorde + Text** | Songtext mit Akkorden; **nur das Solo als Noten**, an seiner Stelle zwischen den Textzeilen |

**Akkorde + Text** ist ideal für Rhythmusgitarristen, die nur das Solo ausnotiert brauchen: Der
Songtext mit den Akkorden läuft weiter, und wenn das Solo kommt, steht seine Tabulatur genau dort im
Text, mit Name, Fortschritt („Takt 2 von 4“) und einem Hinweis ein paar Takte vorher. Während es
läuft, bleibt der Solo-Block im Blick und folgt dem Cursor Zeile für Zeile. Text und Noten haben
eigene Größenknöpfe. In der Darstellung **Takte** stehen übernommene Solos ebenso als Tab-Block an
ihrer Stelle.

Die Wahl gilt für dieses Gerät; in der Probe wählt jeder Musiker an seinem Tablet selbst.

### Karaoke-Vollbild

Der Text bildschirmfüllend für den Gesang, Wort für Wort eingefärbt, mit Countdown vor jedem
Einsatz. Unten liegt die Wiedergabe (Songanfang, ±5 s, Play, Loop), daneben größer/kleiner und
heller/dunkler Hintergrund. Die Leiste verschwindet beim Abspielen und kommt mit einem Tipp zurück;
bei Pause bleibt sie stehen.

![Karaoke-Vollbild](docs/manual/img/10-karaoke.jpg)

### Songtext-Vollbild

Der ganze Text, über jeder Zeile die Akkorde; die aktuelle Zeile ist hervorgehoben und scrollt mit.
Unter **Anzeigen als** wechselst du zwischen **Songtext** und **Takte** (die Akkorde in Takten,
Wiederholungen als %, Taktnummer am Zeilenanfang). **Akkorde an/aus**, **Text an/aus** und die
Textgröße stellst du oben ein; ein Tipp auf eine Zeile oder einen Takt spielt ab dort. Die Wiedergabe
unten (Songanfang, ±5 s, Play, Loop) bleibt bei Pause stehen.

---

## 9. Audio, Aufnahme und Klang

### Wiedergabe

![Wiedergabe-Einstellungen](docs/manual/img/14-wiedergabe.jpg)

**Globale Einstellungen → Wiedergabe → Wiedergabe über:**

| Weg | Eigenschaften |
| --- | --- |
| **Browser** | einfacher Weg über den Player. Mit **Audio-Engine (Beta)** lückenlose Loops und Tonhöhe |
| **Nativ** | eigene Audio-Engine über das System-Audio; Voraussetzung für Takes, Effekte und Stimmgerät |
| **ASIO** | wie Nativ, über den ASIO-Treiber des Audio-Interfaces (Windows). Niedrigste Latenz – zum Mitspielen mit Effekten empfohlen |
| **USB direkt** | Android mit angeschlossenem USB-Interface: die Engine spielt über einen eigenen USB-Treiber, sehr geringe Latenz. Takes gehen damit noch nicht |

Bei Nativ und ASIO wählst du **Treiber**, **Gerät**, **Samplerate** und **Puffer**. Kleiner Puffer
heißt weniger Verzögerung, aber mehr Risiko für Aussetzer. Geht das Gerät verloren, wechselt die
Wiedergabe zurück auf den Player und meldet das.

**Mono-Ausgang** (bei Nativ, ASIO und USB direkt) ist für eine einzelne Box: Links und rechts
werden zusammengemischt und kommen auf beiden Ausgängen gleich heraus, Song und Gitarre. Der
Schalter gilt für dieses Gerät und ändert keine Presets. Ping-Pong im Delay spielt so lange als
normales Delay, damit kein Echo leiser wird. Im Bereich Klang steht dann **Mono** am Ende der Kette.

**Echte Gitarrenbox** (bei Nativ, ASIO und USB direkt) ist für ein Audio-Interface, das über eine
Endstufe an einer Gitarrenbox hängt: Alle Boxen in den Effektketten werden umgangen, auch nach einem
Preset- oder Szenenwechsel und beim Abhören von Takes. Der Schalter gilt für dieses Gerät und ändert
keine Presets. Impulsantworten, die in der Bibliothek als Pedal einsortiert sind, klingen weiter.
Steckt die Box schon im Amp-Modell (Rubrik **Amp + Cab**), lässt sie sich nicht abschalten; die App
weist darauf hin und öffnet auf Wunsch deine Amp-Heads. Eine Box in einem fremden Plugin schaltest du
im Plugin selbst aus. Der Song läuft über denselben Ausgang und klingt über die Gitarrenbox dumpf.

### Takes aufnehmen

Unter **Globale Einstellungen → Aufnahme** den **Eingang** wählen (z. B. Gitarre oder Gesang am
Audio-Interface).

Auf der Seite Loops oder in der Übungsansicht nimmt **●** (oder Taste **R**) auf – nach einem
Vorzähler. Läuft der Loop mehrmals, wird **jeder Durchgang ein eigener Take**. Die Take-Leiste
zeigt die Takes des Loops:

- **Gut** markiert einen Take; gute Takes bleiben immer, von den übrigen die letzten zehn pro Loop.
- **Take allein** spielt nur den Take, ohne Song.
- **Löschen** entfernt ihn.
- Bei anderem Tempo oder anderer Tonhöhe wird der Take mitgestreckt.

Klingt ein Take gegenüber dem Song zu spät, trägst du unter Aufnahme einen **Take-Versatz (ms)**
ein.

### Effektketten (Bereich Klang)

Der Bereich **Klang** zeigt die Effektkette als **Signalweg** von links nach rechts (am Handy und
am Tablet hochkant von oben nach unten). Für Gitarre und Gesang gibt es eigene Ketten. Jeder Effekt
steht dort als Fußpedal: Der Fußschalter schaltet ihn ein und aus. Am PC und am Tablet quer drehst
du die Regler direkt auf dem Pedal (ziehen; Doppelklick stellt den Standardwert ein), alle weiteren
Werte stehen darunter. Blöcke:

- **Dynamik**: Noise Gate, Kompressor
- **Amp**: Amp-Modelle im NAM-Format (`.nam`, A1 und A2), Full oder Lite
- **Cabinet**: Impulsantworten (`.wav`)
- **Wah-Wah** (gehört vor den Amp): Die **Wippe** ziehst du am Bildschirm oder bewegst sie mit einem
  Expression-Pedal. **Auto-Wah** öffnet stattdessen mit deinem Anschlag. **An der Ferse aus**
  schaltet das Wah ab, solange das Pedal ganz zurückgekippt ist. Unter **Expression-Pedal** auf
  **Anlernen** tippen, das Pedal einmal ganz vor und ganz zurück kippen und stehen lassen: Die App
  merkt sich den MIDI-Befehl und den Weg. Reagiert es verkehrt herum, hilft **Ferse und Spitze
  tauschen**. Takes speichern die Pedalbewegung nicht: Beim Abspielen gilt die Stellung von jetzt.
- **EQ** und **Hall**
- **Modulation**: Chorus (Geschwindigkeit, Tiefe, Mischung), etwas dunkler und leicht gesättigt
  wie ein Eimerketten-Pedal
- **Delay**: Zeit 20–2000 ms, Wiederholungen, Mischung, Klang (wie dunkel die Wiederholungen
  werden), Modulation (leichtes Leiern wie beim Bandecho) und Ping-Pong. Mit **Tippen** gibst du
  die Zeit im Takt vor (mindestens zweimal tippen). Per MIDI geht das mit der Aktion
  **Tap-Tempo (Delay)**: Sie setzt alle Delays der Gitarrenkette für den aktuellen Song, ohne das
  Preset zu ändern.
- **Tonhöhe** (virtuelles Kapo): verschiebt bis zu einer Oktave, mit Anzeige, wie das klingt
  („Es-Standard“, „Wie ein Kapodaster im 2. Bund“), Feinstimmung und Mischung. **Einzeltöne**
  erkennt zuerst den Ton und hat sehr wenig Latenz; **Akkorde** verschiebt jede Frequenz (etwa
  20 ms Latenz).

**Bedienen:** Mit **+** fügst du Blöcke ein (am Anfang, nach einem Block oder am Ende), am Griff
verschiebst du sie. Der **Power-Knopf** eines Blocks schaltet ihn direkt an oder aus;
ausgeschaltete Blöcke kosten keine Rechenzeit. Der Einstellungen-Knopf öffnet die Regler: am PC und
am Tablet quer unter der Kette, am Handy und am Tablet hochkant **klappt der Block an seiner Stelle
auf**. Zugeklappt wird mit einem Wisch nach oben an der Lasche oder einem Tipp auf den Block.

Du hörst jede Änderung sofort, auch ohne Song: **Mithören** schaltet den Eingang live durch die
Kette. **Gedrückt halten: gespeicherten Stand hören** vergleicht mit dem gespeicherten Preset.
**Speichern** bzw. **Speichern unter …** legt die Kette als **Preset** ab.

![Klang pro Loop](docs/manual/img/08-klang-pro-loop.jpg)

**Plätze und Szenen** (Gitarre):

- Jedes Gitarren-Preset hat einen **Platz von 1 bis 99**. Mit **Platz ändern …** verschiebst du
  es; ist der neue Platz belegt, tauschen die beiden. Per MIDI ruft ein Program Change das Preset
  auf seinem Platz auf.
- Jedes Preset hat bis zu **8 Szenen**. Szene 1 ist die Grundeinstellung, die anderen bauen darauf
  auf und merken sich nur, was sie ändern (z. B. Szene 2 = mit Delay, Szene 3 = Lead mit mehr
  Gain). Umschalten zwischen Szenen geht lückenlos.

Unter **Bibliothek** liegen Amp-Modelle (`.nam`) und Impulsantworten (`.wav`); Presets verweisen
darauf. Zum Importieren wählst du Dateien aus oder ziehst sie am PC und Mac auf die gestrichelte
Fläche, auch als ganze **ZIP-Datei** mit Unterordnern. Vor dem Übernehmen legst du die **Rubrik**
fest, einmal für alle und bei Ausnahmen einzeln: **Pedal**, **Amp-Head**, **Amp + Cab** oder
**Cabinet**. Die Angaben in den Dateien stimmen oft nicht, deshalb ist die Vorauswahl nur ein
Vorschlag. Mit **+** kommt eine Datei in die Kette, ein Pedal vor den Amp. Enthält ein Amp-Modell
schon eine Box (**Amp + Cab**), schaltet LoopStudio den Box-Block dahinter aus.

Der **Info-Knopf** (i) neben einer Datei zeigt, was in ihr steht: Gerät, Ersteller, Datum,
Gain-Wert und mehr, dazu den in LoopStudio gemessenen Klang.

**Datei für einen Block wählen:** Ein neuer Amp- oder Box-Block öffnet gleich die Auswahl aus der
Bibliothek, mit Suche nach Name, Gerät oder Ersteller und Filtern nach Rubrik und Klang. Ein Tipp
setzt die Datei sofort ein; die Liste bleibt offen, damit du beim Spielen vergleichen kannst. Ein
Amp-Block fasst bis zu 8 Amp-Modelle: Ein Tipp auf ein Modell lässt es in der gezeigten Szene
klingen, die Pfeile tauschen es gegen eine andere Datei.

Ist ein PC-Heimdienst gekoppelt, gleichen sich Presets und Bibliothek mit
dem PC ab.

### Klang pro Loop

Auf der Seite **Klang** beim Vorbereiten ordnest du jedem Loop ein Preset und eine Szene zu,
umschaltbar **Klang für** Gitarre oder Gesang; dazu gibt es einen **Standard des Projekts**. So
klingt die Strophe clean und der Refrain verzerrt. Takes klingen immer mit dem Sound ihres Loops.

Öffnest du den Bereich Klang aus einem Song heraus (am Handy über ⋯ → Klang), startet er mit dem
Preset des Loops. Probierst du ein anderes, sagt LoopStudio das, und **Für {Song} verwenden**
übernimmt es.

### Live mithören

Im Panel Üben & Mix schaltest du **Mithören** pro Eingang ein: Du hörst Gitarre bzw. Gesang live
durch ihre Kette. Schalte dabei das Direct Monitoring am Interface aus, sonst hörst du dich doppelt.

Im Bereich Klang zeigen dabei zwei Anzeigen den Pegel: **IN** vor der Kette, **OUT** dahinter. Leuchtet
**Clip**, war das Signal zu laut (antippen setzt zurück): bei IN den Gain am Interface zurückdrehen,
bei OUT den Output-Regler. Den Output stellst du mit dem Schieberegler oder in 0,5-dB-Schritten mit
**−** und **+**; Doppeltippen auf den Regler stellt 0 dB ein.

### Stimmgerät

Die **Stimmgabel** oben rechts im Song (am Handy im ⋯-Menü, im Bereich Klang als Knopf, per MIDI
mit **Stimmgerät an / aus**) öffnet das Stimmgerät im Vollbild. Es hört einen Eingang trocken, vor
der Effektkette, und braucht die native Audio-Engine und einen offenen Song.

- **Stimmung**: Gitarre, 7-Saiter, Bass; **Kammerton A4** 430–450 Hz.
- Eine Saite antippen stimmt nur diese; nochmal antippen schaltet zurück auf automatisch.
- **Beim Stimmen stummschalten** schaltet den Ausgang leise.

Das Stimmgerät läuft nur, solange die Seite offen ist.

---

## 10. Werkzeuge

Die Werkzeuge arbeiten unabhängig vom Song. Ergebnisse prüfst du im eigenen Notenplayer und
übernimmst sie mit **Bearbeitete Fassung im Übungsraum öffnen**, oder speicherst sie als GP5.

| Werkzeug | Eingabe | Ergebnis |
| --- | --- | --- |
| **Tabs aus PDF / Bild** | PDF, PNG, JPEG, WebP mit Tabulatur (bis 40 MB) | Guitar Pro 5 |
| **Tab-Zeile (OMR)** *Beta* | eine sauber ausgeschnittene Tab-Zeile | erkannte Noten, Prüfbericht |
| **Tabs aus Video** | eigenes Video mit eingeblendeten Tabs | Ausschnitte → Noten |
| **Noten aus Foto** | Fotos, Scans oder PDFs gedruckter Noten (bis acht Seiten) | spielbare Partitur, MusicXML |

Auf Handy und Tablet gibt es **Noten aus Foto**; die übrigen Werkzeuge laufen am PC.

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

## 11. Verbinden

Alles, was du mit anderen Geräten machst, hat einen eigenen Bereich: **Verbinden**. Am PC steht er
in der Seitenleiste, am Handy in der Leiste unten und als Gruppe im ⋯-Menü (dort öffnet jeder
Eintrag direkt seine Karte). Läuft etwas, zeigt **Verbinden** einen Punkt mit der Anzahl; die
Statusleiste einer laufenden Band-Session oder Jam führt ebenfalls hierher.

Die Seite ist danach geordnet, was du vorhast. Jede Karte sagt in einem Satz, wofür sie ist, und
zeigt, was gerade läuft:

| Gruppe | Karte | Wofür |
| --- | --- | --- |
| **Mit der Band** | **Band-Session** | alle Tablets im Proberaum spielen mit; dieses Gerät bestimmt Song, Tempo und Loop |
| | **Jam über das Netz** | mit Bandkollegen oder dem Lehrer übers Internet zusammenspielen (JackTrip) |
| **Mit deinen Geräten** | **PC-Heimdienst** (am PC) / **Mit PC verbinden** (Handy, Tablet) | der PC übernimmt die schwere Arbeit und hält deine Projekte abgeglichen |
| | **Im Browser üben** | andere Geräte üben mit deinen Projekten im Browser, ohne App |

Früher lag das unter Globale Einstellungen; dort ist es nicht mehr.

### Band-Session

Alle Geräte einer Band im selben WLAN: ein **Master** steuert, die anderen folgen.

1. Am Master **Als Master starten** auf der Karte Band-Session tippen, oder oben im Song auf
   **Master** (im Editor, in der Übungsansicht und bei den Projekten). Das startet die
   Band-Session und gleich den Web-Zugang für Browser. Code und QR-Code stehen sofort auf der
   Karte; der Knopf oben wird grün und zeigt, wie viele Geräte folgen. **Master beenden** hört auf.
2. An den anderen Geräten: **Einem Master beitreten und mehr** aufklappen. Der Master erscheint
   unter **Master im WLAN**, antippen und **Beitreten**. Notfalls die Adresse von Hand eintragen.
   Dort legst du auch den **Gerätenamen** fest (z. B. „Gitarren-Tablet“).
3. Am Master ein Projekt öffnen: Alle Geräte holen es sich (falls nicht vorhanden) und öffnen es.

Ab dann **steuert nur der Master**: Song, Wiedergabe, Tempo und A/B-Loop. Die Geräte laufen
synchron mit (Abweichung im WLAN wenige Millisekunden). Jeder Musiker wählt selbst:

- **Meine Notenspur** – welche Spur auf seinem Gerät angezeigt wird (optional über
  „Spurname enthält“, z. B. „Lead“).
- **Ton auch auf diesem Gerät** – sonst spielt nur der Master Ton, und die getrennten Spuren werden
  gar nicht übertragen. Mit eigenem Ton kann jeder seine Spuren selbst mischen.
- **Solo übernehmen** – welche Solos er auf seinem Tablet spielt und wie sie erscheinen
  ([Abschnitt 8](#solo-übernehmen)).

Das Sänger-Tablet zeigt das Karaoke-Vollbild, die Instrumentalisten **Noten im Vollbild** oder
**Akkorde + Text**. Der Master sieht alle verbundenen Geräte und kann einzelne **Neu laden** lassen
oder **Entfernen**. Bricht die Verbindung ab, verbinden sich die Geräte selbst wieder.

Mit einer **Setlist** öffnet „Nächster Song“ am Master den nächsten Song auf allen Geräten.

### Jam über das Netz

Für Proben mit Leuten an anderen Orten und für Fernunterricht. Das Plugin `loopstudio-jam` läuft nur
während einer Session und spricht das JackTrip-Protokoll – die Gegenseite kann LoopStudio oder ein
normales JackTrip sein.

- **Was gesendet wird:** *Bandprobe – jeder hat den Song selbst* (nur dein Spiel) oder
  *Unterricht – der Lehrer braucht das Projekt nicht* (Song und dein Spiel).
- Eine Seite wählt **Auf Gegenseite warten**, die andere **Mit Gegenseite verbinden** (Adresse und
  Port).
- Beide Seiten brauchen dieselbe Samplerate, Bits pro Sample und Frames pro Paket. Kleiner Puffer =
  weniger Verzögerung, größer = weniger Aussetzer.
- Für eine Gegenseite ohne LoopStudio zeigt die App den passenden JackTrip-Befehl zum Kopieren.

Während der Session zeigt eine Statusanzeige Verbindung und Aussetzer; im Mixer gibt es eine eigene
Zeile für die Gegenseite.

### PC-Heimdienst und Mit PC verbinden

Deine eigenen Tablets und Handys arbeiten mit LoopStudio auf deinem PC zusammen: Der PC trennt
Spuren und erkennt Noten für sie, und er hält ihre Projekte abgeglichen („PC als private Cloud“).

**Am PC** (Karte **PC-Heimdienst**):

1. Einschalten. Der PC zeigt einen **Gerätecode** (Wort und vier Ziffern). Diesen Code nur auf
   eigenen Geräten eingeben; er ist ein anderer als der Code für den Browser.
2. **Aufträge von Geräten annehmen**: Spuren trennen und Noten erkennen für die Geräte, mit den
   Analyse-Einstellungen des PCs. Läuft am PC gerade eine eigene Analyse, warten die Aufträge.
   Ergebnisse liegen eine Woche zum Abholen bereit.
3. **Geräte dürfen Projekte abgleichen**: Der PC hält die Projekte deiner Geräte. Was ein Gerät
   löscht, landet am PC im Papierkorb.

Unter **Gekoppelte Geräte** siehst du, wer verbunden ist, und kannst Geräte entfernen.

**Am Handy oder Tablet** (Karte **Mit PC verbinden**):

1. Der PC erscheint von selbst in der Liste (sonst seine Adresse eingeben). Wählen, Gerätecode
   eingeben, fertig. **Verbindung prüfen** zeigt, ob der PC erreichbar und die Analyse bereit ist.
2. Danach heißen die Knöpfe beim Heraushören **Am PC trennen lassen** und **Am PC erkennen lassen**;
   im Assistenten für neue Projekte **An PC senden**. Ist der PC gerade aus, wartet der Auftrag.
3. **Projekte abgleichen**: wahlweise **Automatisch abgleichen (beim Start und in der
   Projektliste)**, **Alle Projekte des PCs auf diesem Gerät halten**, **Aufgenommene Takes mit
   abgleichen** und **Automatisch nur im WLAN abgleichen**. Änderungen auf beiden Seiten werden
   zusammengeführt; wo beide dasselbe geändert haben, gilt die Fassung des PCs und das Gerät behält
   seine als Kopie.

Effekt-Presets, die Klang-Bibliothek und Setlists gleichen sich mit ab; die MIDI-Plätze folgen dem PC.
Welche Setlist gerade läuft, bleibt auf jedem Gerät für sich.

### Im Browser üben

Wer LoopStudio nicht installiert hat, macht im Browser mit.

1. Am Master: **Master** tippen, oder ohne Band-Session **Verbinden → Im Browser üben → Server an**.
   Ist der Server dort eingeschaltet, bleibt er auch nach **Master beenden** an.
2. Der Master zeigt Adresse, **Code** und einen QR-Code. QR-Code scannen oder Adresse öffnen, Code
   eingeben.
3. Im Browser stehen die Projekte des Masters zum Üben bereit. Eigene Loops und Übungsstand
   speichert der Browser auf dem jeweiligen Gerät. Läuft am Master eine Band-Session, folgt der
   Browser ihr mit Noten und Songtext.

Im Browser gibt es nur die Übungsansicht – keine Analyse, keine Aufnahme, kein MIDI. **Neuer Code**
sperrt alle bisherigen Browser aus, einzelne lassen sich **Entfernen**.

---

## 12. MIDI-Steuerung

**Globale Einstellungen → MIDI-Steuerung**, Haken bei **LoopStudio mit einem MIDI-Gerät steuern**.
Angeschlossene Geräte werden automatisch erkannt. Für jede Aktion **Zuweisen** drücken und dann den
Taster am Gerät betätigen (Note, CC oder Program Change).

Zuweisbar: Abspielen/Pause, Loop-Start (A), Loop-Ende (B), Loop an/aus, zurück zum Loop-Start,
zurück zum Songanfang, 5 Sekunden zurück/vor, vorheriger/nächster gespeicherter Loop,
langsamer/schneller (±5 %), Übungsansicht an/aus, Stimmgerät an/aus, Songtext-Marker setzen,
voriger/nächster Song der Setlist, voriges/nächstes Gitarren-Preset, vorige/nächste Szene,
Gitarren-Effekte an/aus und Tap-Tempo (Delay).

**Presets und Szenen per MIDI** (standardmäßig aus):

- **Gitarren-Presets 1–99 per Program Change aufrufen**, mit Kanal und Zählweise des Geräts
  („Program 1 = Preset 1“ wie im Display, oder roh).
- **Szenen per Controller aufrufen**: ein CC, Wert 0 = Szene 1 … 7 = Szene 8.
- Ein per MIDI gewähltes Preset gilt, bis der nächste Loop kommt; oder, mit **Per MIDI gewähltes
  Preset behalten, bis der Song wechselt**, für den ganzen Song.

Ideal mit einem Fußschalter: Hände an der Gitarre, Loops und Sounds per Fuß.

---

## 13. Tastenkürzel

| Taste | Aktion |
| --- | --- |
| Leertaste | Abspielen / Pause |
| A / B | Loop-Anfang / Loop-Ende setzen |
| L | Loop an / aus |
| ← / → | 5 Sekunden zurück / vor |
| Pos1 | Zum Songanfang |
| R | Take aufnehmen |
| F / Esc | Üben / Vorbereiten |
| P | Panel Üben & Mix ein / aus |
| M | Songtext-Marker setzen |
| Z | Auf Loop zoomen / ganzer Song |
| Strg + Mausrad | Hinein- / herauszoomen |
| Alt beim Ziehen | A/B frei, ohne Einrasten |
| Pfeiltasten am A/B-Griff | 0,1 s verschieben, mit Umschalt 1 s |

A, B, L, Z und R wirken auf der Seite Loops und in der Übungsansicht.

![Hilfe & Tastenkürzel](docs/manual/img/17-hilfe.jpg)

---

## 14. Probleme lösen

**„Native Analyse noch nicht bereit“** – Die Analyse-Laufzeit fehlt. Bei der Light-Installation
unter **Modelle und Erkennung** die Standardmodelle einrichten und neu starten.

**Spürbare Verzögerung beim Mitspielen** – Unter Wiedergabe **ASIO** (Windows) bzw. **USB direkt**
(Android) wählen und den Puffer verkleinern. Über den Browser-Weg ist die Latenz deutlich höher.

**Ich höre mich doppelt** – Direct Monitoring am Audio-Interface ausschalten, wenn du in LoopStudio
mithörst.

**Takes liegen zu spät** – Unter Aufnahme einen Take-Versatz in Millisekunden eintragen.

**Noten laufen der Aufnahme davon** – Auf der Seite Noten **Automatisch synchronisieren**, am
besten nach dem Spurtrennen. Einzelne Takte unter **Stellen zum Prüfen** korrigieren oder von Hand
Startpunkt, Tempo und Anker setzen.

**Das Stimmgerät fehlt** – Es braucht die native Audio-Engine (Wiedergabe **Nativ**, **ASIO** oder
**USB direkt**) und einen offenen Song.

**Tablet findet den Master oder den PC nicht** – Beide Geräte im selben WLAN? Unter Android 17 der
App die Berechtigung für das lokale Netzwerk geben. Notfalls die Adresse von Hand eintragen.

**Wo ist die Band-Session / der Web-Zugang?** – Nicht mehr in den Globalen Einstellungen, sondern
im Bereich **Verbinden**.

**Safari zeigt die Notenzeile nicht** – Einmal ins Vollbild und zurück wechseln.

**Format wird nicht abgespielt** – Welche Formate gehen, hängt von WebView2 (Windows) bzw. WebKitGTK
(Linux) ab. AVI zum Beispiel nicht; die Datei vorher z. B. nach MP4 umwandeln.
