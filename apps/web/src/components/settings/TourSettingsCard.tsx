'use client';

import { Compass } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useUIStore } from '@/stores/uiStore';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Button } from '@/components/shared/button';

/**
 * Tiny card that re-launches the first-run onboarding tour from
 * Settings. Useful when a teammate wants the orientation walkthrough
 * after the first-login auto-fire has already been dismissed, or
 * when the original first-run user has long forgotten the steps.
 */
export function TourSettingsCard(): JSX.Element {
  const t = useTranslations('settings.tour');
  const tBody = useTranslations('settings.tour.body');
  const tCta = useTranslations('settings.tour.cta');

  const startTour = useUIStore((s) => s.startTour);
  const completed = useUIStore((s) => s.tourCompleted);
  return (
    <Card data-testid="settings-tour-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Compass className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-text-secondary">
          {completed ? tBody('completed') : tBody('pending')}
        </p>
        <div className="mt-4">
          <Button
            type="button"
            variant="secondary"
            size="md"
            onClick={startTour}
            data-testid="settings-tour-restart-button"
          >
            <Compass className="h-4 w-4" />
            <span>{completed ? tCta('replay') : tCta('start')}</span>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
