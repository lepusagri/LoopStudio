import { useEffect, useMemo, useState } from 'react';
import { category } from './effectCategory';
import { Sheet } from './Sheet';
import { iosApp } from './platform';
import {
  foundPlugins,
  linkName,
  nativeText,
  pluginKind,
  type BuiltinInfo,
  type LinkSpec,
  type PluginList,
  type PluginRef,
} from './sound';
import { t } from './i18n';

export type EffectChoice = {
  infos: BuiltinInfo[];
  /** The chain holds no more blocks. */
  full: boolean;
  onPick: (info: BuiltinInfo) => void;
  /** On the PC: the plugins found, and looking for them. */
  plugins?: { list: PluginList; scanning: boolean; onScan: (again: boolean) => void; onFolder: () => void };
  onPlugin: (plugin: PluginRef) => void;
};

/** The built-in effects as tiles, and on the PC the plugins. */
export function EffectTiles({ infos, full, onPick, plugins, onPlugin }: EffectChoice) {
  const [tab, setTab] = useState<'builtin' | 'plugins'>('builtin');
  const [query, setQuery] = useState('');
  const [showFailed, setShowFailed] = useState(false);
  const found = useMemo(() => (plugins ? foundPlugins(plugins.list) : []), [plugins]);
  const failed = plugins?.list.files.filter((file) => file.error) ?? [];
  const never = !!plugins && plugins.list.files.length === 0 && plugins.list.folders.length === 0;
  const { onScan } = plugins ?? {};
  // The first look at the plugins tab searches, if never searched before.
  useEffect(() => {
    if (tab === 'plugins' && never) onScan?.(false);
  }, [tab, never, onScan]);
  const q = query.trim().toLowerCase();
  const shown = found.filter((f) =>
    [f.plugin.name, f.plugin.vendor, f.categories].join(' ').toLowerCase().includes(q),
  );
  const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
  return (
    <div className="fx-add-effect">
      {full && <small className="sound-error">{t('A chain holds at most 32 blocks.')}</small>}
      {plugins && (
        <div className="sound-segments fx-add-tabs" role="tablist" aria-label={t('Effects')}>
          <button
            role="tab"
            aria-selected={tab === 'builtin'}
            className={tab === 'builtin' ? 'active' : ''}
            onClick={() => setTab('builtin')}
          >
            {t('Built-in')}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'plugins'}
            className={tab === 'plugins' ? 'active' : ''}
            onClick={() => setTab('plugins')}
          >
            {iosApp
              ? t('Audio Units ({count})', { count: found.length })
              : t('Plugins on this PC ({count})', { count: found.length })}
          </button>
        </div>
      )}
      {tab === 'plugins' && plugins ? (
        <div className="fx-plugins">
          <input
            className="fx-plugin-search"
            type="search"
            aria-label={t('Search plugins')}
            placeholder={t('Search name, maker or kind')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {plugins.scanning && found.length === 0 ? (
            <small className="muted">{t('Looking for plugins…')}</small>
          ) : shown.length === 0 ? (
            <small className="muted">
              {found.length ? t('No plugin matches.') : t('No plugin effects found.')}
            </small>
          ) : (
            <ul className="fx-plugin-list">
              {shown.map((f) => (
                <li key={`${f.plugin.path}|${f.plugin.classId}`}>
                  <button disabled={full} onClick={() => onPlugin(f.plugin)}>
                    <span>
                      <strong>{f.plugin.name}</strong>
                      <small>{f.plugin.vendor}</small>
                    </span>
                    <span className="fx-plugin-kind">{pluginKind(f.categories)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="fx-plugin-scan">
            <small>
              {iosApp
                ? t('From apps with Audio Unit extensions (AUv3)')
                : t('{count} files', { count: plugins.list.files.length })}
              {failed.length > 0 && (
                <>
                  {' · '}
                  <button className="link-button" onClick={() => setShowFailed((v) => !v)}>
                    {t('{count} not readable', { count: failed.length })}
                  </button>
                </>
              )}
            </small>
            <span>
              {!iosApp && (
                <button
                  className="button subtle small"
                  disabled={plugins.scanning}
                  onClick={plugins.onFolder}
                >
                  {t('Add folder…')}
                </button>
              )}
              <button
                className="button subtle small"
                disabled={plugins.scanning}
                onClick={() => plugins.onScan(false)}
              >
                {plugins.scanning ? t('Searching…') : t('Search again')}
              </button>
            </span>
          </div>
          {showFailed && failed.length > 0 && (
            <ul className="fx-plugin-failed">
              {failed.map((file) => (
                <li key={file.path} title={file.path}>
                  <strong>{fileName(file.path)}</strong>
                  <small>{file.error}</small>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="fx-tiles">
          {infos.map((info) => {
            const cat = category(info.kind);
            return (
              <button
                key={info.kind}
                className="fx-tile"
                disabled={full}
                style={{ ['--fx-color' as string]: cat.color }}
                onClick={() => onPick(info)}
              >
                <strong>{nativeText(info.name)}</strong>
                <small>{cat.label}</small>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** "Add effect" where a finger chooses: a window that also asks where the new block goes. */
export function AddSheet({
  links,
  at,
  onAt,
  onClose,
  ...choice
}: EffectChoice & {
  links: LinkSpec[];
  at: number;
  onAt: (at: number) => void;
  onClose: () => void;
}) {
  return (
    <Sheet title={t('Add effect')} className="fx-add-sheet" onClose={onClose}>
      <div className="fx-sheet-body">
        {links.length > 0 && (
          <label className="fx-add-at">
            <span>{t('Insert')}</span>
            <select value={at} onChange={(event) => onAt(Number(event.target.value))}>
              <option value={0}>{t('At the start')}</option>
              {links.slice(0, -1).map((link, i) => (
                <option key={i} value={i + 1}>
                  {t('After {name}', { name: `${i + 1}. ${linkName(link, choice.infos)}` })}
                </option>
              ))}
              <option value={links.length}>{t('At the end')}</option>
            </select>
          </label>
        )}
        <EffectTiles {...choice} />
      </div>
    </Sheet>
  );
}
