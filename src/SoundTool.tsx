import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Plus, Power, Trash2, Upload } from 'lucide-react';
import {
  ROLES,
  deletePreset,
  importToLibrary,
  capoHint,
  isLibraryFile,
  nativeText,
  newLink,
  pitchSummary,
  previewChain,
  removeFromLibrary,
  roleName,
  saveRoleInputs,
  savePreset,
  shiftLabel,
  useFx,
  type BuiltinInfo,
  type ChainSpec,
  type LibraryItem,
  type LibraryKind,
  type LinkSpec,
  type ParamInfo,
  type Preset,
  type Role,
} from './sound';
import { inputName } from './nativeAudio';
import { mobileApp } from './platform';
import { pickAndStage } from './stageMedia';
import { t } from './i18n';

const empty: ChainSpec = { links: [], levelDb: 0 };
const kindOfSlot = (slot: string): LibraryKind => (slot === 'model' ? 'model' : 'ir');

function formatValue(param: ParamInfo, value: number): string {
  const rounded =
    Math.abs(value) >= 10 || param.unit === '%' ? Math.round(value) : Math.round(value * 10) / 10;
  const sign = param.unit === 'dB' && rounded > 0 ? '+' : '';
  return `${sign}${String(rounded).replace('-', '−')}${param.unit ? ` ${param.unit}` : ''}`;
}

/** Category of a built-in effect: its label in the signal path and the colour of its stripe. */
function category(kind: string): { label: string; color: string } {
  switch (kind) {
    case 'gate':
    case 'compressor':
      return { label: t('Dynamics'), color: '#8c96a6' };
    case 'nam':
      return { label: t('Amp'), color: '#f5a524' };
    case 'cabinet':
      return { label: t('Cabinet'), color: '#c9a46b' };
    case 'eq':
      return { label: t('EQ'), color: '#4cc9f0' };
    case 'reverb':
      return { label: t('Reverb'), color: '#a78bfa' };
    case 'pitch':
      return { label: t('Pitch'), color: '#f472b6' };
    default:
      return { label: t('Effect'), color: '#8c96a6' };
  }
}

/**
 * The Sound page: builds the chains for guitar and vocals as a signal path and saves them as
 * presets. While it is open, the chain shown is what the practice room hears for that role.
 * `view` shows the chain or the library of amp models and impulse responses.
 */
