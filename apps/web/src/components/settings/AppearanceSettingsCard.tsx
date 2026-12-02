'use client';

import { useMemo } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useUIStore } from '@/stores/uiStore';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { cn } from '@/lib/utils';

export function AppearanceSettingsCard(): JSX.Element {
  const t = useTranslations('settings.appearance');
  const tThemes = useTranslations('settings.appearance.themes');

  const theme = useUIStore((s) => s.theme);
  const setTheme = useUIStore((s) => s.setTheme);

  const OPTIONS = useMemo(
    () => [
      { val: 'dark' as const, label: tThemes('dark'), icon: Moon },
      { val: 'light' as const, label: tThemes('light'), icon: Sun },
    ],
    [tThemes],
  );

  return (
    <Card data-testid="appearance-settings-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Monitor
            className="mt-0.5 h-6 w-6 shrink-0 text-[var(--accent)]"
            aria-hidden
          />
          <div>
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div
          role="radiogroup"
          aria-label={t('ariaLabel')}
          className="inline-flex rounded-md border border-border bg-bg-tertiary p-1"
        >
          {OPTIONS.map((o) => {
            const Icon = o.icon;
            const active = theme === o.val;
            return (
              <button
                key={o.val}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={'theme-option-' + o.val}
                onClick={() => setTheme(o.val)}
                className={cn(
                  'inline-flex items-center gap-2 rounded px-3 py-1.5 text-sm font-medium transition-colors',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
                  active
                    ? 'bg-[color:var(--accent)] text-[color:var(--accent-on)]'
                    : 'text-text-secondary hover:text-text-primary',
                )}
              >
                <Icon className="h-4 w-4" aria-hidden />
                {o.label}
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
