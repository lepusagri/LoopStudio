import { X } from 'lucide-react';
import { t } from './i18n';

/** Quick start, keyboard shortcuts and notes on analysis and privacy. */
export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section
        className="help-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('Help')}
        onClick={(event) => event.stopPropagation()}
      >
        <button autoFocus className="close-modal icon-button" onClick={onClose} title={t('Close help')}>
          <X size={20} />
        </button>
        <div className="eyebrow">{t('YOUR QUICK START')}</div>
        <h2>{t('One loop. A little better each time.')}</h2>
        <p>
          {t(
            'Open a local audio or video file. While listening, set the start with A and the end with B. The passage repeats until you switch the loop off.',
          )}
        </p>
        <dl>
          <dt>{t('Play / pause')}</dt>
          <dd>{t('Space')}</dd>
          <dt>{t('Loop start / end')}</dt>
          <dd>A / B</dd>
          <dt>{t('Loop on / off')}</dt>
          <dd>L</dd>
          <dt>{t('Jump 5 seconds')}</dt>
          <dd>← / →</dd>
          <dt>{t('Back to song start')}</dt>
          <dd>{t('Home')}</dd>
          <dt>{t('Practice view on / off')}</dt>
          <dd>F / Esc</dd>
          <dt>{t('Practice and mix panel on / off')}</dt>
          <dd>P</dd>
          <dt>{t('Set lyrics sync marker')}</dt>
          <dd>M</dd>
          <dt>{t('Zoom to loop / whole song')}</dt>
          <dd>Z</dd>
          <dt>{t('Zoom in / out')}</dt>
          <dd>{t('Ctrl + mouse wheel')}</dd>
        </dl>
        <h3>{t('Make the notes visible')}</h3>
        <p>
          {t(
            'Analyse an A/B passage of up to 3 minutes to get six instrument tracks and detected notes. Click an instrument in the mixer; its notes follow the player. Use M/S and the faders to hear single tracks. Outside the analysed passage the original plays. Alternatively, load MIDI or Guitar Pro (including GP5) and choose the track to show. “Score start in recording” aligns the notes with the recording. The score player plays MIDI and Guitar Pro independently of the recording. Choose a passage in both players, link them and turn on “Follow recording”. The link adjusts position and tempo. In the score player the track selection also controls the synthesised sound.',
          )}
        </p>
        <p>
          {t(
            'The fretboard shows stored Guitar Pro positions or an AI-assisted fingering for each note. Choose a single track for this. Additional guitar voices can be selected separately. The demo already contains matching notes.',
          )}
        </p>
        <div className="help-note">
          {t(
            'Demucs separates guitar, piano, bass, drums, vocals and other instruments. Basic Pitch estimates the pitches. Results are not error-free transcriptions; piano and quiet instruments in particular can be incomplete. Drums get no piano notes. Supported media formats depend on Windows/WebView2.',
          )}
        </div>
        <p className="muted">
          {t(
            'Nothing is uploaded. Analyses and files imported by drag and drop stay in the local app cache. Existing analyses are reused for the same file and passage. Open a project at startup to restore recording, loops and notes together. For older sessions the recording can still be reopened or turned into a project.',
          )}
        </p>
      </section>
    </div>
  );
}
