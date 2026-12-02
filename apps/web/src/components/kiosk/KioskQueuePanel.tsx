'use client';

import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { BellRing, ChevronRight } from 'lucide-react';
import { QueueTicketStatus, type QueueTicket } from '@vewport/shared-types';
import { Badge, type BadgeTone } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import {
  useCallNextTicket,
  useKioskQueueQuery,
  useUpdateQueueTicketStatus,
} from '@/hooks/useKioskQueue';
import { formatErrorMessage } from '@/lib/utils';

const STATUS_TONE: Partial<Record<QueueTicketStatus, BadgeTone>> = {
  [QueueTicketStatus.WAITING]: 'neutral',
  [QueueTicketStatus.CALLED]: 'success',
};

export function KioskQueuePanel(): JSX.Element {
  const t = useTranslations('kiosk.queue');
  const { data: tickets, isLoading, error } = useKioskQueueQuery();
  const callNext = useCallNextTicket();
  const updateTicket = useUpdateQueueTicketStatus();

  const onCallNext = async (): Promise<void> => {
    try {
      const ticket = await callNext.mutateAsync(undefined);
      notify.success(t('toast.called', { number: ticket.number }));
    } catch (error_: unknown) {
      const message = formatErrorMessage(error_);
      // 404 → no waiting tickets; show the friendly variant.
      notify.error(
        /no waiting/i.test(message)
          ? t('toast.noWaiting')
          : t('toast.failed', { message }),
      );
    }
  };

  const setStatus = async (
    id: string,
    status: QueueTicketStatus,
  ): Promise<void> => {
    try {
      await updateTicket.mutateAsync({ id, status });
      notify.success(t('toast.updated'));
    } catch (error_: unknown) {
      notify.error(t('toast.failed', { message: formatErrorMessage(error_) }));
    }
  };

  const busy = callNext.isPending || updateTicket.isPending;

  return (
    <section
      aria-label={t('title')}
      className="flex flex-col gap-3 rounded-xl border border-border bg-bg-secondary p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text-primary">{t('title')}</h2>
        <Button
          size="sm"
          onClick={() => void onCallNext()}
          disabled={busy}
          data-testid="kiosk-call-next"
        >
          <BellRing className="h-3.5 w-3.5" aria-hidden />
          {t('callNext')}
        </Button>
      </div>

      {isLoading ? (
        <p className="py-4 text-center text-xs text-text-tertiary">{t('loading')}</p>
      ) : error ? (
        <p className="text-xs text-status-error">{error.message}</p>
      ) : !tickets || tickets.length === 0 ? (
        <p className="py-4 text-center text-xs text-text-tertiary">{t('empty')}</p>
      ) : (
        <ul className="space-y-1.5">
          {tickets.map((ticket: QueueTicket) => {
            const isCalled = ticket.status === QueueTicketStatus.CALLED;
            return (
              <li
                key={ticket.id}
                className="flex items-center gap-2 rounded-md border border-border bg-bg-tertiary px-2 py-1.5"
              >
                <span className="font-display text-base font-bold tabular-nums text-text-primary">
                  {ticket.number}
                </span>
                {ticket.label ? (
                  <span className="min-w-0 truncate text-xs text-text-secondary">
                    {ticket.label}
                  </span>
                ) : null}
                <Badge
                  tone={STATUS_TONE[ticket.status] ?? 'neutral'}
                  size="xs"
                  className="ml-auto"
                >
                  {t('status.' + ticket.status)}
                </Badge>
                {isCalled ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        void setStatus(ticket.id, QueueTicketStatus.SERVED)
                      }
                      disabled={busy}
                    >
                      {t('actions.served')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        void setStatus(ticket.id, QueueTicketStatus.NO_SHOW)
                      }
                      disabled={busy}
                    >
                      {t('actions.noShow')}
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-7 shrink-0 px-2 text-xs"
                    onClick={() =>
                      void setStatus(ticket.id, QueueTicketStatus.CALLED)
                    }
                    disabled={busy}
                  >
                    <ChevronRight className="h-3 w-3" aria-hidden />
                    {t('actions.call')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
