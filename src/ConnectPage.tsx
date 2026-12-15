import { useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { ChevronDown, Globe, Monitor, RadioTower, Users } from 'lucide-react';
import { t } from './i18n';
import { mobileApp } from './platform';
import { jamDisplay, useJamSession } from './jam';
import { BandSyncLab } from './BandSyncLab';
import { JamSettings } from './JamSettings';
import { MasterJoin, useMaster } from './MasterButton';
import { BackToSongButton, type BackToSong } from './BackToSong';

export type ConnectId = 'band' | 'jam' | 'home' | 'web';
const OPEN_KEY = 'loopstudio.connect.open';

/** Which card the page opens with: one asked for (menu, status pill), else the last one. */
export function connectOpenAt(id: ConnectId) {
  try {
    localStorage.setItem(OPEN_KEY, id);
  } catch {
    // Without storage the page opens with everything closed.
  }
}
function rememberedOpen(): ConnectId | null {
  try {
    const id = localStorage.getItem(OPEN_KEY);
    return id === 'band' || id === 'jam' || id === 'home' || id === 'web' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Connect: things one does with other devices, sorted by what one has in mind. With the band
 * (band session, jam over the network) and with one's own devices (PC, browsers). Each card says
 * in a sentence what it is for and shows what runs; a running master shows its join code at once.
 */
export function ConnectPage({
  onError,
  webAccess,
  homeService,
  back,
}: {
  onError: (message: string) => void;
  webAccess: ReactNode;
  homeService: ReactNode;
  back?: BackToSong;
}) {
  const master = useMaster(onError);
  const jam = useJamSession();
  const jamState = jamDisplay(jam);
  const [open, setOpen] = useState<ConnectId | null>(rememberedOpen);
  const toggle = (id: ConnectId) => {
    const next = open === id ? null : id;
    setOpen(next);
    if (next) connectOpenAt(next);
  };
  const bandStatus =
    master.band.role === 'master'
      ? t('Running as master · {count} devices', { count: master.devices + master.browsers })
      : master.band.role === 'slave'
        ? t('Following a master')
        : t('Off');
  return (
    <main className="connect-page">
      <header className="topbar">
        <BackToSongButton back={back} />
        <div className="breadcrumb">
          LoopStudio <span>/</span> <strong>{t('Connect')}</strong>
        </div>
      </header>
      <div className="workspace settings-workspace">
        <section className="heading">
          <div>
            <h1>{t('Connect')}</h1>
            <p>{t('Rehearse with your band, or let your own devices work together.')}</p>
          </div>
        </section>
        <div className="connect-group">
          <h2>{t('With the band')}</h2>
          <p>{t('Rehearse together, in the same room or over the internet.')}</p>
          <ConnectCard
            id="band"
            icon={<RadioTower size={20} />}
            title={t('Band session')}
            text={t('All tablets in the rehearsal room play along. This device sets song, tempo and loop.')}
            status={bandStatus}
            live={master.band.role !== 'off'}
            open={open === 'band'}
            onToggle={() => toggle('band')}
            more={t('Join a master and more')}
            main={
              isTauri() && master.band.role !== 'slave' ? (
                master.master ? (
                  <MasterJoin state={master} />
                ) : (
                  <button className="button light" disabled={master.busy} onClick={() => void master.start()}>
                    <RadioTower size={16} /> {t('Start as master')}
                  </button>
                )
              ) : null
            }
          >
            <BandSyncLab />
          </ConnectCard>
          {isTauri() && (
            <ConnectCard
              id="jam"
              icon={<Users size={20} />}
              title={t('Jam over the network')}
              text={t('Play together with band mates or your teacher over the internet (JackTrip).')}
              status={jamState?.text ?? t('Off')}
              live={!!jamState}
              open={open === 'jam'}
              onToggle={() => toggle('jam')}
            >
              <JamSettings />
            </ConnectCard>
          )}
        </div>
        <div className="connect-group">
          <h2>{t('With your devices')}</h2>
          <p>{t('PC, tablet, phone and browser work together.')}</p>
          {isTauri() && (
            <ConnectCard
              id="home"
              icon={<Monitor size={20} />}
              title={mobileApp ? t('Connect to PC') : t('PC home service')}
              text={
                mobileApp
                  ? t(
                      'Your PC does the heavy work (separating tracks, detecting notes) and keeps your projects in sync.',
                    )
                  : t(
                      'Your own tablets and phones send heavy work to this PC and keep their projects in sync with it.',
                    )
              }
              open={open === 'home'}
              onToggle={() => toggle('home')}
            >
              {homeService}
            </ConnectCard>
          )}
          <ConnectCard
            id="web"
            icon={<Globe size={20} />}
            title={t('Practise in a browser')}
            text={t(
              'Other devices practise with your projects in a browser, without the app: scan the QR code.',
            )}
            open={open === 'web'}
            onToggle={() => toggle('web')}
          >
            {webAccess}
          </ConnectCard>
        </div>
      </div>
    </main>
  );
}

function ConnectCard(props: {
  id: ConnectId;
  icon: ReactNode;
  title: string;
  text: string;
  status?: string;
  live?: boolean;
  open: boolean;
  onToggle: () => void;
  /** The main action, always in sight (band session: start the master, then its join code). */
  main?: ReactNode;
  /** The label of the folded part when there is a main action. */
  more?: string;
  children: ReactNode;
}) {
  return (
    <section className={`connect-card ${props.live ? 'live' : ''}`} id={`connect-${props.id}`}>
      <div className="connect-head">
        <span className="connect-icon">{props.icon}</span>
        <span className="connect-title">
          <strong>{props.title}</strong>
          {props.status && (
            <small>
              <span className="connect-dot" aria-hidden="true" /> {props.status}
            </small>
          )}
        </span>
      </div>
      <p className="connect-text">{props.text}</p>
      {props.main && <div className="connect-main">{props.main}</div>}
      <button className="connect-more" aria-expanded={props.open} onClick={props.onToggle}>
        {props.more ?? (props.open ? t('Hide') : t('Open'))}
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {props.open && <div className="connect-body">{props.children}</div>}
    </section>
  );
}
