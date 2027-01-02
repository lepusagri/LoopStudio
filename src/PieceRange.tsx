/** Which pieces of the solo to practise in one go: from one to another, or all of it. */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { EarSolo } from './earGameState';
import { t } from './i18n';

export function PieceRange({
  pieces,
  from,
  to,
  what,
  learned,
  onChoose,
}: {
  pieces: number;
  /** The first piece, and the one after the last, counted from 0. */
  from: number;
  to: number;
  /** Of what the pieces are, if not of a solo. */
  what?: EarSolo['what'];
  /** Pieces that are learned get a tick. */
  learned: ReadonlySet<number>;
  onChoose: (from: number, to: number) => void;
}) {
  if (pieces < 2) return null;
  const list = (label: string, value: number, choose: (piece: number) => void) => (
    <select aria-label={label} value={value} onChange={(event) => choose(Number(event.target.value))}>
      {Array.from({ length: pieces }, (_, i) => (
        <option key={i} value={i + 1}>
          {learned.has(i) ? `${i + 1} ✓` : i + 1}
        </option>
      ))}
    </select>
  );
  return (
    <div className="piece-range" role="group" aria-label={t('Pieces to practise')}>
      <button
        type="button"
        className="ear-icon"
        aria-label={t('Previous piece')}
        disabled={from === 0}
        onClick={() => onChoose(from - 1, to - 1)}
      >
        <ChevronLeft size={20} aria-hidden="true" />
      </button>
      <span>{t('Piece')}</span>
      {/* The other end comes along when it would lie on the wrong side. */}
      {list(t('From piece'), from + 1, (piece) => onChoose(piece - 1, Math.max(piece, to)))}
      <span>{t('to')}</span>
      {list(t('To piece'), to, (piece) => onChoose(Math.min(from, piece - 1), piece))}
      <button
        type="button"
        className="ear-icon"
        aria-label={t('Next piece')}
        disabled={to === pieces}
        onClick={() => onChoose(from + 1, to + 1)}
      >
        <ChevronRight size={20} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="piece-all"
        aria-pressed={to - from === pieces}
        onClick={() => onChoose(0, pieces)}
      >
        {what === 'song' ? t('Whole song') : what ? t('Whole loop') : t('Whole solo')}
      </button>
    </div>
  );
}
