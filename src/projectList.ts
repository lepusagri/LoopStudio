import type { RecentProject } from './projects';
import { locale, t } from './i18n';

/** Order of the projects page: last practised first, or by name. */
export type ProjectSort = 'used' | 'name';
const SORT_KEY = 'loopstudio.projects.sort';

export function readSort(): ProjectSort {
  try {
    return localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'used';
  } catch {
    return 'used';
  }
}
export function saveSort(sort: ProjectSort) {
  try {
    localStorage.setItem(SORT_KEY, sort);
  } catch {
    // Storage blocked: the order holds until the app closes.
  }
}

/** Without accents and case, so “ubung” finds “Übung”. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The projects that match every word of the search, by name or recording, in the chosen order. */
export function shownProjects(projects: RecentProject[], query: string, sort: ProjectSort): RecentProject[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  const found = projects.filter((item) => {
    const text = plain(`${item.name} ${item.mediaName}`);
    return words.every((word) => text.includes(word));
  });
  return sort === 'name'
    ? found.sort((a, b) => a.name.localeCompare(b.name, locale(), { numeric: true, sensitivity: 'base' }))
    : found.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** “today”, “yesterday”, “22 Dec”, and with the year when it is another one. */
export function lastUsed(seconds: number, now = new Date()): string {
  const date = new Date(seconds * 1000);
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  const days = day(now) - day(date);
  if (days <= 0) return t('today');
  if (days === 1) return t('yesterday');
  return date.toLocaleDateString(locale(), {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}
