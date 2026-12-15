import { useEffect, useRef, useState } from 'react';
import { BrandLogo } from './BrandLogo';
import { t } from './i18n';
import { webLogin } from './webClient';
import { usePhoneLayout } from './PhoneUi';

/** First screen in a browser: join the master with the code it shows (or from its QR code). */
export function WebJoin({ onJoined }: { onJoined: () => void }) {
  const [linkCode] = useState(() => new URLSearchParams(location.search).get('code') ?? '');
  const [code, setCode] = useState(linkCode);
  const [busy, setBusy] = useState(!!linkCode);
  const [error, setError] = useState('');
  const { phone } = usePhoneLayout();
  async function join(value: string) {
    if (!value.trim()) return;
    setBusy(true);
    setError('');
    try {
      await webLogin(value);
      history.replaceState(null, '', location.pathname);
      onJoined();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  // A code from the QR code joins at once.
  const linkTried = useRef(false);
  useEffect(() => {
    if (!linkCode || linkTried.current) return;
    linkTried.current = true;
    webLogin(linkCode)
      .then(() => {
        history.replaceState(null, '', location.pathname);
        onJoined();
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  }, [linkCode, onJoined]);
  return (
    <main className={`web-join ${phone ? 'phone' : ''}`}>
      <form
        className="instrument-card web-join-card"
        onSubmit={(event) => {
          event.preventDefault();
          void join(code);
        }}
      >
        <span className="brand-icon">
          <BrandLogo />
        </span>
        <h1>{t('Practise with LoopStudio')}</h1>
        <p>
          {t(
            'Enter the code shown on the master under Connect → Practise in a browser, or scan its QR code.',
          )}
        </p>
        <label>
          <span>{t('Code')}</span>
          <input
            value={code}
            autoFocus
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="FOX-27"
            onChange={(event) => setCode(event.target.value)}
          />
          <small>{t('Upper or lower case and dashes do not matter.')}</small>
        </label>
        <button className="button light" disabled={busy || !code.trim()}>
          {busy ? t('Joining …') : t('Join')}
        </button>
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        <p className="web-join-note">
          {t(
            'Projects come from the master and are only read here. Your loops and settings stay in this browser.',
          )}
        </p>
      </form>
    </main>
  );
}
