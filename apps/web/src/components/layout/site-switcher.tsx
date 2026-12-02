'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import Link from 'next/link';
import { Check, ChevronDown, MapPin, Settings2 } from 'lucide-react';
import { useActiveSite } from '@/hooks/useSites';
import { cn } from '@/lib/utils';

/**
 * Active-site (location) switcher, mirroring {@link OrgSwitcher}. Unlike the
 * org switcher — which hides when the user has a single org — this ALWAYS
 * renders the active site's name so single-site users still see location
 * context. The dropdown lists choices only when the org has 2+ sites, and
 * always offers a "Manage sites" link. Selection is bootstrapped + resolved
 * by {@link useActiveSite}.
 */
export function SiteSwitcher(): JSX.Element | null {
  const { sites, activeSite, activeSiteId, setActiveSite } = useActiveSite();

  // No sites loaded yet (pre-bootstrap / not in an org) — render nothing
  // rather than an empty label.
  if (sites.length === 0) return null;

  // i18n: "Select site" / "Switch site. Current site:" / "Sites" / "Manage sites"
  const triggerLabel = activeSite?.name ?? 'Select site';
  const hasChoices = sites.length > 1;

  const handleSelect = (siteId: string): void => {
    setActiveSite(siteId);
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={'Switch site. Current site: ' + triggerLabel}
          className={cn(
            'inline-flex h-9 max-w-[13.75rem] items-center gap-2 rounded-md border border-border bg-bg-tertiary px-3 text-sm font-medium text-text-primary transition-colors',
            'hover:border-[color:var(--border-2)] hover:bg-bg-elevated',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
          )}
        >
          <MapPin className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden />
          <span className="block truncate">{triggerLabel}</span>
          <ChevronDown className="h-4 w-4 shrink-0 text-text-secondary" aria-hidden />
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className={cn(
            'z-dropdown min-w-[16.25rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-text-primary shadow-lg',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          )}
        >
          {hasChoices && (
            <>
              {/* i18n: "Sites" */}
              <DropdownMenu.Label className="select-none px-3 py-2 text-xs text-text-tertiary">
                Sites
              </DropdownMenu.Label>
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              {sites.map((site) => {
                const isActive = site.id === activeSiteId;
                return (
                  <DropdownMenu.Item
                    key={site.id}
                    onSelect={() => {
                      handleSelect(site.id);
                    }}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm outline-none',
                      'data-[highlighted]:bg-bg-tertiary',
                      isActive ? 'text-text-primary' : 'text-text-secondary',
                    )}
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      {isActive && <Check className="h-3.5 w-3.5 text-accent-primary" />}
                    </span>
                    <span className="block min-w-0 flex-1 truncate font-medium">{site.name}</span>
                    {site.isDefault && (
                      <span
                        className={cn(
                          'shrink-0 rounded-full border border-border bg-bg-secondary px-2 py-0.5 text-3xs font-medium uppercase tracking-wide',
                          isActive ? 'text-accent-primary' : 'text-text-tertiary',
                        )}
                      >
                        {/* i18n: "Default" */}
                        Default
                      </span>
                    )}
                  </DropdownMenu.Item>
                );
              })}
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
            </>
          )}
          <DropdownMenu.Item asChild>
            <Link
              href="/settings/sites"
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm text-text-secondary outline-none',
                'data-[highlighted]:bg-bg-tertiary data-[highlighted]:text-text-primary',
              )}
            >
              <Settings2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {/* i18n: "Manage sites" */}
              <span className="block min-w-0 flex-1 truncate font-medium">Manage sites</span>
            </Link>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
