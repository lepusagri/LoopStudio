import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ChevronLeft,
  Circle,
  Expand,
  House,
  Lock,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Pencil,
  Repeat2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { formatTime, type Loop } from './music';
import { t } from './i18n';

/**
 * Phone layout: a screen whose shorter side is at most this wide (CSS px). Tablets and
 * computers keep their layout; an iPad only gets the phone layout in a narrow split view.
 */
const PHONE_SIDE = 520;

function measure() {
  if (typeof window === 'undefined') return { phone: false, landscape: false };
  const width = window.innerWidth,
    height = window.innerHeight;
  const phone = Math.min(width, height) <= PHONE_SIDE;
  return { phone, landscape: phone && width > height };
}

/** Whether the app runs on a phone-sized screen, and whether it is held sideways. */
export function usePhoneLayout(): { phone: boolean; landscape: boolean } {
  const [layout, setLayout] = useState(measure);
  useEffect(() => {
    const update = () =>
      setLayout((previous) => {
        const next = measure();
        return next.phone === previous.phone && next.landscape === previous.landscape ? previous : next;
      });
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);
  return layout;
}

/**
 * Lets a bottom sheet be pulled down with a finger: it follows the finger and closes once it
 * was pulled far or fast enough, otherwise it springs back. Starts only where nothing else
 * wants the gesture (sliders, inputs, a list that is scrolled down, sideways swipes).
 * Returns the ref for the sheet; `open` re-attaches the listeners whenever it appears.
 */
export function useSwipeToClose<T extends HTMLElement>(open: boolean, onClose: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const sheet = ref.current;
    if (!open || !sheet) return;
    const backdrop =
      sheet.previousElementSibling instanceof HTMLElement &&
      sheet.previousElementSibling.classList.contains('sheet-backdrop')
        ? sheet.previousElementSibling
        : null;
    let start: { x: number; y: number; at: number } | null = null;
    let dragging = false;
    let offset = 0;
    const place = (y: number, animate: boolean) => {
      sheet.style.transition = animate ? 'transform 180ms ease-out' : 'none';
      sheet.style.transform = y > 0 ? `translateY(${y}px)` : '';
      if (backdrop) {
        backdrop.style.transition = animate ? 'opacity 180ms ease-out' : 'none';
        backdrop.style.opacity = y > 0 ? String(Math.max(0, 1 - y / sheet.offsetHeight)) : '';
      }
    };
    const down = (event: TouchEvent) => {
      start = null;
      dragging = false;
      if (event.touches.length !== 1) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, select, textarea, [role="slider"]')) return;
      const list = target?.closest('.sheet-body, .phone-menu-list');
      if (list && list.scrollTop > 0) return;
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY, at: performance.now() };
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (!dragging) {
        if (Math.abs(dx) > 4 && Math.abs(dx) > Math.abs(dy)) {
          start = null;
          return;
        }
        if (dy < -4) {
          start = null;
          return;
        }
        if (dy <= 0) return;
        // Downwards at the top of the list: the page would only bounce, so the sheet takes it.
        event.preventDefault();
        if (dy < 6) return;
        dragging = true;
      }
      event.preventDefault();
      offset = Math.max(0, dy);
      place(offset, false);
    };
    const up = () => {
      if (!start || !dragging) {
        start = null;
        return;
      }
      const speed = offset / Math.max(1, performance.now() - start.at);
      start = null;
      dragging = false;
      if (offset > Math.min(120, sheet.offsetHeight * 0.3) || (speed > 0.5 && offset > 30)) {
        place(sheet.offsetHeight, true);
        window.setTimeout(() => close.current(), 170);
      } else {
        place(0, true);
      }
    };
    sheet.addEventListener('touchstart', down, { passive: true });
    sheet.addEventListener('touchmove', move, { passive: false });
    sheet.addEventListener('touchend', up);
    sheet.addEventListener('touchcancel', up);
    return () => {
      sheet.removeEventListener('touchstart', down);
      sheet.removeEventListener('touchmove', move);
      sheet.removeEventListener('touchend', up);
      sheet.removeEventListener('touchcancel', up);
    };
  }, [open]);
  return ref;
}

