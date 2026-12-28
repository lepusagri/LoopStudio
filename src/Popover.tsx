import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';

/** Room kept between a popover and the window's edges, in px. */
const EDGE = 12;

/**
 * A small window below the button it belongs to. Stands in a positioned element together with
 * that button; closes with Escape and with a press anywhere else.
 */
export function Popover({
  label,
  className = '',
  onClose,
  children,
}: {
  label: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  // Moved sideways where it would leave the window, and scrolled to where it is too low.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const place = () => {
      element.style.translate = '';
      const { left, right } = element.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const by = right > width - EDGE ? width - EDGE - right : 0;
      element.style.translate = `${Math.max(by, EDGE - left)}px 0`;
    };
    place();
    element.scrollIntoView?.({ block: 'nearest' });
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, []);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const onDown = (event: Event) => {
      // The button beside it closes it by itself.
      if (!box.current?.parentElement?.contains(event.target as Node)) close.current();
    };
    const onKey = (event: KeyboardEvent) => {
      // A sheet opened above it hears Escape first and alone.
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close.current();
      before?.focus?.();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, []);
  return (
    <div ref={box} className={`fx-popover ${className}`.trim()} role="dialog" aria-label={label}>
      {children}
    </div>
  );
}
