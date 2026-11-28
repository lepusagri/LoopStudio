import { useBandSession } from './bandSession';
import { t } from './i18n';

/** Small status pill while a band session runs, on every page. */
export function BandBar({ onOpen }: { onOpen: () => void }) {
  const { role, host, follow, stats } = useBandSession();
  if (role === 'off') return null;
  let text: string;
  if (role === 'master') {
    const others = host?.peers.filter((p) => p.address !== '127.0.0.1') ?? [];
    const ready = others.filter(
      (p) => host?.projectKey && p.projectKey === host.projectKey && p.follow === 'ready',
    );
    text = host?.projectKey
      ? t('Master · {ready} of {count} devices ready', { ready: ready.length, count: others.length })
      : t('Master · {count} devices connected', { count: others.length });
  } else if (stats?.state !== 'connected') {
    text = t('Band session: connection lost, reconnecting …');
  } else if (!follow) {
    text = t('Following the master');
  } else if (follow.state === 'loading') {
    const share = follow.total ? ` ${Math.floor((follow.done / follow.total) * 100)} %` : '';
    text = t('Loading {name} …', { name: follow.name }) + share;
  } else if (follow.state === 'error') {
    text = t('Band session: {name} could not be loaded', { name: follow.name });
  } else {
    text = t('Following the master · {name}', { name: follow.name });
  }
  const warn = (role === 'slave' && stats?.state !== 'connected') || follow?.state === 'error';
  return (
    <button className={`band-bar${warn ? ' warn' : ''}`} onClick={onOpen} title={t('Band session')}>
      {text}
    </button>
  );
}
