import { ArrowLeft, ArrowRight, ChevronFirst, Pause, Play, Repeat2 } from 'lucide-react';
import { formatTime } from './music';
import { t } from './i18n';

type Props = {
  time: number;
  duration: number;
  playing: boolean;
  onPlayPause: () => void;
  /** Back to the very beginning of the song. */
  onSongStart: () => void;
  /** Moves the playback by this many seconds. */
  onSkip: (delta: number) => void;
  looping: boolean;
  /** Switches the loop on or off; missing while no loop passage is set. */
  onLoop?: () => void;
};

/** The playback buttons of every full screen view: notes, lyrics and karaoke. */
export function FullscreenTransport({
  time,
  duration,
  playing,
  onPlayPause,
  onSongStart,
  onSkip,
  looping,
  onLoop,
}: Props) {
  const button = (label: string, icon: React.ReactNode, onClick: () => void) => (
    <button
      className="karaoke-button"
      title={label}
      aria-label={label}
      disabled={!duration}
      onClick={onClick}
    >
      {icon}
    </button>
  );
  const playLabel = playing ? t('Pause (space)') : t('Play (space)');
  return (
    <div className="instrument-playback">
      {button(t('To the song start (Home)'), <ChevronFirst size={22} />, onSongStart)}
      {button(t('Back 5 seconds (←)'), <ArrowLeft size={20} />, () => onSkip(-5))}
      <button
        className="karaoke-button play"
        title={playLabel}
        aria-label={playLabel}
        disabled={!duration}
        onClick={onPlayPause}
      >
        {playing ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
      </button>
      {button(t('Forward 5 seconds (→)'), <ArrowRight size={20} />, () => onSkip(5))}
      <span className="instrument-time">
        <span>{formatTime(time)}</span> <span>/ {formatTime(duration)}</span>
      </span>
      <button
        className={`karaoke-button${looping && onLoop ? ' active' : ''}`}
        title={t('Toggle loop (L)')}
        aria-label={t('Toggle loop (L)')}
        aria-pressed={looping}
        disabled={!onLoop}
        onClick={onLoop}
      >
        <Repeat2 size={20} />
      </button>
    </div>
  );
}
