import { useEffect, useMemo, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { ArrowLeft, ArrowRight, Plus, Trash2, Upload } from 'lucide-react';
import {
  ROLES,
  deletePreset,
  importToLibrary,
  nativeText,
  newLink,
  previewChain,
  removeFromLibrary,
  roleName,
  saveRoleInputs,
  savePreset,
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
import { androidPreview } from './platform';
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

/**
 * The Sound page: builds the chains for guitar and vocals and saves them as presets. While it
 * is open, the chain shown is what the practice room hears for that role.
 */
export function SoundTool({ active }: { active: boolean }) {
  const fx = useFx();
  const [role, setRole] = useState<Role>('guitar');
  const [presetId, setPresetId] = useState<Partial<Record<Role, string>>>({});
  const [drafts, setDrafts] = useState<Partial<Record<Role, ChainSpec>>>({});
  const [naming, setNaming] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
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
  const move = (index: number, by: number) => {
    const links = [...chain.links];
    const [link] = links.splice(index, 1);
    links.splice(index + by, 0, link);
    change({ ...chain, links });
  };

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
    if (androidPreview) return pickAndStage(kind === 'ir' ? '.wav,audio/wav,audio/x-wav' : '');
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

  return (
    <div className="sound-tool">
      <div className="sound-toolbar">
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
              }}
            >
              {roleName(r)}
              {drafts[r] ? ' •' : ''}
            </button>
          ))}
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
        <label className="sound-inline sound-preset">
          <span>{t('Preset')}</span>
          <select
            value={preset?.id ?? ''}
            onChange={(event) => {
              setPresetId((old) => ({ ...old, [role]: event.target.value || undefined }));
              setDrafts((old) => ({ ...old, [role]: undefined }));
              setNaming(null);
            }}
          >
            <option value="">{t('New chain')}</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {naming === null ? (
          <>
            <button
              className="button"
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
                className="button subtle"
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
            <button className="button" type="submit" disabled={busy || !naming.trim()}>
              {t('Save')}
            </button>
            <button className="button subtle" type="button" onClick={() => setNaming(null)}>
              {t('Cancel')}
            </button>
          </form>
        )}
      </div>

      <div className="sound-io">
        <span>
          {dirty
            ? t('Unsaved: the practice room hears this chain while the page is open.')
            : preset
              ? t('The practice room uses this preset where a loop chooses it.')
              : t('Add effects, then save the chain as a preset.')}
        </span>
        <label className="sound-inline">
          <span>{t('Level')}</span>
          <input
            type="number"
            step={0.5}
            min={-60}
            max={24}
            value={chain.levelDb ?? 0}
            onChange={(event) => change({ ...chain, levelDb: Number(event.target.value) || 0 })}
          />
          <span>dB</span>
        </label>
      </div>

      {error && (
        <p className="sound-error" role="alert">
          {error}
        </p>
      )}

      <div className="sound-chain-cards">
        {chain.links.map((link, index) => {
          const info = fx.infos.find((i) => i.kind === link.kind);
          return (
            <LinkCard
              key={index}
              index={index}
              link={link}
              info={info}
              last={index === chain.links.length - 1}
              library={byKind}
              busy={busy}
              onChange={(patch) => changeLink(index, patch)}
              onMove={(by) => move(index, by)}
              onRemove={() => change({ ...chain, links: chain.links.filter((_, i) => i !== index) })}
              onChooseFile={(slot) => void chooseFile(index, slot, kindOfSlot(slot))}
            />
          );
        })}
        <div className="sound-add">
          <select
            value={adding}
            onChange={(event) => setAdding(event.target.value)}
            aria-label={t('Effect to add')}
          >
            <option value="">{t('Choose an effect…')}</option>
            {fx.infos.map((info) => (
              <option key={info.kind} value={info.kind}>
                {nativeText(info.name)}
              </option>
            ))}
          </select>
          <button
            className="button subtle"
            disabled={!adding || chain.links.length >= 32}
            onClick={() => {
              const info = fx.infos.find((i) => i.kind === adding);
              if (info) change({ ...chain, links: [...chain.links, newLink(info)] });
              setAdding('');
            }}
          >
            <Plus size={14} /> {t('Add effect')}
          </button>
        </div>
      </div>

      <section className="sound-library" aria-label={t('Library')}>
        <div className="sound-library-head">
          <strong>{t('Library')}</strong>
          <small>{t('Amp models and impulse responses are kept in the app; presets point to them.')}</small>
          <button className="button subtle small" disabled={busy} onClick={() => void importOnly('model')}>
            <Upload size={13} /> {t('Import amp model…')}
          </button>
          <button className="button subtle small" disabled={busy} onClick={() => void importOnly('ir')}>
            <Upload size={13} /> {t('Import impulse response…')}
          </button>
        </div>
        {fx.library.length === 0 ? (
          <small className="muted">
            {t('No files yet. NAM captures (.nam, A1 and A2) and impulse responses (.wav) work.')}
          </small>
        ) : (
          <ul>
            {fx.library.map((item) => (
              <li key={item.id}>
                <span>{item.kind === 'model' ? t('Amp model') : t('Impulse response')}</span>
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
    </div>
  );
}

function LinkCard({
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
  const value = (param: ParamInfo) => link.params?.[param.id] ?? param.default;
  const setParam = (id: string, v: number) => onChange({ params: { ...link.params, [id]: v } });
  return (
    <section className={`sound-card ${on ? '' : 'off'}`} aria-label={name}>
      <div className="sound-card-head">
        <small>{index + 1}</small>
        <strong>{name}</strong>
        <button
          className={`sound-switch ${on ? 'on' : ''}`}
          role="switch"
          aria-checked={on}
          aria-label={t('{name} on', { name })}
          onClick={() => onChange({ bypass: on })}
        />
      </div>
      {!info && <small className="sound-error">{t('Unknown effect')}</small>}
      {info?.files.map((slot) => {
        const kind = kindOfSlot(slot.id);
        const path = link.files?.[slot.id];
        const item = library[kind].find((i) => i.file === path);
        return (
          <div key={slot.id} className="sound-file">
            <select
              aria-label={nativeText(slot.name)}
              value={path ?? ''}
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
        const step = param.max - param.min > 50 ? 1 : 0.5;
        return (
          <label key={param.id} className="sound-param">
            <span>
              {nativeText(param.name)}
              <output>{formatValue(param, v)}</output>
            </span>
            <input
              type="range"
              min={param.min}
              max={param.max}
              step={step}
              value={v}
              onChange={(event) => setParam(param.id, Number(event.target.value))}
            />
          </label>
        );
      })}
      <div className="sound-card-foot">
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
    </section>
  );
}
