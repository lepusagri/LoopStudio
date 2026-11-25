import { X } from 'lucide-react';

/** Quick start, keyboard shortcuts and notes on analysis and privacy. */
export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="help-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Hilfe"
        onClick={(event) => event.stopPropagation()}
      >
        <button autoFocus className="close-modal icon-button" onClick={onClose} title="Hilfe schließen">
          <X size={20} />
        </button>
        <div className="eyebrow">DEIN SCHNELLSTART</div>
        <h2>Ein Loop. Ein bisschen besser.</h2>
        <p>
          Öffne eine lokale Audio- oder Videodatei. Setze beim Hören den Anfang mit A und das Ende mit B. Die
          Passage wiederholt sich, bis du den Loop ausschaltest.
        </p>
        <dl>
          <dt>Abspielen / Pause</dt>
          <dd>Leertaste</dd>
          <dt>Loop-Anfang / Ende</dt>
          <dd>A / B</dd>
          <dt>Loop an / aus</dt>
          <dd>L</dd>
          <dt>5 Sekunden springen</dt>
          <dd>← / →</dd>
        </dl>
        <h3>Noten sichtbar machen</h3>
        <p>
          Analysiere eine A/B-Passage bis 3 Minuten, um sechs Instrumentenspuren und erkannte Noten zu
          erhalten. Klicke im Mixer auf ein Instrument; seine Noten folgen dem Player. Mit M/S und den Reglern
          hörst du einzelne Spuren. Außerhalb der analysierten Passage läuft das Original. Alternativ: MIDI
          oder Guitar Pro (auch GP5) laden und die angezeigte Spur auswählen. „Notenstart in Aufnahme“ richtet
          die Noten zur Aufnahme aus. Der eigene Notenplayer spielt MIDI und Guitar Pro unabhängig von der
          Aufnahme. Wähle in beiden Playern eine Passage, verknüpfe sie und aktiviere „Aufnahme folgen“. Die
          Zuordnung passt Position und Tempo an. Im Notenplayer steuert die Spurauswahl auch den
          Syntheseklang.
        </p>
        <p>
          Das Griffbrett zeigt gespeicherte Guitar-Pro-Positionen oder eine KI-gestützte Griffzuordnung pro
          Note. Wähle dafür eine einzelne Spur. Zusätzliche Gitarrenstimmen sind separat auswählbar. H
          entspricht dem internationalen B. Die Demo enthält bereits passende Noten.
        </p>
        <div className="help-note">
          Demucs trennt Gitarre, Piano, Bass, Schlagzeug, Gesang und weitere Instrumente. Basic Pitch schätzt
          die Tonhöhen. Ergebnisse sind keine fehlerfreien Transkriptionen; besonders Piano und leise
          Instrumente können unvollständig sein. Schlagzeug erhält keine Klaviernoten. Unterstützte
          Medienformate hängen von Windows/WebView2 ab.
        </div>
        <p className="muted">
          Es wird nichts hochgeladen. Analysen und importierte Dateien aus Drag & Drop liegen im lokalen
          App-Cache. Für dieselbe Datei und Passage werden vorhandene Analysen wiederverwendet. Beim Start ein
          Projekt öffnen: Aufnahme, Loops und Noten werden gemeinsam wiederhergestellt. Für ältere Sessions
          kann die Aufnahme weiterhin erneut geöffnet oder als Projekt übernommen werden.
        </p>
      </section>
    </div>
  );
}
