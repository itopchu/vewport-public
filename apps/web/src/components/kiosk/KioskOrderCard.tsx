'use client';

import { useLocale, useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { Clock, Hash } from 'lucide-react';
import { KioskOrderStatus, type KioskOrder } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { useUpdateKioskOrderStatus } from '@/hooks/useKioskOrders';
import { formatMinor } from '@/lib/money';
import { formatErrorMessage } from '@/lib/utils';

interface KioskOrderCardProps {
  order: KioskOrder;
}

const STATUS_TONE: Record<KioskOrderStatus, BadgeTone> = {
  [KioskOrderStatus.CART]: 'neutral',
  [KioskOrderStatus.SUBMITTED]: 'info',
  [KioskOrderStatus.PREPARING]: 'warning',
  [KioskOrderStatus.READY]: 'success',
  [KioskOrderStatus.COMPLETED]: 'neutral',
  [KioskOrderStatus.CANCELLED]: 'error',
};

/** The single forward action available from a given live status, or null. */
const NEXT_STATUS: Partial<Record<KioskOrderStatus, KioskOrderStatus>> = {
  [KioskOrderStatus.SUBMITTED]: KioskOrderStatus.PREPARING,
  [KioskOrderStatus.PREPARING]: KioskOrderStatus.READY,
  [KioskOrderStatus.READY]: KioskOrderStatus.COMPLETED,
};

const NEXT_ACTION_KEY: Partial<Record<KioskOrderStatus, string>> = {
  [KioskOrderStatus.SUBMITTED]: 'actions.start',
  [KioskOrderStatus.PREPARING]: 'actions.ready',
  [KioskOrderStatus.READY]: 'actions.complete',
};

export function KioskOrderCard({ order }: KioskOrderCardProps): JSX.Element {
  const t = useTranslations('kiosk.orders');
  const locale = useLocale();
  const mutation = useUpdateKioskOrderStatus();

  const next = NEXT_STATUS[order.status];
  const nextKey = NEXT_ACTION_KEY[order.status];
  const isTerminal =
    order.status === KioskOrderStatus.COMPLETED ||
    order.status === KioskOrderStatus.CANCELLED;
  const time = new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(order.createdAt));

  const advance = async (to: KioskOrderStatus): Promise<void> => {
    try {
      await mutation.mutateAsync({ id: order.id, status: to });
      notify.success(
        to === KioskOrderStatus.CANCELLED
          ? t('toast.cancelled', { number: order.queueNumber ?? '—' })
          : t('toast.advanced', { number: order.queueNumber ?? '—' }),
      );
    } catch (error: unknown) {
      notify.error(t('toast.failed', { message: formatErrorMessage(error) }));
    }
  };

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-text-primary">
          <Hash className="h-4 w-4 text-text-tertiary" aria-hidden />
          <span className="font-display text-lg font-bold leading-none">
            {order.queueNumber ?? '—'}
          </span>
        </div>
        <Badge tone={STATUS_TONE[order.status]} size="sm">
          {t('status.' + order.status)}
        </Badge>
      </div>

      <ul className="space-y-1 text-sm">
        {order.items.map((item) => (
          <li key={item.id} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-text-primary">
              <span className="text-text-tertiary">{item.quantity}× </span>
              {item.name}
              {item.modifiers.length > 0 ? (
                <span className="text-text-tertiary">
                  {' '}
                  · {item.modifiers.join(', ')}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 tabular-nums text-text-secondary">
              {formatMinor(item.lineTotalMinor, order.currency, locale)}
            </span>
          </li>
        ))}
      </ul>

      {order.note ? (
        <p className="rounded-md bg-bg-tertiary px-2 py-1 text-xs text-text-secondary">
          {order.note}
        </p>
      ) : null}

      <div className="flex items-center justify-between border-t border-border pt-3">
        <span className="flex items-center gap-1 text-xs text-text-tertiary">
          <Clock className="h-3 w-3" aria-hidden />
          {time}
        </span>
        <span className="text-sm font-semibold tabular-nums text-text-primary">
          {formatMinor(order.totalMinor, order.currency, locale)}
        </span>
      </div>

      {!isTerminal ? (
        <div className="flex items-center gap-2">
          {next && nextKey ? (
            <Button
              size="sm"
              className="flex-1"
              onClick={() => void advance(next)}
              disabled={mutation.isPending}
            >
              {t(nextKey)}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void advance(KioskOrderStatus.CANCELLED)}
            disabled={mutation.isPending}
          >
            {t('actions.cancel')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