/** The practice view's top bar on a phone: back, title, full screen and more. */
export function PhoneHeader(props: {
  title: string;
  meta: string;
  /** The project is locked: a small lock beside its name. */
  locked?: boolean;
  onBack: () => void;
  /** A word beside the back arrow (preparing: back to practising); none: the arrow alone. */
  backLabel?: string;
  onFullScreen?: () => void;
  onMenu: () => void;
  extra?: ReactNode;
}) {
  return (
    <header className="phone-header">
      {props.backLabel ? (
        <button className="phone-back" onClick={props.onBack}>
          <ChevronLeft size={20} aria-hidden="true" />
          {props.backLabel}
        </button>
      ) : (
        <button
          className="phone-icon"
          aria-label={t('Back to the projects')}
          title={t('Back to the projects')}
          onClick={props.onBack}
        >
          <House size={21} />
        </button>
      )}
      <div className="phone-title">
        <strong>
          {props.title}
          {props.locked && <Lock className="lock-mark" size={14} role="img" aria-label={t('Locked')} />}
        </strong>
        <small>{props.meta}</small>
      </div>
      {props.extra}
      {props.onFullScreen && (
        <button className="phone-icon" aria-label={t('Full screen')} onClick={props.onFullScreen}>
          <Expand size={19} />
        </button>
      )}
      <button className="phone-icon" aria-label={t('More')} onClick={props.onMenu}>
        <MoreHorizontal size={20} />
      </button>
    </header>
  );
}

/**
 * Saved loops as a row of chips to swipe through, plus saving the current passage. "+ Loop" first
 * asks for a name in place of the row; an empty name gets the usual "Passage n".
 */
