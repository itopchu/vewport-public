'use client';

import type { LucideIcon } from 'lucide-react';
import { Card } from '@/components/shared/card';
import { cn } from '@/lib/utils';

export interface StatCardProps {
  label: string;
  value: string;
  icon: LucideIcon;
  accentClassName: string;
  sublabel?: string;
}

/**
 * Compact metric tile used across the analytics dashboard. Always renders
 * a placeholder (em-dash) for loading / null values so the layout doesn't
 * reflow on first fetch.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  accentClassName,
  sublabel,
}: StatCardProps): JSX.Element {
  return (
    <Card>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-secondary">{label}</p>
          <p className="mt-2 font-display text-2xl font-bold text-text-primary lg:text-3xl">
            {value}
          </p>
          {sublabel ? (
            <p className="mt-1 text-xs text-text-tertiary">{sublabel}</p>
          ) : null}
        </div>
        <div
          className={cn(
            'flex h-10 w-10 items-center justify-center rounded-md',
            accentClassName,
          )}
        >
          <Icon className="h-5 w-5" />
        </div>
      </div>
    </Card>
  );
}
