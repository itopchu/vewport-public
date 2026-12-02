'use client';

import { useEffect, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  Check,
  Loader2,
  RefreshCcw,
} from 'lucide-react';
import type { AutoSaveStatus } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { useDesignerStore } from '@/stores/designerStore';

export function AutoSaveIndicator(): JSX.Element {
  const status = useDesignerStore((s) => s.autoSaveStatus);
  const [, forceTick] = useState(0);

  useEffect(() => {
    if (status.kind !== 'retrying') return;
    const interval = setInterval(() => forceTick((n) => n + 1), 1000);
    return () => clearInterval(interval);
  }, [status.kind]);

  const { icon, label, tone } = describe(status);

  return (
    <Badge tone={tone} size="xs" icon={icon} className="h-6" role="status" aria-live="polite">
      <span data-testid="auto-save-indicator" data-status-kind={status.kind}>
        {label}
      </span>
    </Badge>
  );
}

interface Descriptor {
  icon: JSX.Element;
  label: string;
  tone: BadgeTone;
}

function describe(status: AutoSaveStatus): Descriptor {
  switch (status.kind) {
    case 'idle':
      return {
        icon: <Check className="h-3 w-3" />,
        label: 'Saved',
        tone: 'success',
      };
    case 'saving':
      return {
        icon: <Loader2 className="h-3 w-3 animate-spin" />,
        label: 'Saving…',
        tone: 'brand',
      };
    case 'saved':
      return {
        icon: <Check className="h-3 w-3" />,
        label: 'Saved',
        tone: 'success',
      };
    case 'retrying': {
      const seconds = Math.max(0, Math.round((status.nextAt - Date.now()) / 1000));
      return {
        icon: <RefreshCcw className="h-3 w-3" />,
        label: `Retrying in ${seconds}s (attempt ${status.attempt})`,
        tone: 'warning',
      };
    }
    case 'conflict':
      return {
        icon: <AlertTriangle className="h-3 w-3" />,
        label: `Conflict — remote v${status.latestVersion}`,
        tone: 'warning',
      };
    case 'error':
      return {
        icon: <AlertOctagon className="h-3 w-3" />,
        label: status.message.length > 60 ? 'Save failed' : status.message,
        tone: 'error',
      };
  }
}
