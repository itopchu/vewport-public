'use client';

import { useCallback } from 'react';
import { Sparkles, RefreshCw, Power, Camera, type LucideIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { ScreenCommand } from '@vewport/shared-types';
import { sendCommand } from '@/lib/screens-api';
import { useErrorMessage } from '@/hooks/useErrorMessage';

export interface ScreenCommandSpec {
  command: ScreenCommand;
  labelKey: 'identifyLabel' | 'refreshLabel' | 'restartLabel' | 'screenshotLabel';
  descriptionKey:
    | 'identifyDescription'
    | 'refreshDescription'
    | 'restartDescription'
    | 'screenshotDescription';
  icon: LucideIcon;
}

export const SCREEN_COMMANDS: readonly ScreenCommandSpec[] = [
  { command: ScreenCommand.IDENTIFY, labelKey: 'identifyLabel', descriptionKey: 'identifyDescription', icon: Sparkles },
  { command: ScreenCommand.REFRESH, labelKey: 'refreshLabel', descriptionKey: 'refreshDescription', icon: RefreshCw },
  { command: ScreenCommand.RESTART, labelKey: 'restartLabel', descriptionKey: 'restartDescription', icon: Power },
  { command: ScreenCommand.SCREENSHOT, labelKey: 'screenshotLabel', descriptionKey: 'screenshotDescription', icon: Camera },
];

export function useScreenCommands(screenId: string) {
  const t = useTranslations('screens.commands');
  const getErrorMessage = useErrorMessage();
  const dispatch = useCallback(
    (spec: ScreenCommandSpec): void => {
      const label = t(spec.labelKey);
      void notify.promise(sendCommand(screenId, spec.command), {
        loading: t('toast.sending', { label }),
        success: t('toast.success', { label }),
        error: (error: unknown) =>
          t('toast.failure', { label, message: getErrorMessage(error) }),
      });
    },
    [screenId, t, getErrorMessage],
  );
  return { dispatch, commands: SCREEN_COMMANDS } as const;
}
