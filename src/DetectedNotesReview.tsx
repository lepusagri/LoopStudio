import { useEffect, useMemo, useState } from 'react';
import { Check, Pencil, Trash2 } from 'lucide-react';
import type { AnalysisResult } from './analysis';
import { FretworkEditor } from './FretworkEditor';
import { Fold } from './Fold';
import { analysisScoreDocument } from './materialRestore';
import { formatTime, type LoopRhythm } from './music';
import { Notation } from './Notation';
import type { ScoreDocument } from './ScoreStudio';
import { t } from './i18n';

type Props = {
  analysis: AnalysisResult;
  rhythm?: LoopRhythm;
  /** The score currently in the practice room, if any. */
  activeDocument: ScoreDocument | null;
  onTakeOver: (
    document: ScoreDocument,
    range: { start: number; end: number } | null,
    target: number | 'all',
  ) => Promise<void>;
  onDiscard: () => void;
};

/** Shows detected notes as a suggestion; they only reach the score through an explicit decision. */
export function DetectedNotesReview({ analysis, rhythm, activeDocument, onTakeOver, onDiscard }: Props) {
  const stems = useMemo(() => analysis.stems.filter((stem) => stem.notes.length), [analysis]);
  const preferred = stems.find((stem) => stem.source === 'guitar') ?? stems[0];
  const [stemId, setStemId] = useState<number | 'all'>(preferred?.id ?? 'all');
  const [target, setTarget] = useState<number | 'all'>('all');
  const [candidate, setCandidate] = useState<ScoreDocument | null>(null);
  const [edited, setEdited] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Rebuild the suggestion when the analysis, the chosen track or the loop rhythm changes.
  useEffect(() => {
    let alive = true;
    setCandidate(null);
    setEdited(false);
    setError('');
    const chosen = stemId === 'all' ? stems : stems.filter((stem) => stem.id === stemId);
    analysisScoreDocument({ ...analysis, stems: chosen }, rhythm)
      .then((doc) => {
        if (alive) setCandidate(doc);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [analysis, stems, stemId, rhythm]);

  const range = { start: analysis.start, end: analysis.end };
  const replacesTrack = target !== 'all' && !!activeDocument;
  async function takeOver(link: boolean) {
    if (!candidate) return;
    setBusy(true);
    setError('');
    try {
      await onTakeOver(candidate, link ? range : null, replacesTrack ? target : 'all');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const noteCount = candidate?.notes.length ?? 0;
  return (
    <Fold
      id="detected-notes"
      className="detected-notes"
      title={t('Detected notes · check before taking over')}
      meta={`${formatTime(analysis.start)}–${formatTime(analysis.end)} · ${t('{count} notes', {
        count: stems.reduce((sum, stem) => sum + stem.notes.length, 0),
      })}`}
    >
      <div className="review-body">
        <p className="analysis-hint">
          {t(
            'Automatic detection is often inaccurate. Check the suggestion here; the score in the practice room only changes when you take it over.',
          )}
        </p>
        <div className="score-controls">
          <label>
            {t('Detected track')}{' '}
            <select
              disabled={busy}
              value={stemId}
              onChange={(e) => setStemId(e.target.value === 'all' ? 'all' : +e.target.value)}
            >
              {stems.length > 1 && <option value="all">{t('All detected tracks')}</option>}
              {stems.map((stem) => (
                <option key={stem.id} value={stem.id}>
                  {stem.name} · {t('{count} notes', { count: stem.notes.length })}
                </option>
              ))}
            </select>
          </label>
          <button className="button subtle" disabled={busy || !candidate} onClick={() => setEditing(true)}>
            <Pencil size={14} /> {t('Check / edit')}
          </button>
          {edited && <span className="muted">{t('Edited')}</span>}
        </div>
        {candidate ? (
          <div className="review-preview">
            <Notation
              doc={candidate}
              track={candidate.tracks[0]?.id ?? -1}
              notes={candidate.notes}
              time={0}
              compact
            />
          </div>
        ) : (
          !error && <p className="analysis-hint">{t('Preparing the preview …')}</p>
        )}
        <div className="score-controls review-actions">
          {activeDocument && (
            <label>
              {t('Target')}{' '}
              <select
                disabled={busy}
                value={target}
                onChange={(e) => setTarget(e.target.value === 'all' ? 'all' : +e.target.value)}
              >
                <option value="all">{t('Replace the whole score')}</option>
                {activeDocument.tracks.map((track) => (
                  <option key={track.id} value={track.id}>
                    {t('Replace only {track}', { track: track.name })}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="button light"
            disabled={busy || !candidate || !noteCount}
            title={t('The notes start with the big play button at A.')}
            onClick={() => void takeOver(true)}
          >
            <Check size={15} /> {t('Take over and link with A/B')}
          </button>
          <button
            className="button subtle"
            disabled={busy || !candidate || !noteCount}
            onClick={() => void takeOver(false)}
          >
            {t('Take over without linking')}
          </button>
          <button className="button subtle" disabled={busy} onClick={onDiscard}>
            <Trash2 size={14} /> {t('Discard')}
          </button>
        </div>
        {activeDocument && (
          <p className="analysis-hint">
            {t('The current score is kept and can be restored after taking over.')}
          </p>
        )}
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {editing && candidate && (
        <FretworkEditor
          document={candidate}
          track={candidate.tracks[0]?.id ?? -1}
          onClose={() => setEditing(false)}
          onSave={(doc) => {
            setCandidate(doc);
            setEdited(true);
          }}
        />
      )}
    </Fold>
  );
}
