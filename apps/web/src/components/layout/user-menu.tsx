'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { Check, Globe, LogOut, User as UserIcon } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useAuthStore } from '@/stores/authStore';
import { logout } from '@/lib/auth-api';
import { cn } from '@/lib/utils';
import { setLocaleAction } from '@/i18n/actions';
import { LOCALES, LOCALE_LABELS, type Locale } from '@/i18n/routing';

function getInitial(firstName: string | undefined, email: string | undefined): string {
  const name = firstName?.trim();
  if (name && name.length > 0) return name.charAt(0).toUpperCase();
  const mail = email?.trim();
  if (mail && mail.length > 0) return mail.charAt(0).toUpperCase();
  return '?';
}

export function UserMenu(): JSX.Element | null {
  const t = useTranslations('userMenu');
  const activeLocale = useLocale();
  const router = useRouter();
  const user = useAuthStore((state) => state.user);
  const [signingOut, setSigningOut] = useState<boolean>(false);
  const [pendingLocale, startLocaleTransition] = useTransition();

  if (!user) return null;

  const fullName = (user.firstName + ' ' + user.lastName).trim() || user.email;
  const initial = getInitial(user.firstName, user.email);

  const handleSignOut = async (): Promise<void> => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const refreshToken = useAuthStore.getState().refreshToken;
      if (refreshToken) {
        await logout(refreshToken);
      }
    } finally {
      useAuthStore.getState().clear();
      router.replace('/login');
    }
  };

  const handleLocaleSelect = (next: Locale): void => {
    if (next === activeLocale) return;
    startLocaleTransition(() => {
      // The server action revalidates the root layout
      // (`revalidatePath('/', 'layout')`), so the new catalog re-renders
      // on the next render. No client `router.refresh()` — that forced a
      // redundant full dashboard re-fetch + catalog re-parse on the main
      // thread, which janked the cursor while switching language.
      void setLocaleAction(next);
    });
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={t('ariaButton', { name: fullName })}
          className={cn(
            'flex h-9 w-9 max-lg:h-11 max-lg:w-11 items-center justify-center rounded-full bg-accent-primary font-display text-sm font-semibold text-[color:var(--accent-on)] transition-colors',
            'hover:bg-accent-primary-hover',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-primary focus-visible:ring-offset-2 focus-visible:ring-offset-bg-secondary',
          )}
        >
          {user.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={user.avatarUrl}
              alt=""
              className="h-full w-full rounded-full object-cover"
            />
          ) : (
            <span>{initial}</span>
          )}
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
            {t('signedInAs')}
          </DropdownMenu.Label>
          <div className="px-3 pb-2">
            <p className="truncate text-sm font-medium text-text-primary">{fullName}</p>
            <p className="truncate text-xs text-text-secondary">{user.email}</p>
          </div>

          <DropdownMenu.Separator className="my-1 h-px bg-border" />

          <DropdownMenu.Item
            onSelect={() => {
              router.push('/settings');
            }}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm text-text-primary outline-none',
              'data-[highlighted]:bg-bg-tertiary data-[highlighted]:text-text-primary',
            )}
          >
            <UserIcon className="h-4 w-4 text-text-secondary" />
            <span>{t('profile')}</span>
          </DropdownMenu.Item>

          <DropdownMenu.Separator className="my-1 h-px bg-border" />

          {/* Language sub-menu — persists the locale to the
              `vewport.locale` cookie via the server action.
              `pendingLocale` disables interaction during the
              transition; the server action's `revalidatePath` re-renders
              the visible page with the new catalog. */}
          <DropdownMenu.Sub>
            <DropdownMenu.SubTrigger
              disabled={pendingLocale}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm text-text-primary outline-none',
                'data-[highlighted]:bg-bg-tertiary data-[highlighted]:text-text-primary',
                'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
              )}
            >
              <Globe className="h-4 w-4 text-text-secondary" />
              <span>{t('language')}</span>
              <span className="ml-auto text-xs text-text-tertiary">
                {LOCALE_LABELS[activeLocale as Locale]?.nativeName ?? activeLocale.toUpperCase()}
              </span>
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal>
              <DropdownMenu.SubContent
                sideOffset={4}
                className={cn(
                  'z-dropdown min-w-[10rem] overflow-hidden rounded-md border border-border bg-bg-elevated p-1 text-text-primary shadow-lg',
                  'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
                )}
              >
                {LOCALES.filter((loc) => LOCALE_LABELS[loc].translated).map((loc) => {
                  const isActive = loc === activeLocale;
                  return (
                    <DropdownMenu.Item
                      key={loc}
                      onSelect={() => {
                        // Let Radix close the menu naturally; the server
                        // action's revalidatePath re-renders the
                        // dashboard with the new locale.
                        handleLocaleSelect(loc);
                      }}
                      className={cn(
                        'flex cursor-pointer items-center gap-2 rounded-sm px-3 py-2 text-sm text-text-primary outline-none',
                        'data-[highlighted]:bg-bg-tertiary data-[highlighted]:text-text-primary',
                      )}
                    >
                      <Check
                        className={cn(
                          'h-4 w-4 shrink-0',
                          isActive ? 'text-accent-primary' : 'opacity-0',
                        )}
                        aria-hidden
                      />
                      <span>{LOCALE_LABELS[loc].nativeName}</span>
                    </DropdownMenu.Item>
                  );
                })}
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>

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
            <span>{signingOut ? t('signingOut') : t('signOut')}</span>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