export function SoundTool({ active, view }: { active: boolean; view: 'chains' | 'library' }) {
  const fx = useFx();
  const [role, setRole] = useState<Role>('guitar');
  const [presetId, setPresetId] = useState<Partial<Record<Role, string>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<Role, ChainSpec>>>({});
  const [naming, setNaming] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const presets = fx.presets.filter((preset) => preset.role === role);
  const preset = presets.find((p) => p.id === presetId[role]) ?? null;
  const chain = drafts[role] ?? preset?.chain ?? empty;
  const dirty = !!drafts[role];

  // The practice room hears the chain being edited while this page is open.
  useEffect(() => {
    if (!active) return;
    for (const r of ROLES) previewChain(r, drafts[r] ?? null);
    return () => ROLES.forEach((r) => previewChain(r, null));
  }, [active, drafts]);

  const change = (next: ChainSpec) => setDrafts((old) => ({ ...old, [role]: next }));
  const changeLink = (index: number, patch: Partial<LinkSpec>) =>
    change({ ...chain, links: chain.links.map((link, i) => (i === index ? { ...link, ...patch } : link)) });
  const moveTo = (from: number, to: number) => {
    if (from === to) return;
    const links = [...chain.links];
    const [link] = links.splice(from, 1);
    links.splice(to, 0, link);
    change({ ...chain, links });
    setSelected(to);
  };
  const move = (index: number, by: number) => moveTo(index, index + by);
  const chosen = Math.min(selected, Math.max(0, chain.links.length - 1));

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const save = (name: string, id: string) =>
    run(async () => {
      const saved = await savePreset({ id, name, role, chain });
      setPresetId((old) => ({ ...old, [role]: saved.id }));
      setDrafts((old) => ({ ...old, [role]: undefined }));
      setNaming(null);
    });
  const remove = (target: Preset) =>
    run(async () => {
      await deletePreset(target.id);
      setDrafts((old) => ({ ...old, [role]: undefined }));
    });
  /** A file for the library: the system dialog, on Android the web view's chooser. */
  async function pickLibraryFile(kind: LibraryKind): Promise<{ path: string; name?: string } | null> {
    if (mobileApp) return pickAndStage(kind === 'ir' ? '.wav,audio/wav,audio/x-wav' : '');
    const path = await open({
      multiple: false,
      filters: [
        kind === 'model'
          ? { name: t('Amp model'), extensions: ['nam'] }
          : { name: t('Impulse response'), extensions: ['wav'] },
      ],
    });
    return typeof path === 'string' ? { path } : null;
  }
  const chooseFile = (index: number, slot: string, kind: LibraryKind) =>
    run(async () => {
      const picked = await pickLibraryFile(kind);
      if (!picked) return;
      const item = await importToLibrary(picked.path, kind, picked.name);
      changeLink(index, { files: { ...chain.links[index].files, [slot]: item.file } });
    });
  const importOnly = (kind: LibraryKind) =>
    run(async () => {
      const picked = await pickLibraryFile(kind);
      if (picked) await importToLibrary(picked.path, kind, picked.name);
    });

  const recorded = fx.settings?.inputs ?? [0];
  const inputLabel = (channel: number) =>
    fx.settings
      ? inputName(fx.settings, channel, t('Input {number}', { number: channel + 1 }))
      : t('Input {number}', { number: channel + 1 });
  const byKind = useMemo(
    () => ({
      model: fx.library.filter((item) => item.kind === 'model'),
      ir: fx.library.filter((item) => item.kind === 'ir'),
    }),
    [fx.library],
  );

  const presetIndex = preset ? presets.indexOf(preset) : -1;
  const choosePreset = (id: string | undefined) => {
    setPresetId((old) => ({ ...old, [role]: id }));
    setDrafts((old) => ({ ...old, [role]: undefined }));
    setNaming(null);
    setSelected(0);
  };
  const stepPreset = (by: number) => {
    if (!presets.length) return;
    const next = presetIndex < 0 ? (by > 0 ? 0 : presets.length - 1) : presetIndex + by;
    choosePreset(presets[(next + presets.length) % presets.length].id);
  };
  const libraryName = (link: LinkSpec) => {
    if (link.kind === 'pitch') return pitchSummary(link.params);
    const path = link.files?.model ?? link.files?.ir;
    return path ? (fx.library.find((item) => isLibraryFile(item, path))?.name ?? t('Missing file')) : '';
  };

  if (view === 'library')
    return (
      <div className="sound-tool">
        {error && (
          <p className="sound-error" role="alert">
            {error}
          </p>
        )}
        {(['model', 'ir'] as const).map((kind) => (
          <section
            key={kind}
            className="instrument-card sound-library"
            aria-label={kind === 'model' ? t('Amp models') : t('Impulse responses')}
          >
            <div className="sound-library-head">
              <strong>{kind === 'model' ? t('Amp models') : t('Impulse responses')}</strong>
              <small>
                {kind === 'model' ? t('NAM captures (.nam, A1 and A2)') : t('Impulse responses as .wav')}
              </small>
              <button className="button subtle small" disabled={busy} onClick={() => void importOnly(kind)}>
                <Upload size={13} />{' '}
                {kind === 'model' ? t('Import amp model…') : t('Import impulse response…')}
              </button>
            </div>
            {byKind[kind].length === 0 ? (
              <small className="muted">{t('No files yet.')}</small>
            ) : (
              <ul>
                {byKind[kind].map((item) => (
                  <li key={item.id}>
                    <strong>{item.name}</strong>
                    <small>{item.detail}</small>
                    <button
                      className="icon-button"
                      disabled={busy}
                      aria-label={t('Remove “{name}” from the library', { name: item.name })}
                      title={t('Remove “{name}” from the library', { name: item.name })}
                      onClick={() => void run(() => removeFromLibrary(item.id))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
        <p className="sound-note">
          {t('Amp models and impulse responses are kept in the app; presets point to them.')}
        </p>
      </div>
    );

  const link = chain.links[chosen];
  return (
    <div className="sound-tool">
      <section className="fx-rack" aria-label={t('Chain')}>
        <div className="fx-rack-head">
          <div role="tablist" aria-label={t('Chain')} className="sound-tabs">
            {ROLES.map((r) => (
              <button
                key={r}
                role="tab"
                aria-selected={r === role}
                className={r === role ? 'active' : ''}
                onClick={() => {
                  setRole(r);
                  setNaming(null);
                  setSelected(0);
                }}
              >
                {roleName(r)}
                {drafts[r] ? ' •' : ''}
              </button>
            ))}
          </div>
          <div className="fx-preset">
            <button
              className="icon-button"
              disabled={!presets.length}
              aria-label={t('Previous preset')}
              title={t('Previous preset')}
              onClick={() => stepPreset(-1)}
            >
              <ChevronLeft size={16} />
            </button>
            <label>
              <small>{t('Preset')}</small>
              <select
                value={preset?.id ?? ''}
                onChange={(event) => choosePreset(event.target.value || undefined)}
              >
                <option value="">{t('New chain')}</option>
                {presets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {dirty && (
              <span className="fx-dirty" title={t('Unsaved changes')} aria-label={t('Unsaved changes')} />
            )}
            <button
              className="icon-button"
              disabled={!presets.length}
              aria-label={t('Next preset')}
              title={t('Next preset')}
              onClick={() => stepPreset(1)}
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <label className="sound-inline">
            <span>{t('Input')}</span>
            <select
              value={fx.inputs[role] ?? ''}
              onChange={(event) =>
                saveRoleInputs({
                  ...fx.inputs,
                  [role]: event.target.value === '' ? null : Number(event.target.value),
                })
              }
            >
              <option value="">{t('None')}</option>
              {[...new Set([...recorded, fx.inputs[role] ?? recorded[0]])].map((channel) => (
                <option key={channel} value={channel}>
                  {inputLabel(channel)}
                </option>
              ))}
            </select>
          </label>
          <div className="fx-rack-actions">
            {naming === null ? (
              <>
                <button
                  className="button light"
                  disabled={busy || (!!preset && !dirty)}
                  onClick={() => (preset ? void save(preset.name, preset.id) : setNaming(''))}
                >
                  {t('Save')}
                </button>
                <button
                  className="button subtle"
                  disabled={busy}
                  onClick={() => setNaming(preset ? `${preset.name} 2` : '')}
                >
                  {t('Save as…')}
                </button>
                {dirty && (
                  <button
                    className="button subtle"
                    disabled={busy}
                    onClick={() => setDrafts((old) => ({ ...old, [role]: undefined }))}
                  >
                    {t('Discard changes')}
                  </button>
                )}
                {preset && (
                  <button
                    className="icon-button"
                    disabled={busy}
                    aria-label={t('Delete preset “{name}”', { name: preset.name })}
                    title={t('Delete preset “{name}”', { name: preset.name })}
                    onClick={() => void remove(preset)}
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </>
            ) : (
              <form
                className="sound-inline"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (naming.trim()) void save(naming, '');
                }}
              >
                <input
                  autoFocus
                  aria-label={t('Preset name')}
                  placeholder={t('Preset name')}
                  value={naming}
                  maxLength={100}
                  onChange={(event) => setNaming(event.target.value)}
                />
                <button className="button light" type="submit" disabled={busy || !naming.trim()}>
                  {t('Save')}
                </button>
                <button className="button subtle" type="button" onClick={() => setNaming(null)}>
                  {t('Cancel')}
                </button>
              </form>
            )}
          </div>
        </div>

        <SignalPath
          links={chain.links}
          infos={fx.infos}
          selected={chosen}
          detail={libraryName}
          onSelect={setSelected}
          onToggle={(index) => changeLink(index, { bypass: !chain.links[index].bypass })}
          onMove={moveTo}
          adding={adding !== null}
          onAdd={() => setAdding(adding === null ? '' : null)}
          levelDb={chain.levelDb ?? 0}
          onLevel={(levelDb) => change({ ...chain, levelDb })}
        />

        {adding !== null && (
          <div className="sound-add">
            <select
              autoFocus
              value={adding}
              onChange={(event) => setAdding(event.target.value)}
              aria-label={t('Effect to add')}
            >
              <option value="">{t('Choose an effect…')}</option>
              {fx.infos.map((info) => (
                <option key={info.kind} value={info.kind}>
                  {category(info.kind).label} · {nativeText(info.name)}
                </option>
              ))}
            </select>
            <button
              className="button light"
              disabled={!adding || chain.links.length >= 32}
              onClick={() => {
                const info = fx.infos.find((i) => i.kind === adding);
                if (info) {
                  change({ ...chain, links: [...chain.links, newLink(info)] });
                  setSelected(chain.links.length);
                }
                setAdding(null);
              }}
            >
              <Plus size={14} /> {t('Add effect')}
            </button>
            <button className="button subtle" onClick={() => setAdding(null)}>
              {t('Cancel')}
            </button>
          </div>
        )}

        {link ? (
          <LinkEditor
            key={`${role}-${chosen}`}
            index={chosen}
            link={link}
            info={fx.infos.find((i) => i.kind === link.kind)}
            last={chosen === chain.links.length - 1}
            library={byKind}
            busy={busy}
            onChange={(patch) => changeLink(chosen, patch)}
            onMove={(by) => move(chosen, by)}
            onRemove={() => {
              change({ ...chain, links: chain.links.filter((_, i) => i !== chosen) });
              setSelected(Math.max(0, chosen - 1));
            }}
            onChooseFile={(slot) => void chooseFile(chosen, slot, kindOfSlot(slot))}
          />
        ) : (
          <p className="fx-empty">{t('Add effects with “+”, then save the chain as a preset.')}</p>
        )}
      </section>

      <p className="sound-note">
        {dirty
          ? t('Unsaved: the practice room hears this chain while the page is open.')
          : preset
            ? t('The practice room uses this preset where a loop chooses it.')
            : t('Add effects, then save the chain as a preset.')}{' '}
        {t('Drag blocks to change the order. Switched-off blocks cost no processing time.')}
      </p>
      {error && (
        <p className="sound-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The chain from input to output as blocks; a block is chosen with a click and moved by dragging. */
function SignalPath({
  links,
  infos,
  selected,
  detail,
  onSelect,
  onToggle,
  onMove,
  adding,
  onAdd,
  levelDb,
  onLevel,
}: {
  links: LinkSpec[];
  infos: BuiltinInfo[];
  selected: number;
  detail: (link: LinkSpec) => string;
  onSelect: (index: number) => void;
  onToggle: (index: number) => void;
  onMove: (from: number, to: number) => void;
  adding: boolean;
  onAdd: () => void;
  levelDb: number;
  onLevel: (levelDb: number) => void;
}) {
  const blocks = useRef<(HTMLDivElement | null)[]>([]);
  const drag = useRef<{ index: number; x: number; moved: boolean } | null>(null);
  const [target, setTarget] = useState<{ from: number; to: number } | null>(null);
  const slotAt = (x: number) => {
    let to = 0;
    blocks.current.forEach((block, i) => {
      if (!block) return;
      const box = block.getBoundingClientRect();
      if (x > box.left + box.width / 2) to = i + 1;
    });
    return to;
  };
  const down = (event: PointerEvent<HTMLDivElement>, index: number) => {
    if ((event.target as HTMLElement).closest('.fx-led')) return;
    drag.current = { index, x: event.clientX, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (!d.moved && Math.abs(event.clientX - d.x) < 8) return;
    d.moved = true;
    const slot = slotAt(event.clientX);
    setTarget({ from: d.index, to: slot > d.index ? slot - 1 : slot });
  };
  const up = (index: number) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved && target) onMove(target.from, target.to);
    else onSelect(index);
    setTarget(null);
  };
  return (
    <div className="fx-path">
      <span className="fx-node">IN</span>
      {links.map((link, index) => {
        const info = infos.find((i) => i.kind === link.kind);
        const cat = category(link.kind);
        const on = !link.bypass;
        const name = nativeText(info?.name ?? link.kind);
        const classes = ['fx-block'];
        if (index === selected) classes.push('selected');
        if (!on) classes.push('off');
        if (target?.from === index) classes.push('dragging');
        if (target && target.to === index && target.from !== index) classes.push('drop-here');
        return (
          <div key={index} className="fx-slot">
            <span className="fx-wire" />
            <div
              ref={(element) => {
                blocks.current[index] = element;
              }}
              className={classes.join(' ')}
              role="button"
              tabIndex={0}
              aria-pressed={index === selected}
              aria-label={`${index + 1}. ${name}${on ? '' : ` (${t('off')})`}`}
              style={{ ['--fx-color' as string]: cat.color }}
              onPointerDown={(event) => down(event, index)}
              onPointerMove={moveDrag}
              onPointerUp={() => up(index)}
              onPointerCancel={() => {
                drag.current = null;
                setTarget(null);
              }}
              onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  onSelect(index);
                }
              }}
            >
              <span className="fx-stripe" />
              <small>{cat.label}</small>
              <strong>{name}</strong>
              <span className="fx-detail">{detail(link)}</span>
              <button
                className={on ? 'fx-led on' : 'fx-led'}
                role="switch"
                aria-checked={on}
                aria-label={t('{name} on', { name })}
                title={on ? t('Switch off') : t('Switch on')}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggle(index);
                }}
              >
                <Power size={12} />
              </button>
            </div>
          </div>
        );
      })}
      <span className="fx-wire" />
      <button
        className={adding ? 'fx-add active' : 'fx-add'}
        aria-label={t('Add effect')}
        title={t('Add effect')}
        onClick={onAdd}
      >
        <Plus size={18} />
      </button>
      <span className="fx-wire" />
      <label className="fx-node fx-out">
        OUT
        <input
          type="number"
          step={0.5}
          min={-60}
          max={24}
          aria-label={t('Level')}
          title={t('Level')}
          value={levelDb}
          onChange={(event) => onLevel(Number(event.target.value) || 0)}
        />
        <small>dB</small>
      </label>
    </div>
  );
}

/** A rotary control: drag up/down or use the wheel, double-click for the default. */
function Knob({
  param,
  value,
  onChange,
}: {
  param: ParamInfo;
  value: number;
  onChange: (value: number) => void;
}) {
  const span = param.max - param.min;
  const step = span > 50 ? 1 : span > 5 ? 0.1 : 0.01;
  const clamp = (v: number) => Math.min(param.max, Math.max(param.min, Math.round(v / step) * step));
  const start = useRef<{ y: number; value: number } | null>(null);
  const share = span > 0 ? (value - param.min) / span : 0;
  const angle = -135 + share * 270;
  const point = (deg: number, r: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return `${28 + r * Math.cos(rad)} ${28 + r * Math.sin(rad)}`;
  };
  const arc = (from: number, to: number) =>
    `M ${point(from, 22)} A 22 22 0 ${to - from > 180 ? 1 : 0} 1 ${point(to, 22)}`;
  const name = nativeText(param.name);
  return (
    <div className="fx-knob">
      <div
        className="fx-knob-dial"
        role="slider"
        tabIndex={0}
        aria-label={name}
        aria-valuemin={param.min}
        aria-valuemax={param.max}
        aria-valuenow={value}
        aria-valuetext={formatValue(param, value)}
        onPointerDown={(event) => {
          start.current = { y: event.clientY, value };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (!start.current) return;
          const fine = event.shiftKey ? 0.2 : 1;
          onChange(clamp(start.current.value + ((start.current.y - event.clientY) / 160) * span * fine));
        }}
        onPointerUp={() => {
          start.current = null;
        }}
        onPointerCancel={() => {
          start.current = null;
        }}
        onDoubleClick={() => onChange(param.default)}
        onWheel={(event) => onChange(clamp(value - Math.sign(event.deltaY) * span * 0.02))}
        onKeyDown={(event) => {
          const by =
            event.key === 'ArrowUp' || event.key === 'ArrowRight'
              ? 0.01
              : event.key === 'ArrowDown' || event.key === 'ArrowLeft'
                ? -0.01
                : event.key === 'PageUp'
                  ? 0.1
                  : event.key === 'PageDown'
                    ? -0.1
                    : 0;
          if (by) {
            event.preventDefault();
            onChange(clamp(value + by * span));
          } else if (event.key === 'Home') onChange(param.min);
          else if (event.key === 'End') onChange(param.max);
        }}
      >
        <svg viewBox="0 0 56 56" aria-hidden="true">
          <path className="fx-knob-track" d={arc(-135, 135)} />
          {share > 0.001 && <path className="fx-knob-value" d={arc(-135, angle)} />}
          <line
            className="fx-knob-needle"
            x1="28"
            y1="28"
            x2={point(angle, 15).split(' ')[0]}
            y2={point(angle, 15).split(' ')[1]}
          />
        </svg>
      </div>
      <span>{name}</span>
      <output>{formatValue(param, value)}</output>
    </div>
  );
}

/** Settings of the chosen block: files, knobs and switches. */
function LinkEditor({
  index,
  link,
  info,
  last,
  library,
  busy,
  onChange,
  onMove,
  onRemove,
  onChooseFile,
}: {
  index: number;
  link: LinkSpec;
  info: BuiltinInfo | undefined;
  last: boolean;
  library: Record<LibraryKind, LibraryItem[]>;
  busy: boolean;
  onChange: (patch: Partial<LinkSpec>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
  onChooseFile: (slot: string) => void;
}) {
  const on = !link.bypass;
  const name = nativeText(info?.name ?? link.kind);
  const cat = category(link.kind);
  const value = (param: ParamInfo) => link.params?.[param.id] ?? param.default;
  const setParam = (id: string, v: number) => onChange({ params: { ...link.params, [id]: v } });
  const knobs = info?.params.filter(
    (param) =>
      !(link.kind === 'nam' && param.id === 'size') &&
      !(link.kind === 'pitch' && param.id === 'semitones') &&
      !(param.min === 0 && param.max === 1 && !param.unit),
  );
  return (
    <section
      className={on ? 'fx-editor' : 'fx-editor off'}
      aria-label={name}
      style={{ ['--fx-color' as string]: cat.color }}
    >
      <div className="fx-editor-head">
        <span className="fx-swatch" />
        <strong>{name}</strong>
        <small>
          {index + 1} · {cat.label}
        </small>
        <button className="button subtle" onClick={() => onChange({ bypass: on })}>
          <Power size={14} /> {on ? t('Switch off') : t('Switch on')}
        </button>
        <button
          className="icon-button"
          disabled={index === 0}
          aria-label={t('Move earlier')}
          title={t('Move earlier')}
          onClick={() => onMove(-1)}
        >
          <ArrowLeft size={14} />
        </button>
        <button
          className="icon-button"
          disabled={last}
          aria-label={t('Move later')}
          title={t('Move later')}
          onClick={() => onMove(1)}
        >
          <ArrowRight size={14} />
        </button>
        <button
          className="icon-button"
          aria-label={t('Remove {name}', { name })}
          title={t('Remove {name}', { name })}
          onClick={onRemove}
        >
          <Trash2 size={14} />
        </button>
      </div>
      {!info && <small className="sound-error">{t('Unknown effect')}</small>}
      {info?.files.map((slot) => {
        const kind = kindOfSlot(slot.id);
        const path = link.files?.[slot.id];
        const item = library[kind].find((i) => isLibraryFile(i, path));
        return (
          <div key={slot.id} className="sound-file">
            <select
              aria-label={nativeText(slot.name)}
              value={item?.file ?? path ?? ''}
              onChange={(event) =>
                onChange({
                  files: event.target.value
                    ? { ...link.files, [slot.id]: event.target.value }
                    : Object.fromEntries(Object.entries(link.files ?? {}).filter(([k]) => k !== slot.id)),
                })
              }
            >
              <option value="">{kind === 'model' ? t('No amp model') : t('No impulse response')}</option>
              {path && !item && <option value={path}>{t('Missing file')}</option>}
              {library[kind].map((i) => (
                <option key={i.id} value={i.file}>
                  {i.name}
                </option>
              ))}
            </select>
            <small>{item?.detail ?? ''}</small>
            <button className="button subtle small" disabled={busy} onClick={() => onChooseFile(slot.id)}>
              <Upload size={13} /> {t('Choose file…')}
            </button>
          </div>
        );
      })}
      <div className="fx-switches">
        {info?.params.map((param) => {
          const v = value(param);
          if (link.kind === 'nam' && param.id === 'size')
            return (
              <div
                key={param.id}
                className="sound-segments"
                role="radiogroup"
                aria-label={nativeText(param.name)}
              >
                {[
                  [t('Lite'), 0],
                  [t('Full'), 100],
                ].map(([label, target]) => (
                  <button
                    key={label}
                    role="radio"
                    aria-checked={v >= 50 === (target === 100)}
                    className={v >= 50 === (target === 100) ? 'active' : ''}
                    onClick={() => setParam(param.id, target as number)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
          if (link.kind === 'pitch' && param.id === 'mode')
            return (
              <div key={param.id} className="sound-segments" role="radiogroup" aria-label={t('Mode')}>
                {[
                  [t('Single notes'), 0, t('Finds the note first: very little latency, firm attack.')],
                  [t('Chords'), 1, t('Moves every frequency: works with chords, about 20 ms latency.')],
                ].map(([label, target, hint]) => (
                  <button
                    key={label}
                    role="radio"
                    title={hint as string}
                    aria-checked={v >= 0.5 === (target === 1)}
                    className={v >= 0.5 === (target === 1) ? 'active' : ''}
                    onClick={() => setParam(param.id, target as number)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            );
          if (link.kind === 'pitch' && param.id === 'semitones')
            return (
              <div key={param.id} className="pitch-shift">
                <div className="pitch-stepper">
                  <button
                    aria-label={t('One semitone down')}
                    disabled={v <= param.min}
                    onClick={() => setParam(param.id, Math.max(param.min, Math.round(v) - 1))}
                  >
                    −
                  </button>
                  <output>{shiftLabel(v)}</output>
                  <button
                    aria-label={t('One semitone up')}
                    disabled={v >= param.max}
                    onClick={() => setParam(param.id, Math.min(param.max, Math.round(v) + 1))}
                  >
                    +
                  </button>
                </div>
                <small>{capoHint(v)}</small>
              </div>
            );
          if (param.min === 0 && param.max === 1 && !param.unit)
            return (
              <label key={param.id} className="sound-check">
                <input
                  type="checkbox"
                  checked={v >= 0.5}
                  onChange={(event) => setParam(param.id, event.target.checked ? 1 : 0)}
                />
                {nativeText(param.name)}
              </label>
            );
          return null;
        })}
      </div>
      {!!knobs?.length && (
        <div className="fx-knobs">
          {knobs.map((param) => (
            <Knob key={param.id} param={param} value={value(param)} onChange={(v) => setParam(param.id, v)} />
          ))}
        </div>
      )}
    </section>
  );
}