export function LoopChips(props: {
  loops: Loop[];
  selectedId: string | null;
  disabled?: boolean;
  onChoose: (loop: Loop) => void;
  canSave: boolean;
  onSave: (name: string) => void;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  if (naming !== null && !props.canSave) setNaming(null);
  if (naming !== null && props.canSave) {
    const save = () => {
      props.onSave(naming.trim());
      setNaming(null);
    };
    return (
      <form
        className="loop-chips loop-naming"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <input
          autoFocus
          aria-label={t('Loop name')}
          placeholder={t('Name the passage …')}
          maxLength={100}
          value={naming}
          onChange={(event) => setNaming(event.target.value)}
        />
        <button type="submit" className="phone-chip on">
          {t('Save')}
        </button>
        <button type="button" className="phone-chip" aria-label={t('Cancel')} onClick={() => setNaming(null)}>
          <X size={14} />
        </button>
      </form>
    );
  }
  if (props.loops.length === 0 && !props.canSave) return null;
  return (
    <div className="loop-chips" role="group" aria-label={t('Saved loops')}>
      {/* First, so saving stays in sight however many loops follow. */}
      {props.canSave && (
        <button className="phone-chip add" onClick={() => setNaming('')}>
          <Plus size={14} /> {t('Loop')}
        </button>
      )}
      {props.loops.map((loop) => (
        <button
          key={loop.id}
          className={`phone-chip ${loop.id === props.selectedId ? 'on' : ''}`}
          aria-pressed={loop.id === props.selectedId}
          disabled={props.disabled}
          onClick={() => props.onChoose(loop)}
        >
          {loop.name}
        </button>
      ))}
    </div>
  );
}

type DockProps = {
  playing: boolean;
  ready: boolean;
  onPlayPause: () => void;
  onBack: () => void;
  onForward: () => void;
  onA: () => void;
  onB: () => void;
  aSet: boolean;
  bSet: boolean;
  looping: boolean;
  loopValid: boolean;
  onLoop: () => void;
  speed: number;
  onPractice: () => void;
  recordable: boolean;
  recording: boolean;
  onRecord: () => void;
  onMix: () => void;
  /** Sideways: one row, for the narrow height. */
  compact?: boolean;
  /** Preparing: the transport row alone, without loop, tempo, recording and mix. */
  transportOnly?: boolean;
  /** Shown left of the buttons when sideways (time, mini waveform). */
  lead?: ReactNode;
};

/** The phone's transport, fixed at the bottom within reach of the thumbs. */
export function PhoneDock(props: DockProps) {
  const play = (
    <button
      className="phone-play"
      aria-label={props.playing ? t('Pause') : t('Play')}
      disabled={!props.ready}
      onClick={props.onPlayPause}
    >
      {props.playing ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" />}
    </button>
  );
  const marker = (label: 'A' | 'B', set: boolean, onClick: () => void) => (
    <button
      className={`phone-icon marker ${set ? 'set' : ''}`}
      aria-label={label === 'A' ? t('Set start') : t('Set end')}
      disabled={!props.ready}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const back = (
    <button className="phone-icon" aria-label={t('Back 5 seconds')} onClick={props.onBack}>
      <span className="phone-skip">
        <RotateCcw size={26} strokeWidth={1.75} />
        <b>5</b>
      </span>
    </button>
  );
  const forward = (
    <button className="phone-icon" aria-label={t('Forward 5 seconds')} onClick={props.onForward}>
      <span className="phone-skip">
        <RotateCw size={26} strokeWidth={1.75} />
        <b>5</b>
      </span>
    </button>
  );
  const loop = (
    <button
      className={`phone-tool ${props.looping ? 'on' : ''}`}
      aria-pressed={props.looping}
      disabled={!props.loopValid}
      onClick={props.onLoop}
    >
      <Repeat2 size={18} />
      <small>{props.looping ? t('Loop on') : t('Loop off')}</small>
    </button>
  );
  const tempo = (
    <button className="phone-tool" onClick={props.onPractice}>
      <strong>{Math.round(props.speed * 100)} %</strong>
      <small>{t('Tempo')}</small>
    </button>
  );
  const record = props.recordable && (
    <button
      className={`phone-tool record ${props.recording ? 'on' : ''}`}
      aria-pressed={props.recording}
      onClick={props.onRecord}
    >
      <Circle size={18} fill="currentColor" />
      <small>{props.recording ? t('Stop') : t('Record')}</small>
    </button>
  );
  const mix = (
    <button className="phone-tool" onClick={props.onMix}>
      <SlidersHorizontal size={18} />
      <small>{t('Practice & mix')}</small>
    </button>
  );
  if (props.compact)
    return (
      <nav className="phone-dock compact" aria-label={t('Playback')}>
        {props.lead}
        <span className="phone-dock-gap" />
        {marker('A', props.aSet, props.onA)}
        {back}
        {play}
        {forward}
        {marker('B', props.bSet, props.onB)}
        <span className="phone-dock-gap" />
        {loop}
        {record}
        {mix}
      </nav>
    );
  if (props.transportOnly)
    return (
      <nav className="phone-dock transport-only" aria-label={t('Playback')}>
        <div className="phone-dock-main">
          {marker('A', props.aSet, props.onA)}
          {back}
          {play}
          {forward}
          {marker('B', props.bSet, props.onB)}
        </div>
      </nav>
    );
  return (
    <nav className="phone-dock" aria-label={t('Playback')}>
      <div className="phone-dock-main">
        {marker('A', props.aSet, props.onA)}
        {back}
        {play}
        {forward}
        {marker('B', props.bSet, props.onB)}
      </div>
      <div className={`phone-dock-tools ${record ? 'four' : ''}`}>
        {loop}
        {tempo}
        {record}
        {mix}
      </div>
    </nav>
  );
}

/** Quick tempo choices for the practice sheet. */
export function TempoPresets({ speed, onSpeed }: { speed: number; onSpeed: (speed: number) => void }) {
  return (
    <div className="tempo-presets" role="group" aria-label={t('Tempo')}>
      {[0.5, 0.7, 0.85, 1].map((value) => (
        <button
          key={value}
          className={`phone-chip ${Math.abs(speed - value) < 0.005 ? 'on' : ''}`}
          aria-pressed={Math.abs(speed - value) < 0.005}
          onClick={() => onSpeed(value)}
        >
          {Math.round(value * 100)} %
        </button>
      ))}
    </div>
  );
}

export type MenuItem = {
  icon: ReactNode;
  label: string;
  hint?: string;
  onClick: () => void;
};

/** An action sheet from the bottom: groups of actions and a cancel button. */
export function PhoneMenu(props: {
  open: boolean;
  onClose: () => void;
  groups: { title?: string; items: MenuItem[] }[];
}) {
  const sheet = useSwipeToClose<HTMLDivElement>(props.open, props.onClose);
  if (!props.open) return null;
  const groups = props.groups.filter((group) => group.items.length > 0);
  return (
    <>
      <div className="sheet-backdrop" aria-hidden="true" onClick={props.onClose} />
      <div ref={sheet} className="phone-menu" role="dialog" aria-label={t('More')}>
        <div className="phone-menu-list">
          {groups.map((group, index) => (
            <div key={index} className="phone-menu-group">
              {group.title && <small className="phone-menu-title">{group.title}</small>}
              {group.items.map((item) => (
                <button
                  key={item.label}
                  onClick={() => {
                    props.onClose();
                    item.onClick();
                  }}
                >
                  <span className="phone-menu-icon">{item.icon}</span>
                  <span>
                    <strong>{item.label}</strong>
                    {item.hint && <small>{item.hint}</small>}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
        <button className="phone-menu-cancel" onClick={props.onClose}>
          {t('Cancel')}
        </button>
      </div>
    </>
  );
}

/** A narrow playback bar for preparing: back, play, forward and the time; `children` go right. */
export function PhoneMiniBar(props: {
  playing: boolean;
  ready: boolean;
  onPlayPause: () => void;
  onBack: () => void;
  onForward: () => void;
  time: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="phone-mini-bar" role="group" aria-label={t('Playback')}>
      <button className="phone-icon" aria-label={t('Back 5 seconds')} onClick={props.onBack}>
        <RotateCcw size={20} strokeWidth={1.75} />
      </button>
      <button
        className="phone-icon play"
        aria-label={props.playing ? t('Pause') : t('Play')}
        disabled={!props.ready}
        onClick={props.onPlayPause}
      >
        {props.playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
      </button>
      <button className="phone-icon" aria-label={t('Forward 5 seconds')} onClick={props.onForward}>
        <RotateCw size={20} strokeWidth={1.75} />
      </button>
      <span className="phone-mini-time">{props.time}</span>
      {props.children}
    </div>
  );
}

/**
 * The loops page on a phone: the saved loops as a list to choose, rename and delete, and saving
 * the A/B passage as a new loop (named in place).
 */
export function PhoneLoopList(props: {
  loops: Loop[];
  selectedId: string | null;
  disabled?: boolean;
  canSave: boolean;
  canDelete: (id: string) => boolean;
  summary: (loop: Loop) => string;
  onChoose: (loop: Loop) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onSave: (name: string) => void;
}) {
  const [menu, setMenu] = useState<Loop | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  if (naming !== null && !props.canSave) setNaming(null);
  const finishRename = () => {
    if (renaming && renaming.name.trim()) props.onRename(renaming.id, renaming.name.trim().slice(0, 100));
    setRenaming(null);
  };
  return (
    <section className="phone-loops" aria-label={t('Saved loops')}>
      <div className="phone-loops-head">
        <strong>{t('Loops')}</strong>
        <small>{t('Changes are saved automatically')}</small>
      </div>
      <ul>
        {props.loops.map((loop) => (
          <li key={loop.id} className={loop.id === props.selectedId ? 'selected' : ''}>
            {renaming?.id === loop.id ? (
              <form
                className="phone-loop-rename"
                onSubmit={(event) => {
                  event.preventDefault();
                  finishRename();
                }}
              >
                <input
                  autoFocus
                  aria-label={t('Loop name')}
                  maxLength={100}
                  value={renaming.name}
                  onChange={(event) => setRenaming({ id: loop.id, name: event.target.value })}
                  onBlur={finishRename}
                />
              </form>
            ) : (
              <>
                <button
                  className="phone-loop-main"
                  aria-pressed={loop.id === props.selectedId}
                  disabled={props.disabled}
                  onClick={() => props.onChoose(loop)}
                >
                  <strong>{loop.name}</strong>
                  <small>
                    {[`${formatTime(loop.start)} – ${formatTime(loop.end)}`, props.summary(loop)]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                </button>
                <button
                  className="phone-icon plain"
                  aria-label={t('Edit loop {name}', { name: loop.name })}
                  onClick={() => setMenu(loop)}
                >
                  <MoreHorizontal size={20} />
                </button>
              </>
            )}
          </li>
        ))}
        <li className="phone-loop-add">
          {naming !== null ? (
            <form
              className="loop-naming"
              onSubmit={(event) => {
                event.preventDefault();
                props.onSave(naming.trim());
                setNaming(null);
              }}
            >
              <input
                autoFocus
                aria-label={t('Loop name')}
                placeholder={t('Name the passage …')}
                maxLength={100}
                value={naming}
                onChange={(event) => setNaming(event.target.value)}
              />
              <button type="submit" className="phone-chip on">
                {t('Save')}
              </button>
              <button
                type="button"
                className="phone-chip"
                aria-label={t('Cancel')}
                onClick={() => setNaming(null)}
              >
                <X size={14} />
              </button>
            </form>
          ) : (
            <button disabled={!props.canSave} onClick={() => setNaming('')}>
              <Plus size={16} />{' '}
              {props.canSave ? t('Save passage A–B as a new loop') : t('Set A and B for a new loop')}
            </button>
          )}
        </li>
      </ul>
      <PhoneMenu
        open={menu !== null}
        onClose={() => setMenu(null)}
        groups={
          menu
            ? [
                {
                  title: menu.name,
                  items: [
                    {
                      icon: <Pencil size={22} />,
                      label: t('Rename'),
                      onClick: () => setRenaming({ id: menu.id, name: menu.name }),
                    },
                    ...(props.canDelete(menu.id)
                      ? [
                          {
                            icon: <Trash2 size={22} />,
                            label: t('Delete loop'),
                            onClick: () => props.onDelete(menu.id),
                          },
                        ]
                      : []),
                  ],
                },
              ]
            : []
        }
      />
    </section>
  );
}
