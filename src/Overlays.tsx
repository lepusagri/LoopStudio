import { FolderOpen, LoaderCircle } from 'lucide-react';

/** Blocks the studio while a project is being saved, opened or created. */
export function ProjectBusyOverlay({ message }: { message: string }) {
  return (
    <div className="project-operation">
      <section role="status" aria-live="polite">
        <LoaderCircle size={28} className="spinner" />
        <h2>Dein Projekt wird vorbereitet.</h2>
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
      <h2>Deine Musik. Dein Tempo.</h2>
      <p>Audio, Video, MIDI oder Guitar Pro hier ablegen</p>
    </div>
  );
}
