'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { LogOut } from 'lucide-react';
import { useAdminAuthStore } from '@/stores/adminAuthStore';
import { adminLogout } from '@/lib/admin-auth-api';
import { cn } from '@/lib/utils';

function getInitial(displayName: string | undefined, email: string | undefined): string {
  const name = displayName?.trim();
  if (name && name.length > 0) return name.charAt(0).toUpperCase();
  const mail = email?.trim();
  if (mail && mail.length > 0) return mail.charAt(0).toUpperCase();
  return '?';
}

/**
 * Account menu for the platform-admin console. The tenant {@link UserMenu}
 * reads the tenant session and signs out of the tenant identity; this one is
 * bound to the ADMIN session ({@link useAdminAuthStore}) — sign-out revokes the
 * admin refresh token and clears the admin store, never the tenant one.
 * English-only (staff console).
 */
export function AdminUserMenu(): JSX.Element | null {
  const router = useRouter();
  const admin = useAdminAuthStore((s) => s.admin);
  const [signingOut, setSigningOut] = useState(false);

  if (!admin) return null;

  const label = admin.displayName?.trim() || admin.email;
  const initial = getInitial(admin.displayName, admin.email);

  const handleSignOut = async (): Promise<void> => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const refreshToken = useAdminAuthStore.getState().refreshToken;
      if (refreshToken) {
        await adminLogout(refreshToken);
      }
    } finally {
      useAdminAuthStore.getState().clear();
      router.replace('/admin/login');
    }
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${label}`}
          className={cn(
            'flex h-9 w-9 items-center justify-center rounded-full bg-accent-primary font-display text-sm font-semibold text-[color:var(--accent-on)] transition-colors',
            'hover:bg-accent-primary-hover',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
          )}
        >
          <span>{initial}</span>
        </button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className={cn(
            'z-dropdown min-w-[15rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-text-primary shadow-lg',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          )}
        >
          <DropdownMenu.Label className="select-none px-3 py-2 text-xs text-text-tertiary">
            Signed in as
          </DropdownMenu.Label>
          <div className="px-3 pb-2">
            <p className="truncate text-sm font-medium text-text-primary">{label}</p>
            <p className="truncate text-xs text-text-secondary">{admin.email}</p>
          </div>

          <DropdownMenu.Separator className="my-1 h-px bg-border" />

          <DropdownMenu.Item
            disabled={signingOut}
            onSelect={() => {
              void handleSignOut();
            }}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm text-status-error outline-none',
              'data-[highlighted]:bg-status-error/10',
              'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
            )}
          >
            <LogOut className="h-4 w-4" />
            <span>{signingOut ? 'Signing out…' : 'Sign out'}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
