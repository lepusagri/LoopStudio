import { useState } from 'react';
import { SectionLayout, SectionNav, rememberArea, rememberedArea } from './SectionNav';
import { SoundTool, type SongSound } from './SoundTool';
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
  song,
  back,
}: {
  onTuner?: () => void;
  monitor?: Partial<Record<Role, boolean>>;
  onMonitor?: (role: Role) => void;
  onInputs?: () => void;
  /** With a song open: start on its presets and offer to assign the one shown. */
  song?: SongSound;
  /** Opened out of the song: the way back to it. */
  back?: BackToSong;
}) {
  const [view, setView] = useState<View>(() => rememberedArea(VIEW_KEY, VIEWS));
  const items = [
    {
      id: 'chains' as const,
      label: t('Effect chains'),
      intro: t('Amp, cabinet and effects for guitar and vocals; presets per loop.'),
    },
    {
      id: 'library' as const,
      label: t('Library'),
      intro: t('Amp models and impulse responses that the presets point to.'),
    },
  ];
  const current = items.find((item) => item.id === view) ?? items[0];
  return (
    <main className="sound-page">
      <header className="topbar">
        <BackToSongButton back={back} />
        <div className="breadcrumb">
          {t('Sound')} <span>/</span> <strong>{current.label}</strong>
        </div>
        {onTuner && (
          <button className="button subtle" onClick={onTuner}>
            <TuningForkIcon size={18} /> {t('Tuner')}
          </button>
        )}
      </header>
      <div className="workspace settings-workspace">
        <SectionLayout
          nav={
            <SectionNav
              label={t('Sound')}
              groups={[{ items }]}
              current={current.id}
              onChoose={(id) => {
                setView(id);
                rememberArea(VIEW_KEY, id);
              }}
            />
          }
        >
          <section className="heading">
            <div>
              <h1>{current.label}</h1>
              <p>{current.intro}</p>
            </div>
          </section>
          <SoundTool
            active
            view={current.id}
            monitor={monitor}
            onMonitor={onMonitor}
            onInputs={onInputs}
            song={song}
          />
        </SectionLayout>
      </div>
    </main>
  );
}
