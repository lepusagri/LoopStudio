import { convertFileSrc } from '@tauri-apps/api/core';
import type { Session } from './music';
import type { OpenProject, ProjectSnapshot, ProjectWorkspace, RecentProject } from './projects';
import { isMasterLoop, mergeLocal, stableJson, textHash, type LocalProject } from './webPractice';
import { t } from './i18n';

/**
 * LoopStudio in a browser, served by a master device (see `web_access.rs`): projects come from
 * the master and are only read; the practice state is kept in this browser.
 */
export { webClient } from './platform';

const TOKEN_KEY = 'loopstudio.web.token';
/** Fired when the master no longer accepts this browser (removed, or a new install). */
export const WEB_AUTH_EVENT = 'loopstudio-web-auth';

export function webToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}
function forgetToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Nothing kept, nothing to forget.
  }
  window.dispatchEvent(new Event(WEB_AUTH_EVENT));
}

async function failure(response: Response): Promise<Error> {
  if (response.status === 401) forgetToken();
  const text = await response.text().catch(() => '');
  try {
    const message = (JSON.parse(text) as { error?: string }).error;
    if (message) return new Error(message);
  } catch {
    // Not JSON: use the status below.
  }
  return new Error(t('The master answered with an error ({status}).', { status: response.status }));
}

async function request(path: string): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { 'X-LoopStudio-Token': webToken() ?? '' } });
  } catch {
    throw new Error(t('The master cannot be reached. Is LoopStudio running there, in the same network?'));
  }
  if (!response.ok) throw await failure(response);
  return response;
}

/** Leaves the master: this browser forgets its token and shows the code screen again. */
export function webLogout() {
  forgetToken();
}

/** The master's name for “Connected to …”, or its address when it has none. */
export async function webMasterName(): Promise<string> {
  try {
    const info = (await (await fetch('/api/info')).json()) as { name?: string | null };
    if (info.name) return info.name;
  } catch {
    // The address below still says which master this is.
  }
  return location.hostname;
}

/** Joins with the code the master shows; the token is kept in this browser. */
export async function webLogin(code: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api/login?code=${encodeURIComponent(code)}`);
  } catch {
    throw new Error(t('The master cannot be reached. Is LoopStudio running there, in the same network?'));
  }
  if (!response.ok) throw await failure(response);
  const { token } = (await response.json()) as { token: string };
  localStorage.setItem(TOKEN_KEY, token);
}

/** Tells the master every 30 s that this browser is still there (for its device list). */
export function startWebPing(): () => void {
  const ping = () => void request('/api/ping').catch(() => {});
  ping();
  const timer = setInterval(ping, 30_000);
  return () => clearInterval(timer);
}

/** `crypto.randomUUID` exists only on HTTPS pages; the master serves plain HTTP. */
export function installWebPolyfills() {
  if (typeof crypto !== 'undefined' && !crypto.randomUUID) {
    Object.defineProperty(crypto, 'randomUUID', {
      configurable: true,
      value: () => {
        const b = crypto.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      },
    });
  }
}

function splitWebPath(path: string): { id: string; relative: string } {
  const rest = path.slice(4);
  const slash = rest.indexOf('/');
  return slash < 0
    ? { id: rest, relative: '' }
    : { id: rest.slice(0, slash), relative: rest.slice(slash + 1) };
}

/** URL of a file: a master's project file (`web:<id>/<path>`) or, in the app, a file on disk. */
export function fileSrc(path: string): string {
  if (!path.startsWith('web:')) return convertFileSrc(path);
  const { id, relative } = splitWebPath(path);
  const encoded = relative.split('/').map(encodeURIComponent).join('/');
  return `/p/${id}/${encoded}?t=${encodeURIComponent(webToken() ?? '')}`;
}

// --- Kept in this browser (IndexedDB) ---------------------------------------------------------

let database: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('loopstudio-web', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return database;
}
async function kv<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const store = (await db()).transaction('kv', mode).objectStore('kv');
  return new Promise((resolve, reject) => {
    const req = run(store);
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error);
  });
}
const kvGet = <T>(key: string) => kv<T | undefined>('readonly', (s) => s.get(key));
const kvSet = (key: string, value: unknown) => kv<unknown>('readwrite', (s) => s.put(value, key));

/** Loops each open project had on the master, by project path. */
const masterLoops = new Map<string, string[]>();
/** Note data loaded from the master, by its content: saving it unchanged keeps the master's ID. */
const knownMaterials = new Map<string, string>();

export async function webListProjects(): Promise<RecentProject[]> {
  return (await request('/api/projects')).json();
}

export async function webOpenProject(path: string): Promise<OpenProject> {
  const loaded = (await (await request(`/api/projects/${splitWebPath(path).id}`)).json()) as OpenProject;
  const master: ProjectSnapshot = loaded.snapshot;
  masterLoops.set(
    path,
    master.session.loops.map((loop) => loop.id),
  );
  const local = (await kvGet<LocalProject>('project:' + path).catch(() => undefined)) ?? null;
  return { ...loaded, snapshot: mergeLocal(master, local) };
}

export async function webSaveProject(path: string, session: Session, workspace: ProjectWorkspace) {
  const local: LocalProject = {
    masterLoopIds: masterLoops.get(path) ?? [],
    session,
    workspace,
    savedAt: Date.now(),
  };
  await kvSet('project:' + path, local);
}

/** Whether a loop came from the master (those cannot be deleted in a browser). */
export function webMasterLoop(path: string, id: string): boolean {
  return isMasterLoop({ masterLoopIds: masterLoops.get(path) ?? [] }, id);
}

export async function webLoadMaterial(id: string, project: string): Promise<string> {
  if (id.startsWith('local-')) {
    const data = await kvGet<string>('material:' + id);
    if (!data) throw new Error(t('Saved note data is missing.'));
    return data;
  }
  const text = await (await request(`/api/projects/${splitWebPath(project).id}/materials/${id}`)).text();
  knownMaterials.set(stableJson(JSON.parse(text)), id);
  return text;
}

export async function webSaveMaterial(data: string): Promise<string> {
  const stable = stableJson(JSON.parse(data));
  const known = knownMaterials.get(stable);
  if (known) return known;
  const id = 'local-' + textHash(stable);
  await kvSet('material:' + id, data);
  knownMaterials.set(stable, id);
  return id;
}

/** Storage this site uses in the browser, in bytes, if the browser says. */
export async function webStorageUsed(): Promise<number | null> {
  try {
    return (await navigator.storage?.estimate?.())?.usage ?? null;
  } catch {
    return null;
  }
}

/** Port of the master's band session hub, or null when no band session runs there. */
export async function webBandPort(): Promise<number | null> {
  const { band } = (await (await request('/api/band')).json()) as { band: { port: number } | null };
  return band?.port ?? null;
}
