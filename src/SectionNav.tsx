import type { ReactNode } from 'react';

export type NavItem<Id extends string> = { id: Id; label: string; badge?: string };
export type NavGroup<Id extends string> = { label?: string; items: NavItem<Id>[] };

/** The menu on the left of the settings, tools and sound pages; one area is shown at a time. */
export function SectionNav<Id extends string>({
  label,
  groups,
  current,
  onChoose,
  disabled,
}: {
  label: string;
  groups: NavGroup<Id>[];
  current: Id;
  onChoose: (id: Id) => void;
  disabled?: boolean;
}) {
  return (
    <nav className="settings-nav" aria-label={label}>
      {groups.map((group, index) => (
        <div key={group.label ?? index} className="settings-nav-group">
          {group.label && <span className="settings-nav-label">{group.label}</span>}
          {group.items.map((item) => (
            <button
              key={item.id}
              className={item.id === current ? 'settings-nav-item active' : 'settings-nav-item'}
              aria-current={item.id === current ? 'page' : undefined}
              disabled={disabled}
              onClick={() => onChoose(item.id)}
            >
              <span>{item.label}</span>
              {item.badge && <small className="settings-nav-badge">{item.badge}</small>}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

/** Menu and content side by side; on narrow screens the menu wraps above the content. */
export function SectionLayout({ nav, children }: { nav: ReactNode; children: ReactNode }) {
  return (
    <div className="settings-layout">
      {nav}
      <div className="settings-content">{children}</div>
    </div>
  );
}

/** The area last chosen on a page, kept per viewer; falls back to the first area. */
export function rememberedArea<Id extends string>(key: string, ids: readonly Id[]): Id {
  try {
    const saved = localStorage.getItem(key);
    return ids.find((id) => id === saved) ?? ids[0];
  } catch {
    return ids[0];
  }
}

export function rememberArea(key: string, id: string) {
  try {
    localStorage.setItem(key, id);
  } catch {
    // Only a convenience: without storage the page opens on its first area.
  }
}
