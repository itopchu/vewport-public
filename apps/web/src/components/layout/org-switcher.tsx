'use client';

import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';
import { useAuthStore } from '@/stores/authStore';
import { OrgPlan } from '@vewport/shared-types';
import type { AuthOrganization } from '@vewport/shared-types';
import { setLastActiveOrganization } from '@/lib/membership-api';
import { cn } from '@/lib/utils';

const PLAN_LABEL: Record<OrgPlan, string> = {
  [OrgPlan.FREE]: 'Free',
  [OrgPlan.STARTER]: 'Starter',
  [OrgPlan.PROFESSIONAL]: 'Professional',
  [OrgPlan.CUSTOM]: 'Custom',
  // Deprecated legacy tiers — retained only so historical org rows still
  // resolve to a label (no longer sold or shown in the pricing catalog).
  [OrgPlan.BUSINESS]: 'Business',
  [OrgPlan.ENTERPRISE]: 'Enterprise',
};

function planLabel(plan: OrgPlan): string {
  return PLAN_LABEL[plan] ?? 'Unknown';
}

export function OrgSwitcher(): JSX.Element | null {
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrgId = useAuthStore((state) => state.activeOrgId);

  if (organizations.length <= 1) return null;

  const activeOrg: AuthOrganization | undefined = organizations.find(
    (org) => org.id === activeOrgId,
  );
  const triggerLabel = activeOrg?.name ?? 'Select organization';

  const handleSelect = (orgId: string): void => {
    useAuthStore.getState().setActiveOrg(orgId);
    // Persist the switch as last-active so the next login defaults here
    // (ADR 182). Best-effort — a failure never blocks the local switch.
    void setLastActiveOrganization(orgId).catch(() => undefined);
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={'Switch organization. Current organization: ' + triggerLabel}
          className={cn(
            'inline-flex h-9 max-w-[13.75rem] items-center gap-2 rounded-md border border-border bg-bg-tertiary px-3 text-sm font-medium text-text-primary transition-colors',
            'hover:border-[color:var(--border-2)] hover:bg-bg-elevated',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
          )}
        >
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
          <DropdownMenu.Label className="select-none px-3 py-2 text-xs text-text-tertiary">
            Organizations
          </DropdownMenu.Label>
          <DropdownMenu.Separator className="my-1 h-px bg-border" />
          {organizations.map((org) => {
            const isActive = org.id === activeOrgId;
            return (
              <DropdownMenu.Item
                key={org.id}
                onSelect={() => {
                  handleSelect(org.id);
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
                <span className="block min-w-0 flex-1 truncate font-medium">{org.name}</span>
                <span
                  className={cn(
                    'shrink-0 rounded-full border border-border bg-bg-secondary px-2 py-0.5 text-3xs font-medium uppercase tracking-wide',
                    isActive ? 'text-accent-primary' : 'text-text-tertiary',
                  )}
                >
                  {planLabel(org.plan)}
                </span>
              </DropdownMenu.Item>
            );
          })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
