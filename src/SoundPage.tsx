import { useState } from 'react';
import { rememberArea, rememberedArea } from './SectionNav';
import { SoundTool, type ExpressionProps, type SongSound } from './SoundTool';
import { BackToSongButton, type BackToSong } from './BackToSong';
import { t } from './i18n';
import { TuningForkIcon } from './TunerPage';
import type { Role } from './sound';

type View = 'chains' | 'library';
const VIEWS: View[] = ['chains', 'library'];
const VIEW_KEY = 'loopstudio.sound.section';

/**
 * The Sound area: effect chains for guitar and vocals and the library they draw on. `onTuner`
 * opens the tuner (only while a song is open); `monitor` and `onMonitor` let the chain be heard
 * live while it is built, `onInputs` opens the input settings.
 */
export function SoundPage({
  onTuner,
  monitor,
  onMonitor,
  onInputs,
  onCabinets,
  song,
  expression,
  back,
}: {
  onTuner?: () => void;
  monitor?: Partial<Record<Role, boolean>>;
  onMonitor?: (role: Role) => void;
  onInputs?: () => void;
  /** Lets the cabinets sound again (no real one on the output any more). */
  onCabinets?: () => void;
  /** With a song open: start on its presets and offer to assign the one shown. */
  song?: SongSound;
  /** The expression pedal that moves the wah. */
  expression?: ExpressionProps;
  /** Opened out of the song: the way back to it. */
  back?: BackToSong;
}) {
  const [view, setView] = useState<View>(() => rememberedArea(VIEW_KEY, VIEWS));
  const show = (id: View) => {
    setView(id);
    rememberArea(VIEW_KEY, id);
  };
  /** Where the shown view puts its own buttons in the top bar. */
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const tabs = [
    { id: 'chains' as const, label: t('Effect chains') },
    { id: 'library' as const, label: t('Library') },
  ];
  return (
    <main className="sound-page">
      <header className="topbar">
        <BackToSongButton back={back} />
        <nav className="sound-views" aria-label={t('Sound')}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              aria-current={tab.id === view ? 'page' : undefined}
              onClick={() => show(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
        <div className="sound-actions" ref={setActions} />
        {onTuner && (
          <button className="button subtle" onClick={onTuner}>
            <TuningForkIcon size={18} /> {t('Tuner')}
          </button>
        )}
      </header>
      <SoundTool
        active
        view={view}
        onChains={() => show('chains')}
        onLibrary={() => show('library')}
        monitor={monitor}
        onMonitor={onMonitor}
        onInputs={onInputs}
        onCabinets={onCabinets}
        song={song}
        expression={expression}
        actions={actions}
      />
    </main>
  );
}
