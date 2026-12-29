import { useRef, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { FileAudio, Server } from 'lucide-react';
import { Sheet } from './ActionMenu';
import { JellyfinDialog, type JellyfinFetched } from './JellyfinDialog';
import { MEDIA_EXTENSIONS } from './mediaTypes';
import { mediaFileName, type RecentProject } from './projects';
import { fileAccept, mobileApp } from './platform';
import { stageMedia } from './stageMedia';
import { t } from './i18n';

/** Another recording for a project: where it is and the name it gets there. */
export type NewRecording = {
  source: string;
  name: string;
  mediaName?: string;
  /** Key of the Jellyfin song, for its picture. */
  jellyfinKey?: string;
};

/** Chooses another recording for a project and says before what stays and what goes. */
export function ReplaceRecording({
  project,
  onReplace,
  onClose,
}: {
  project: RecentProject;
  onReplace: (recording: NewRecording) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<NewRecording | null>(null);
  const [staging, setStaging] = useState(false);
  const [jellyfin, setJellyfin] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  async function choose() {
    setError('');
    if (mobileApp) {
      input.current?.click();
      return;
    }
    try {
      const path = await open({
        multiple: false,
        filters: [{ name: 'Audio / Video', extensions: MEDIA_EXTENSIONS }],
      });
      if (typeof path === 'string') setChosen({ source: path, name: path.split(/[\\/]/).pop()! });
    } catch (e) {
      setError(String(e));
    }
  }
  /** Phones and tablets: the web view hands over the file, a copy is staged for the project. */
  async function stage(file: File) {
    if (file.size > 512 * 1024 * 1024) {
      setError(t('On Android, recordings up to 512 MB can be used for projects.'));
      return;
    }
    setStaging(true);
    try {
      const name = mediaFileName(file.name, file.name);
      setChosen({ source: await stageMedia(file), name, mediaName: name });
    } catch (e) {
      setError(String(e));
    } finally {
      setStaging(false);
    }
  }
  function fromJellyfin(media: JellyfinFetched) {
    setJellyfin(false);
    setError('');
    const name = mediaFileName(media.name, media.path);
    setChosen({ source: media.path, name, mediaName: name, jellyfinKey: media.key });
  }

  if (jellyfin)
    return (
      <JellyfinDialog
        title={t('Recording from Jellyfin')}
        onOpen={fromJellyfin}
        onClose={() => setJellyfin(false)}
      />
    );
  return (
    <Sheet title={t('Replace recording')} onClose={onClose}>
      <div className="replace-recording">
        <p>{t('Until now: {name}', { name: project.mediaName })}</p>
        {chosen ? (
          <div className="replace-chosen">
            {chosen.jellyfinKey ? <Server size={20} /> : <FileAudio size={20} />}
            <span>{chosen.name}</span>
            <button className="button subtle" onClick={() => setChosen(null)}>
              {t('Change')}
            </button>
          </div>
        ) : (
          <div className="replace-row">
            <button className="button subtle" disabled={staging} onClick={() => void choose()}>
              <FileAudio size={18} /> {staging ? t('Preparing the recording …') : t('Choose file')}
            </button>
            <button className="button subtle" disabled={staging} onClick={() => setJellyfin(true)}>
              <Server size={18} /> Jellyfin
            </button>
          </div>
        )}
        {error && (
          <p className="analysis-error" role="alert">
            {error}
          </p>
        )}
        <dl>
          <dt className="goes">{t('Goes')}</dt>
          <dd>{t('Loops, takes, separated tracks and the fine tuning')}</dd>
          <dt className="stays">{t('Stays')}</dt>
          <dd>{t('Name, lyrics, notes, tempo and sound')}</dd>
        </dl>
        <small>{t('You can bring back the recording you have now, with everything.')}</small>
        <div className="replace-row">
          <button className="button subtle" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button
            className="button light"
            disabled={!chosen || staging}
            onClick={() => chosen && onReplace(chosen)}
          >
            {t('Replace')}
          </button>
        </div>
        <input
          ref={input}
          type="file"
          hidden
          accept={fileAccept('audio/*,video/*')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void stage(file);
          }}
        />
      </div>
    </Sheet>
  );
}
