'use client';

import { useTranslations } from 'next-intl';
import { Button } from '@/components/shared/button';
import { useScreenCommands } from './useScreenCommands';

interface CommandButtonsProps {
  screenId: string;
}

// Thin compatibility wrapper around useScreenCommands so the screen list's
// bulk-action surface keeps working. The detail page now drives commands
// from the sticky top bar instead.
export function CommandButtons({ screenId }: CommandButtonsProps): JSX.Element {
  const t = useTranslations('screens.commands');
  const { dispatch, commands } = useScreenCommands(screenId);
  return (
    <div className="flex flex-wrap gap-3">
      {commands.map((spec) => {
        const Icon = spec.icon;
        const label = t(spec.labelKey);
        return (
          <Button
            key={spec.command}
            variant="secondary"
            size="md"
            onClick={() => dispatch(spec)}
            title={t(spec.descriptionKey)}
            aria-label={label}
          >
            <Icon className="h-4 w-4" aria-hidden />
            <span>{label}</span>
          </Button>
        );
      })}
    </div>
  );
}
