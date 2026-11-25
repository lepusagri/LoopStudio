import { FolderOpen, LoaderCircle } from 'lucide-react';
import { t } from './i18n';

/** Blocks the studio while a project is being saved, opened or created. */
export function ProjectBusyOverlay({ message }: { message: string }) {
  return (
    <div className="project-operation">
      <section role="status" aria-live="polite">
        <LoaderCircle size={28} className="spinner" />
        <h2>{t('Preparing your project.')}</h2>
        <p>{message}</p>
      </section>
    </div>
  );
}

/** Shown while a file is dragged over the studio. */
export function DropOverlay() {
  return (
    <div className="drop-overlay">
      <FolderOpen size={42} />
      <h2>{t('Your music. Your tempo.')}</h2>
      <p>{t('Drop audio, video, MIDI or Guitar Pro here')}</p>
    </div>
  );
}
