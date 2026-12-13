import { useEffect, useRef, useState } from 'react';
import type { AlphaTabApi } from '@coderline/alphatab';
import { DARK_NOTATION } from './notationColors';
import type { ScoreDocument } from './ScoreStudio';
import type { Note } from './music';
import { notationTex } from './notationData';
import { assignFingerings } from './fingering';
import { paleSoloBars, type SoloStack } from './soloSections';
import { t } from './i18n';

export function Notation({
  doc,
  track,
  notes,
  time,
  compact = false,
  scale = 0.9,
  stack = null,
}: {
  /** A solo track drawn under the own one (taking over a solo). */
  stack?: SoloStack | null;
  compact?: boolean;
  /** Size of the notation; larger notes take more height. */
  scale?: number;
  doc: ScoreDocument;
  track: number;
  notes: Note[];
  time: number;
}) {
  const host = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const api = useRef<AlphaTabApi | null>(null),
    loaded = useRef(false),
    position = useRef(time);
  const sync = useRef<() => void>(() => {});
  position.current = time;
  const scaleRef = useRef(scale);
  const [error, setError] = useState(''),
    [staff, setStaff] = useState(notes.some((n) => n.position) ? 'tab' : 'score');
  const [voices, setVoices] = useState<number[]>([]),
    [voice, setVoice] = useState(1);
  const singleTrack = track >= 0 || doc.tracks.length === 1;
  const stackKey = stack ? `${stack.track}:${stack.bright.join(',')}` : '';

  useEffect(() => {
    let disposed = false,
      scrollFrame = 0,
      resize: ResizeObserver | null = null;
    loaded.current = false;
    setError('');
    if (!singleTrack) return;
    void import('@coderline/alphatab')
      .then(async (at) => {
        if (disposed || !host.current || !viewport.current) return;
        let renderedNotes = notes;
        if (staff === 'tab' && !(doc.gp && !doc.edited)) {
          if (notes.some((n) => !n.position)) renderedNotes = (await assignFingerings(notes)).notes;
          if (disposed || !host.current || !viewport.current) return;
          const choices = [
            ...new Set(renderedNotes.flatMap((n) => (n.position ? [n.position.voice] : []))),
          ].sort((a, b) => a - b);
          setVoices(choices);
          if (choices.length && !choices.includes(voice)) {
            setVoice(choices[0]);
            return;
          }
          // Each additional guitar is a separate playable line.
          renderedNotes = renderedNotes.filter((n) => !n.position || n.position.voice === voice);
        } else setVoices([]);
        viewport.current.scrollLeft = 0;
        const instance = new at.AlphaTabApi(host.current, {
          // Lazy loading draws parts only once an IntersectionObserver reports them on screen;
          // inside this horizontally scrolling line some browsers (Safari, Chrome on the Mac)
          // never report the first parts, and the sheet stays white until a resize redraws it.
          core: { useWorkers: false, fontDirectory: '/fonts/', enableLazyLoading: false },
          display: {
            layoutMode: at.LayoutMode.Horizontal,
            staveProfile:
              staff === 'tab' && (!doc.gp || notes.some((n) => n.position))
                ? at.StaveProfile.Tab
                : at.StaveProfile.Score,
            scale: scaleRef.current,
            padding: [12, 12, 12, 12],
            resources: DARK_NOTATION,
          },
          player: {
            playerMode: at.PlayerMode.EnabledExternalMedia,
            enableCursor: true,
            enableElementHighlighting: true,
            enableUserInteraction: false,
            scrollElement: viewport.current,
            scrollMode: at.ScrollMode.Continuous,
            scrollOffsetX: -80,
            scrollSpeed: 0,
          },
          notation: {
            elements: new Map(
              [
                at.NotationElement.ScoreTitle,
                at.NotationElement.ScoreSubTitle,
                at.NotationElement.ScoreArtist,
                at.NotationElement.ScoreAlbum,
                at.NotationElement.ScoreWords,
                at.NotationElement.ScoreMusic,
                at.NotationElement.ScoreWordsAndMusic,
                at.NotationElement.ScoreCopyright,
              ].map((element) => [element, false]),
            ),
          },
        });
        api.current = instance;
        // Scroll only when the cursor reaches another bar (or after a jump or a new drawing).
        // Asking on every frame restarts the browser's smooth scroll each time; WebKit then
        // barely moves and the cursor runs out of sight.
        let lastBar: string | null = null,
          lastTime = -1,
          forced = true;
        const follow = (tries: number) => {
          if (disposed) return;
          const bar = host.current?.querySelector<HTMLElement>('.at-cursor-bar')?.style.transform ?? '';
          if (bar !== lastBar || (forced && tries === 0)) {
            lastBar = bar;
            forced = false;
            instance.scrollToCursor();
          } else if (forced) scrollFrame = requestAnimationFrame(() => follow(tries - 1));
        };
        const update = () => {
          if (disposed || !loaded.current) return;
          // External-media mode only supplies the cursor. The existing player owns audio
          // and seconds, including its seek, loop and recording-alignment behavior.
          instance.timePosition = Math.max(0, position.current) * 1000;
          if (Math.abs(position.current - lastTime) > 0.5) forced = true;
          lastTime = position.current;
          // alphaTab places the cursor asynchronously after a position event.
          cancelAnimationFrame(scrollFrame);
          scrollFrame = requestAnimationFrame(() => follow(6));
        };
        sync.current = update;
        instance.error.on((e) => {
          if (!disposed) setError(String(e));
        });
        instance.midiLoaded.on(() => {
          loaded.current = true;
          update();
        });
        instance.renderFinished.on(() => {
          lastBar = null;
          forced = true;
          update();
        });
        // Set up while hidden (e.g. a band song opened from the project list), the sheet has no
        // width and alphaTab draws nothing; draw it again once it can be seen.
        let width = viewport.current.clientWidth;
        resize = new ResizeObserver(() => {
          const next = viewport.current?.clientWidth ?? 0;
          if (!disposed && width === 0 && next > 0 && instance.score) instance.render();
          width = next;
        });
        resize.observe(viewport.current);
        if (stack) instance.scoreLoaded.on((score) => paleSoloBars(at, score, stack, true));
        const own = track < 0 ? doc.tracks[0].id : track;
        if (doc.gp && !doc.edited)
          instance.load(new Uint8Array(doc.gp), stack && stack.track !== own ? [own, stack.track] : [own]);
        else instance.tex(notationTex(renderedNotes, doc.bpm, doc.duration, staff === 'tab'));
      })
      .catch((e) => {
        if (!disposed) setError(String(e));
      });
    return () => {
      disposed = true;
      cancelAnimationFrame(scrollFrame);
      resize?.disconnect();
      sync.current = () => {};
      loaded.current = false;
      api.current?.destroy();
      api.current = null;
    };
    // The solo track is read through its key; a new drawing is needed only when that changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, track, notes, staff, singleTrack, voice, stackKey]);

  useEffect(() => {
    sync.current();
  }, [time]);
  // A new size redraws the sheet in place, without loading the score again.
  useEffect(() => {
    scaleRef.current = scale;
    const instance = api.current;
    if (!instance || instance.settings.display.scale === scale) return;
    instance.settings.display.scale = scale;
    instance.updateSettings();
    instance.render();
  }, [scale]);

  return (
    <>
      {!compact && (
        <div className="score-controls">
          {
            <label>
              {t('Staff')}{' '}
              <select value={staff} onChange={(e) => setStaff(e.target.value)}>
                <option value="tab">{t('Tablature')}</option>
                <option value="score">{t('Notation')}</option>
              </select>
            </label>
          }
          {staff === 'tab' && voices.length > 1 && (
            <label>
              {t('Guitar voice')}{' '}
              <select value={voice} onChange={(e) => setVoice(+e.target.value)}>
                {voices.map((v) => (
                  <option key={v} value={v}>
                    {v === 1 ? t('Main voice') : t('Additional voice {n}', { n: v })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <span>{t('One line · follows playback · scrolls horizontally')}</span>
        </div>
      )}
      {!singleTrack && (
        <p className="analysis-hint score-description">
          {t('Please choose a single track for the notation.')}
        </p>
      )}
      {!compact && (!doc.gp || doc.edited) && (
        <p className="analysis-hint score-description">
          {doc.edited ? t('Edited loop version') : t('MIDI / analysis')} ·{' '}
          {t(
            'simplified 1/16 notation at {bpm} BPM, at most 256 bars. Sound and timing follow the stored note values.',
            { bpm: doc.bpm },
          )}
        </p>
      )}
      {error && (
        <p className="score-description" role="alert">
          {error}
        </p>
      )}
      {singleTrack && (
        <div className="notation-viewport" ref={viewport} aria-label={t('Scrolling notation')}>
          <div className="notation-sheet" ref={host} />
        </div>
      )}
    </>
  );
}
