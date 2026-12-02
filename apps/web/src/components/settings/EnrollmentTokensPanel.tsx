'use client';

import { useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import {
  AlertTriangle,
  Check,
  Copy,
  Lock,
  QrCode,
  Trash2,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { OrgRole } from '@vewport/shared-types';
import type { EnrollmentTokenSummary } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { env } from '@/lib/env';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  ENROLLMENT_TOKEN_LIMITS,
  createEnrollmentToken,
  listEnrollmentTokens,
  revokeEnrollmentToken,
} from '@/lib/organizations-api';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/shared/card';
import { Button } from '@/components/shared/button';
import { Badge } from '@/components/shared/badge';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

/**
 * Enrollment-tokens / no-code provisioning panel (pairing-redesign P3.4, web).
 *
 * An OWNER/ADMIN mints a one-time, expiring, org-scoped enrollment token; a
 * fresh player opened at `<playerUrl>?enroll=<token>` self-binds with NO
 * on-screen code. The minted plaintext token is shown exactly ONCE (the server
 * stores only its hash) — this panel surfaces it once as a copyable full deep
 * link with a clear "shown once" warning, alongside a list of active tokens
 * with a Revoke action.
 *
 * Role gate: OWNER/ADMIN only (mirrors {@link PairingSettingsCard}'s role check
 * and the server's `@Roles(OWNER, ADMIN)` on the management endpoints). A
 * non-OWNER/ADMIN sees an "Owner only" badge and the read-only explanation; the
 * generate form and the list are not rendered. This is defence-in-depth — the
 * API also rejects others 403.
 */

/** TTL presets offered in the expiry picker, expressed in seconds. */
const EXPIRY_PRESETS_SECONDS = [
  3_600, // 1 hour
  86_400, // 1 day (default)
  604_800, // 7 days
  2_592_000, // 30 days (server max)
] as const;

type ExpiryPreset = (typeof EXPIRY_PRESETS_SECONDS)[number];

interface MintedToken {
  id: string;
  deepLink: string;
  label: string | null;
  expiresAt: string;
  maxUses: number;
}

export function EnrollmentTokensPanel(): JSX.Element {
  const t = useTranslations('screens.pairing.enrollment');
  const tCommon = useTranslations('common');
  const getErrorMessage = useErrorMessage();
  const locale = useLocale();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);

  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const role = activeOrg?.role;
  const canManage = role === OrgRole.OWNER || role === OrgRole.ADMIN;

  const dateFmt = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    [locale],
  );
  const formatTimestamp = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '—';
    return dateFmt.format(date);
  };

  // Form state.
  const [label, setLabel] = useState('');
  const [expiresInSeconds, setExpiresInSeconds] = useState<ExpiryPreset>(
    ENROLLMENT_TOKEN_LIMITS.defaultExpiresInSeconds as ExpiryPreset,
  );
  const [maxUses, setMaxUses] = useState(
    String(ENROLLMENT_TOKEN_LIMITS.defaultMaxUses),
  );
  const [generating, setGenerating] = useState(false);

  // The single most-recently minted token (plaintext deep link shown once).
  const [minted, setMinted] = useState<MintedToken | null>(null);
  const [copied, setCopied] = useState(false);

  // List state.
  const [tokens, setTokens] = useState<EnrollmentTokenSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  useEffect(() => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    listEnrollmentTokens()
      .then((rows) => {
        if (cancelled) return;
        // Newest first; the API already sorts, sort defensively.
        setTokens(
          rows.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        );
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof ApiError ? error.message : getErrorMessage(error);
        setLoadError(message);
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeOrgId, canManage, getErrorMessage]);

  const buildDeepLink = (token: string): string =>
    env.playerUrl + '?enroll=' + encodeURIComponent(token);

  const parsedMaxUses = (): number => {
    const n = Number.parseInt(maxUses, 10);
    if (!Number.isFinite(n)) return ENROLLMENT_TOKEN_LIMITS.defaultMaxUses;
    return Math.min(
      ENROLLMENT_TOKEN_LIMITS.maxMaxUses,
      Math.max(ENROLLMENT_TOKEN_LIMITS.minMaxUses, n),
    );
  };

  const handleGenerate = async (): Promise<void> => {
    if (!canManage || generating) return;
    setGenerating(true);
    setCopied(false);
    const trimmedLabel = label.trim();
    try {
      const result = await createEnrollmentToken({
        label: trimmedLabel.length > 0 ? trimmedLabel : undefined,
        expiresInSeconds,
        maxUses: parsedMaxUses(),
      });
      setMinted({
        id: result.id,
        deepLink: buildDeepLink(result.token),
        label: result.label,
        expiresAt: result.expiresAt,
        maxUses: result.maxUses,
      });
      // Prepend the new (secret-free) summary so the list reflects it without a
      // refetch. usedAt/useCount start empty.
      setTokens((prev) => [
        {
          id: result.id,
          label: result.label,
          expiresAt: result.expiresAt,
          usedAt: null,
          useCount: 0,
          maxUses: result.maxUses,
          createdAt: new Date().toISOString(),
        },
        ...prev,
      ]);
      setLabel('');
      notify.success(t('toast.generated'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toast.generateFailed', { message }));
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async (): Promise<void> => {
    if (!minted) return;
    try {
      await navigator.clipboard.writeText(minted.deepLink);
      setCopied(true);
      notify.success(t('toast.copied'));
      window.setTimeout(() => setCopied(false), 2_000);
    } catch (error: unknown) {
      notify.error(t('toast.copyFailed', { message: getErrorMessage(error) }));
    }
  };

  const handleRevoke = async (id: string): Promise<void> => {
    if (!canManage || revokingId) return;
    setRevokingId(id);
    try {
      await revokeEnrollmentToken(id);
      setTokens((prev) => prev.filter((row) => row.id !== id));
      // If the just-revoked token is the one we are showing once, clear it too.
      setMinted((prev) => (prev?.id === id ? null : prev));
      notify.success(t('toast.revoked'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toast.revokeFailed', { message }));
    } finally {
      setRevokingId(null);
    }
  };

  const expiryOptions: ReadonlyArray<{ value: ExpiryPreset; label: string }> =
    EXPIRY_PRESETS_SECONDS.map((seconds) => ({
      value: seconds,
      label: t('expiry.option', { hours: Math.round(seconds / 3_600) }),
    }));

  return (
    <Card data-testid="enrollment-tokens-panel" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <QrCode className="h-6 w-6 shrink-0 text-accent-primary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!canManage && (
            <Badge
              tone="neutral"
              size="sm"
              className="shrink-0"
              icon={<Lock className="h-3.5 w-3.5" />}
            >
              {t('ownerAdminBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent>
        {!canManage ? (
          <p
            className="text-sm text-text-secondary"
            data-testid="enrollment-readonly-note"
          >
            {t('readOnlyNote')}
          </p>
        ) : (
          <div className="space-y-6">
            {/* Generate form */}
            <form
              className="space-y-4 rounded-md border border-border bg-bg-elevated p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleGenerate();
              }}
            >
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="enroll-label">{t('form.labelLabel')}</Label>
                  <Input
                    id="enroll-label"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={ENROLLMENT_TOKEN_LIMITS.maxLabelLength}
                    placeholder={t('form.labelPlaceholder')}
                    data-testid="enroll-label-input"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="enroll-expiry">{t('form.expiryLabel')}</Label>
                  <Select
                    id="enroll-expiry"
                    value={String(expiresInSeconds)}
                    onChange={(e) =>
                      setExpiresInSeconds(
                        Number(e.target.value) as ExpiryPreset,
                      )
                    }
                    data-testid="enroll-expiry-select"
                  >
                    {expiryOptions.map((opt) => (
                      <option key={opt.value} value={String(opt.value)}>
                        {opt.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="enroll-max-uses">
                    {t('form.maxUsesLabel')}
                  </Label>
                  <Input
                    id="enroll-max-uses"
                    type="number"
                    inputMode="numeric"
                    min={ENROLLMENT_TOKEN_LIMITS.minMaxUses}
                    max={ENROLLMENT_TOKEN_LIMITS.maxMaxUses}
                    value={maxUses}
                    onChange={(e) => setMaxUses(e.target.value)}
                    data-testid="enroll-max-uses-input"
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="submit"
                    disabled={generating}
                    className="w-full"
                    data-testid="enroll-generate-button"
                  >
                    {generating && (
                      <LoadingSpinner size={16} className="mr-2" />
                    )}
                    {t('form.generate')}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-text-tertiary">{t('form.hint')}</p>
            </form>

            {/* One-time secret reveal */}
            {minted && (
              <div
                className="space-y-3 rounded-md border border-[color:var(--tone-warning-bg)] bg-[color:var(--tone-warning-bg)] p-4"
                data-testid="enroll-minted-reveal"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle
                    className="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--tone-warning-fg)]"
                    aria-hidden="true"
                  />
                  <p className="text-sm font-medium text-[color:var(--tone-warning-fg)]">
                    {t('reveal.shownOnce')}
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="enroll-deeplink">
                    {t('reveal.deepLinkLabel')}
                  </Label>
                  <div className="flex items-stretch gap-2">
                    <Input
                      id="enroll-deeplink"
                      readOnly
                      value={minted.deepLink}
                      className="font-mono text-xs"
                      data-testid="enroll-deeplink-input"
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => void handleCopy()}
                      aria-label={t('reveal.copyAria')}
                      data-testid="enroll-copy-button"
                    >
                      {copied ? (
                        <Check className="h-4 w-4" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                      {copied ? tCommon('done') : t('reveal.copy')}
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-[color:var(--tone-warning-fg)]">
                  {t('reveal.deepLinkHint')}
                </p>
                <div className="rounded border border-border bg-bg-secondary p-3">
                  <p className="text-xs font-medium text-text-primary">
                    {t('vendors.title')}
                  </p>
                  <ul className="mt-1.5 space-y-1 text-xs text-text-secondary">
                    <li>{t('vendors.tizen')}</li>
                    <li>{t('vendors.webos')}</li>
                    <li>{t('vendors.android')}</li>
                  </ul>
                </div>
              </div>
            )}

            {/* Active tokens list */}
            <div className="space-y-2">
              <h4 className="text-sm font-medium text-text-primary">
                {t('list.title')}
              </h4>
              {loading ? (
                <div className="flex items-center justify-center py-6">
                  <LoadingSpinner size={20} label={t('list.loading')} />
                </div>
              ) : loadError ? (
                <Alert variant="error" title={t('list.loadErrorTitle')}>
                  {loadError}
                </Alert>
              ) : tokens.length === 0 ? (
                <div
                  className="rounded-md border border-dashed border-border px-4 py-8 text-center"
                  data-testid="enroll-empty"
                >
                  <p className="text-sm text-text-secondary">
                    {t('list.empty')}
                  </p>
                </div>
              ) : (
                <>
                  {/* Touch: card stack — the actions column sits last, so on a
                      phone "Revoke" was parked outside the scroll viewport
                      (MOBILE.md §4). */}
                  <DataCardStack data-testid="enroll-cards">
                    {tokens.map((row) => {
                      const exhausted = row.useCount >= row.maxUses;
                      const expired = new Date(row.expiresAt).getTime() <= Date.now();
                      const label =
                        row.label && row.label.length > 0 ? row.label : t('list.untitled');
                      return (
                        <DataCard
                          key={row.id}
                          data-testid="enroll-card"
                          title={label}
                          badge={
                            <Badge tone={exhausted ? 'neutral' : 'success'} size="sm">
                              {t('list.usesValue', { used: row.useCount, max: row.maxUses })}
                            </Badge>
                          }
                          fields={[
                            {
                              label: t('list.col.expires'),
                              value: expired ? (
                                <Badge tone="error" size="sm">
                                  {t('list.expired')}
                                </Badge>
                              ) : (
                                formatTimestamp(row.expiresAt)
                              ),
                            },
                            {
                              label: t('list.col.created'),
                              value: formatTimestamp(row.createdAt),
                            },
                          ]}
                          actions={
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleRevoke(row.id)}
                              disabled={revokingId === row.id}
                              // Deliberately NOT `enroll-revoke-button`: both
                              // breakpoint branches are in the DOM at once (CSS
                              // picks one), and jsdom applies no media queries,
                              // so a shared testid would make `getByTestId`
                              // ambiguous. The table keeps the original id.
                              data-testid="enroll-card-revoke-button"
                              aria-label={t('list.revokeAria', { label })}
                            >
                              {revokingId === row.id ? (
                                <LoadingSpinner size={14} className="mr-1" />
                              ) : (
                                <Trash2 className="h-3.5 w-3.5" />
                              )}
                              {t('list.revoke')}
                            </Button>
                          }
                        />
                      );
                    })}
                  </DataCardStack>
                  <DataTableScroller className="rounded-md border border-border">
                  <table className="w-full text-sm">
                    <thead className="border-b border-border bg-bg-tertiary text-left text-xs uppercase tracking-wide text-text-tertiary">
                      <tr>
                        <th className="px-4 py-3 font-medium">
                          {t('list.col.label')}
                        </th>
                        <th className="px-4 py-3 font-medium">
                          {t('list.col.uses')}
                        </th>
                        <th className="px-4 py-3 font-medium">
                          {t('list.col.expires')}
                        </th>
                        <th className="px-4 py-3 font-medium">
                          {t('list.col.created')}
                        </th>
                        <th className="px-4 py-3 text-right font-medium">
                          {t('list.col.actions')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {tokens.map((row) => {
                        const exhausted = row.useCount >= row.maxUses;
                        const expired =
                          new Date(row.expiresAt).getTime() <= Date.now();
                        return (
                          <tr
                            key={row.id}
                            className="border-b border-border last:border-b-0"
                            data-testid="enroll-row"
                          >
                            <td className="px-4 py-3 text-text-primary">
                              {row.label && row.label.length > 0 ? (
                                row.label
                              ) : (
                                <span className="text-text-tertiary">
                                  {t('list.untitled')}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <Badge
                                tone={exhausted ? 'neutral' : 'success'}
                                size="sm"
                              >
                                {t('list.usesValue', {
                                  used: row.useCount,
                                  max: row.maxUses,
                                })}
                              </Badge>
                            </td>
                            <td
                              className="px-4 py-3 text-text-secondary"
                              title={formatTimestamp(row.expiresAt)}
                            >
                              {expired ? (
                                <Badge tone="error" size="sm">
                                  {t('list.expired')}
                                </Badge>
                              ) : (
                                formatTimestamp(row.expiresAt)
                              )}
                            </td>
                            <td className="px-4 py-3 text-text-secondary">
                              {formatTimestamp(row.createdAt)}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void handleRevoke(row.id)}
                                disabled={revokingId === row.id}
                                data-testid="enroll-revoke-button"
                                aria-label={t('list.revokeAria', {
                                  label:
                                    row.label && row.label.length > 0
                                      ? row.label
                                      : t('list.untitled'),
                                })}
                              >
                                {revokingId === row.id ? (
                                  <LoadingSpinner size={14} className="mr-1" />
                                ) : (
                                  <Trash2 className="h-3.5 w-3.5" />
                                )}
                                {t('list.revoke')}
                              </Button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </DataTableScroller>
                </>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
