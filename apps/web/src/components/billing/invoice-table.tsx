'use client';

import { Download, Loader2 } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { BillingInvoice } from '@vewport/shared-types';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/shared/card';
import { invoiceStatusKey } from '@/lib/format-billing';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';

interface InvoiceTableProps {
  invoices: BillingInvoice[];
  loading: boolean;
}

const INVOICE_LIMIT = 20;

export function InvoiceTable({ invoices, loading }: InvoiceTableProps): JSX.Element {
  const t = useTranslations('billing.invoices');
  const tStatus = useTranslations('billing.invoiceStatus');
  const locale = useLocale();

  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      }),
    [locale],
  );

  const formatCurrency = useCallback(
    (amount: number, currency: string): string => {
      const code = currency.toUpperCase();
      try {
        return new Intl.NumberFormat(locale, {
          style: 'currency',
          currency: code,
        }).format(amount / 100);
      } catch {
        return (amount / 100).toFixed(2) + ' ' + code;
      }
    },
    [locale],
  );

  function formatDate(iso: string): string {
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return dateFmt.format(parsed);
  }

  return (
    <Card data-testid="invoice-table">
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>
          {t('description', { count: INVOICE_LIMIT })}
        </CardDescription>
      </CardHeader>
      {loading ? (
        <div className="flex items-center gap-3 text-sm text-text-secondary">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('loading')}
        </div>
      ) : invoices.length === 0 ? (
        <p className="text-sm text-text-secondary">{t('empty')}</p>
      ) : (
        <>
          {/* Touch: card stack — the PDF download sits in the LAST column, so on
              a phone the one action on this table was the first thing pushed out
              of the scroll viewport (MOBILE.md §4). */}
          <DataCardStack data-testid="invoice-cards">
            {invoices.map((invoice) => (
              <DataCard
                key={invoice.id}
                title={invoice.number ?? invoice.stripeInvoiceId.slice(0, 12)}
                subtitle={formatDate(invoice.created)}
                fields={[
                  {
                    label: t('colAmount'),
                    value: formatCurrency(invoice.amountPaid, invoice.currency),
                  },
                  {
                    label: t('colStatus'),
                    value: tStatus(invoiceStatusKey(invoice.status)),
                  },
                ]}
                actions={
                  invoice.invoicePdfUrl ? (
                    <a
                      href={invoice.invoicePdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-[color:var(--tone-brand-fg)] hover:underline max-lg:min-h-11"
                    >
                      <Download className="h-4 w-4" />
                      {t('downloadLink')}
                    </a>
                  ) : (
                    // No PDF exists behind this row (e.g. stubbed/demo
                    // billing) — say so instead of rendering nothing, which
                    // read as a silently broken action (MOBILE.md §3b: the
                    // one primary action must always be legible, not absent).
                    <span
                      className="inline-flex items-center gap-1.5 text-text-tertiary"
                      data-testid={'invoice-no-pdf-' + invoice.id}
                    >
                      {t('noPdf')}
                    </span>
                  )
                }
              />
            ))}
          </DataCardStack>
        <DataTableScroller>
          <table className="w-full text-left text-sm">
            <thead className="text-text-tertiary">
              <tr>
                <th className="pb-2 pr-4 font-medium">{t('colNumber')}</th>
                <th className="pb-2 pr-4 font-medium">{t('colDate')}</th>
                <th className="pb-2 pr-4 font-medium">{t('colAmount')}</th>
                <th className="pb-2 pr-4 font-medium">{t('colStatus')}</th>
                <th className="pb-2 font-medium">{t('colPdf')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {invoices.map((invoice) => (
                <tr key={invoice.id}>
                  <td className="py-2 pr-4 text-text-primary">
                    {invoice.number ?? invoice.stripeInvoiceId.slice(0, 12)}
                  </td>
                  <td className="py-2 pr-4 text-text-secondary">
                    {formatDate(invoice.created)}
                  </td>
                  <td className="py-2 pr-4 text-text-primary">
                    {formatCurrency(invoice.amountPaid, invoice.currency)}
                  </td>
                  <td className="py-2 pr-4 text-text-secondary">
                    {tStatus(invoiceStatusKey(invoice.status))}
                  </td>
                  <td className="py-2">
                    {invoice.invoicePdfUrl ? (
                      <a
                        href={invoice.invoicePdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-[color:var(--tone-brand-fg)] hover:underline"
                      >
                        <Download className="h-4 w-4" />
                        {t('downloadLink')}
                      </a>
                    ) : (
                      <span
                        className="text-text-tertiary"
                        data-testid={'invoice-no-pdf-desktop-' + invoice.id}
                      >
                        {t('noPdf')}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </DataTableScroller>
        </>
      )}
    </Card>
  );
}
