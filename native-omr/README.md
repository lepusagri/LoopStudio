# loopstudio-omr – Notenerkennung ohne Python

Rust-Portierung von [homr](https://github.com/liebharc/homr) 0.7.1 (optische Notenerkennung). Ziel: Die Notenerkennung aus Fotos und Scans läuft ohne Python-Umgebung – am PC und später in der Android-App. Die drei homr-Modelle (Segmentierung, Encoder, Decoder) liegen bereits im ONNX-Format vor und laufen mit der ONNX Runtime; portiert wird die Bildverarbeitung drumherum.

**Lizenz:** homr steht unter AGPL-3.0. Diese Portierung ist ein abgeleitetes Werk und deshalb ebenfalls AGPL-3.0 (`license` in `Cargo.toml`). Sie bleibt ein eigenes Programm, das die App als getrennten Prozess aufruft – wie heute die Python-Fassung.

## Stand

| Etappe | Inhalt | Stand |
| --- | --- | --- |
| 1 | Vorbereitung (Autocrop, Skalierung auf 1920 px, CLAHE) und Segmentierung | fertig |
| 2 | Notensysteme finden, zusammenfassen und entzerren | fertig |
| 3 | Transformer (Encoder/Decoder, Vokabular) | fertig |
| 4 | MusicXML-Ausgabe | fertig (ohne Titelerkennung) |
| 5 | App nutzt die Rust-Fassung, Python-Umgebung entfällt | fertig (Fotos, Scans und PDFs) |

Die benötigten OpenCV- und Pillow-Funktionen sind in `src/cv.rs` in reinem Rust nachgebaut (keine native Bildbibliothek nötig, wichtig für Android). Rundung und Randbehandlung folgen dem Original.

## Abgleich mit homr

`tooling/homr_golden.py` schreibt Zwischenergebnisse von homr 0.7.1 nach `tests/fixtures/*.golden`. Die Testbilder sind synthetisch (mit music21 gesetzte Noten; eines als simuliertes Foto, eines als Blatt auf einem Tisch). `tests/golden.rs` vergleicht:

- Vorbereitung: Zuschnitt exakt; Scan und Tisch-Bild pixelgleich, beim Foto im Mittel 0,06 Graustufen Abweichung (JPEG-Dekoder).
- Segmentierung: 100 % gleiche Klassen beim Scan und Tisch-Bild, 99,9 % beim Foto.

- Transformer (`src/transformer.rs`, `tests/transformer.rs`): auf den Notenzeilen-Bildern dieselben Symbole wie homr, auch die Aufmerksamkeits-Positionen.
- Stimmen und MusicXML (`src/symbols.rs`, `src/score.rs`, `src/musicxml.rs`): auf den Testbildern byte-gleiche MusicXML-Dateien (`tests/score.rs`), dazu 120 zufällige Symbolfolgen mit Triolen, Wiederholungen, Volten, Dynamik und Mehrtaktpausen (`tests/xml.rs`).

PDFs rendert `src/pdf.rs` wie homr mit PDFium bei 300 dpi (die Bibliothek aus pypdfium2, zur Laufzeit geladen; `--pdfium`). Die Seitenbilder sind pixelgleich (`tests/pdf.rs`, braucht `LOOPSTUDIO_PDFIUM`), das MusicXML eines zweiseitigen PDFs byte-gleich mit homr.

Nicht portiert ist die Titelerkennung (eigenes OCR-Modell); `work-title` bleibt leer. Beim Foto (JPEG) weichen die `imgpos`-Kommentare um bis zu 1 Pixel ab, weil der JPEG-Dekoder minimal anders rundet; die Noten sind gleich.

Weitere Tests (`tests/geometry.rs`, `tests/symbols.rs`, `tests/staffs.rs`) gehen von homrs Segmentierung aus und vergleichen die folgenden Schritte:

- OpenCV-Geometrie (`src/geometry.rs`): Konturen, `minAreaRect` und `boxPoints` exakt; `fitEllipse` exakt bis auf drei Fünf-Punkt-Konturen auf zwei Pixelzeilen, bei denen OpenCV nur Rechenrauschen liefert.
- Symbolboxen und Rauschfilter (`src/boxes.rs`, `src/noise.rs`): alle Boxen exakt.
- Notenköpfe mit Hälsen, Taktstriche, Anker und Notensysteme (`src/notes.rs`, `src/staff.rs`): exakt, bis auf die letzte Nachkommastelle. Summen, Mittelwerte und Mediane rechnen wie numpy (`src/np.rs`), damit Schwellwerte gleich ausfallen.
- Klammern, Akkoladen und Reparatur der Systeme (`src/systems.rs`): gleiche Systeme auf allen Testbildern (auch Klavier mit Akkolade) und auf 150 zufälligen Seiten (`tests/repair.rs`).
- Ausschnitt, Entzerrung und Leinwand für den Transformer (`src/staff_image.rs`): die Notenzeilen-Bilder sind pixelgleich. Dafür sind `resize`, `warpAffine`, `getAffineTransform`, `fillConvexPoly` und `Subdiv2D` (Delaunay) nachgebaut (`src/imgproc.rs`, `src/delaunay.rs`, `tests/imgproc.rs`).

Der Segmentierungsvergleich braucht das Modell und die ONNX Runtime:

```
LOOPSTUDIO_OMR_MODELS=<Ordner mit segnet_308-….onnx> ORT_DYLIB_PATH=<onnxruntime.dll bzw. libonnxruntime.so> cargo test --release
```

Ohne diese Variablen wird nur die Vorbereitung verglichen.

## Ausprobieren

```
cargo run --release -- prepare foto.jpg --out ergebnis
cargo run --release -- segment foto.jpg --out ergebnis --models <Modellordner> --onnxruntime <onnxruntime-Bibliothek>
```

`transcribe` liest die Noten und schreibt MusicXML wie homr; mehrere Bilder werden wie bei homr (relieur) zu einem Stück zusammengesetzt. Die Meldungen auf stderr entsprechen denen von homr, damit die App den Fortschritt anzeigen kann (Modellordner mit `segnet_308-….onnx`, `encoder_pytorch_model_509-….onnx` und `decoder_pytorch_model_509-….onnx`):

```
cargo run --release -- transcribe foto.jpg --out noten.musicxml --models <Modellordner> --onnxruntime <onnxruntime-Bibliothek>
```

Für den Transformer-Test: `LOOPSTUDIO_OMR_TRANSFORMER=<Ordner mit Encoder und Decoder>`.

`staffs` führt alles bis zu den Notenzeilen-Bildern aus und schreibt `staff-N.png` (1280 × 256, Eingabe des Transformers) und `staffs.json`:

```
cargo run --release -- staffs foto.jpg --out ergebnis --models <Modellordner> --onnxruntime <onnxruntime-Bibliothek>
```

`segment` schreibt `preprocessed.png` (Eingabe der Segmentierung), `classes.png` (0 Hintergrund, 1 Hälse/Pausen, 2 Notenköpfe, 3 Schlüssel/Vorzeichen, 4 Notenlinien, 5 weitere Symbole) und `meta.json` mit Laufzeiten. Auf einem 2-Kern-Rechner mit 2,3 GHz: Vorbereitung 0,1–0,3 s, Segmentierung rund 1,7 s (homr in Python: rund 2,3 s), Notensysteme und Notenzeilen-Bilder rund 0,4 s; eine ganze Seite mit Transformer rund 5 s.
