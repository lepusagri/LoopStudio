import { ChevronLeft } from 'lucide-react';

/** The way back to the open song from a page opened out of it (phone: the "More" menu). */
export type BackToSong = { label: string; onBack: () => void };

export function BackToSongButton({ back }: { back?: BackToSong }) {
  if (!back) return null;
  return (
    <button className="phone-back back-to-song" onClick={back.onBack}>
      <ChevronLeft size={20} aria-hidden="true" />
      <span>{back.label}</span>
    </button>
  );
}
