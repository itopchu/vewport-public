import type { KioskCatalogSection } from '@vewport/shared-types';

interface CategoryTabsProps {
  sections: KioskCatalogSection[];
  /** Active section id, or `'all'` for the all-items tab. */
  active: string;
  onSelect: (sectionId: string) => void;
  allLabel?: string;
}

/**
 * Horizontal category selector for the menu. Renders an "All" tab plus one pill
 * per catalog section; the active pill is filled with the brand accent.
 */
export function CategoryTabs({
  sections,
  active,
  onSelect,
  allLabel = 'All',
}: CategoryTabsProps): JSX.Element {
  const ordered = [...sections].sort((a, b) => a.position - b.position);
  return (
    <nav className="k-tabs" aria-label="Menu categories">
      <button
        type="button"
        className={'k-tab' + (active === 'all' ? ' k-tab--active' : '')}
        aria-current={active === 'all' ? 'true' : undefined}
        onClick={() => onSelect('all')}
      >
        {allLabel}
      </button>
      {ordered.map((s) => (
        <button
          key={s.id}
          type="button"
          className={'k-tab' + (active === s.id ? ' k-tab--active' : '')}
          aria-current={active === s.id ? 'true' : undefined}
          onClick={() => onSelect(s.id)}
        >
          {s.name}
        </button>
      ))}
    </nav>
  );
}
