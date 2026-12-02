'use client';

import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { Check, Copy, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  OrgRole,
  type SamlConnectionResponse,
  type UpsertSamlConnectionRequest,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { env } from '@/lib/env';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  deleteSamlConnection,
  getSamlConnection,
  updateSamlConnection,
} from '@/lib/saml-api';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Select } from '@/components/shared/select';
import { Textarea } from '@/components/shared/textarea';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Checkbox } from '@/components/shared/checkbox';

/** The JIT-assignable roles, in least-to-most-privileged order. */
const JIT_ROLES = [OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN] as const;

interface FormValues {
  enabled: boolean;
  idpEntityId: string;
  idpSsoUrl: string;
  idpCertificate: string;
  defaultRole: (typeof JIT_ROLES)[number];
}

/**
 * Settings → SAML SSO section.
 *
 * DARK by default: SAML is fully implemented but not offered yet, so the
 * card renders nothing unless `NEXT_PUBLIC_SAML_ENABLED=true`
 * ({@link env.samlEnabled}). The gate lives in this exported wrapper — not
 * in the page — so every mount of the card is covered and the inner
 * component's hooks never run while the feature is dark.
 */
export function SamlSettingsCard(): JSX.Element | null {
  if (!env.samlEnabled) return null;
  return <SamlSettingsCardInner />;
}

/**
 * The actual SAML SSO editor.
 *
 * Lets an OWNER / ADMIN connect the organization's identity provider
 * (Okta, Azure AD / Entra, OneLogin, …) so users sign in with corporate
 * credentials. Mirrors the {@link WebhooksSettingsCard} structure — a
 * Card wrapping a form.
 *
 * The card has three states:
 *  - **not plan-eligible** — the org is below the Business plan; an
 *    upgrade-gated panel replaces the form.
 *  - **loading** — the connection is being fetched.
 *  - **form** — the connection editor plus a read-only, copyable panel
 *    of the SP-side values (ACS URL, metadata URL, entity ID) the
 *    customer's IdP admin needs.
 */
function SamlSettingsCardInner(): JSX.Element {
  const t = useTranslations('settings.samlSso');
  const tErr = useTranslations('settings.samlSso.errors');
  const tToast = useTranslations('settings.samlSso.toasts');
  const tRole = useTranslations('settings.samlSso.roles');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isManager =
    activeOrg?.role === OrgRole.OWNER || activeOrg?.role === OrgRole.ADMIN;

  const { confirm, confirmElement } = useConfirm();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [data, setData] = useState<SamlConnectionResponse | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const schema = useMemo(
    () =>
      z.object({
        enabled: z.boolean(),
        idpEntityId: z
          .string()
          .trim()
          .min(1, tErr('entityIdRequired'))
          .max(1024, tErr('entityIdTooLong')),
        idpSsoUrl: z
          .string()
          .trim()
          .min(1, tErr('ssoUrlRequired'))
          .url(tErr('ssoUrlInvalid'))
          .max(2048, tErr('ssoUrlTooLong')),
        idpCertificate: z
          .string()
          .trim()
          .min(1, tErr('certificateRequired'))
          .max(16384, tErr('certificateTooLong')),
        defaultRole: z.enum([OrgRole.VIEWER, OrgRole.EDITOR, OrgRole.ADMIN]),
      }),
    [tErr],
  );

  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<FormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: {
      enabled: false,
      idpEntityId: '',
      idpSsoUrl: '',
      idpCertificate: '',
      defaultRole: OrgRole.VIEWER,
    },
  });

  /** Resets the form from a fetched/updated connection response. */
  const applyResponse = (res: SamlConnectionResponse): void => {
    setData(res);
    reset({
      enabled: res.connection?.enabled ?? false,
      idpEntityId: res.connection?.idpEntityId ?? '',
      idpSsoUrl: res.connection?.idpSsoUrl ?? '',
      idpCertificate: res.connection?.idpCertificate ?? '',
      defaultRole:
        res.connection?.defaultRole &&
        JIT_ROLES.includes(
          res.connection.defaultRole as (typeof JIT_ROLES)[number],
        )
          ? (res.connection.defaultRole as (typeof JIT_ROLES)[number])
          : OrgRole.VIEWER,
    });
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    getSamlConnection()
      .then((res) => {
        if (!cancelled) applyResponse(res);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof ApiError
            ? error.message
            : getErrorMessage(error);
        setLoadError(message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // applyResponse / reset are stable for the lifetime of the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOrgId]);

  const onSubmit = handleSubmit(async (values) => {
    const payload: UpsertSamlConnectionRequest = {
      enabled: values.enabled,
      idpEntityId: values.idpEntityId.trim(),
      idpSsoUrl: values.idpSsoUrl.trim(),
      idpCertificate: values.idpCertificate.trim(),
      defaultRole: values.defaultRole,
    };
    try {
      const res = await updateSamlConnection(payload);
      applyResponse(res);
      notify.success(tToast('saved'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('saveFailed', { message }));
    }
  });

  const handleDelete = async (): Promise<void> => {
    const confirmed = await confirm({
      title: t('deleteDialog.title'),
      body: t('deleteDialog.body'),
      confirmLabel: t('deleteDialog.confirm'),
      destructive: true,
    });
    if (!confirmed) return;
    setDeleting(true);
    try {
      await deleteSamlConnection();
      const res = await getSamlConnection();
      applyResponse(res);
      notify.success(tToast('deleted'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(tToast('deleteFailed', { message }));
    } finally {
      setDeleting(false);
    }
  };

  const handleCopy = async (field: string, value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      notify.error(tToast('copyFailed'));
    }
  };

  const enabledWatched = watch('enabled');
  const hasConnection = Boolean(data?.connection);
  const planEligible = data?.planEligible ?? false;

  return (
    <Card data-testid="saml-settings-card">
      {confirmElement}
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="mt-0.5 h-6 w-6 shrink-0 text-accent-primary" />
            <div className="min-w-0">
              <CardTitle>{t('title')}</CardTitle>
              <CardDescription>{t('description')}</CardDescription>
            </div>
          </div>
          {!isManager && (
            <Badge
              tone="neutral"
              size="sm"
              className="shrink-0"
              icon={<Lock className="h-3.5 w-3.5" />}
            >
              {t('adminOnlyBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-8">
            <LoadingSpinner size={20} label={t('loading')} />
          </div>
        ) : loadError ? (
          <Alert variant="error" title={t('loadErrorTitle')}>
            {loadError}
          </Alert>
        ) : !planEligible ? (
          <div
            className="rounded-md border border-dashed border-border px-4 py-8 text-center"
            data-testid="saml-upgrade-gate"
          >
            <KeyRound className="mx-auto mb-3 h-7 w-7 text-text-tertiary" />
            <p className="text-sm font-medium text-text-primary">
              {t('upgrade.title')}
            </p>
            <p className="mx-auto mt-1 max-w-prose text-sm text-text-secondary">
              {t('upgrade.body')}
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Service-provider coordinates the customer's IdP needs. */}
            {data?.serviceProvider && (
              <div
                className="space-y-3 rounded-md border border-border bg-bg-tertiary/40 p-4"
                data-testid="saml-sp-panel"
              >
                <p className="text-sm font-medium text-text-primary">
                  {t('sp.title')}
                </p>
                <p className="text-xs text-text-secondary">
                  {t('sp.description')}
                </p>
                <CopyableRow
                  label={t('sp.entityId')}
                  value={data.serviceProvider.entityId}
                  copied={copiedField === 'entityId'}
                  copyLabel={t('sp.copy')}
                  copiedLabel={t('sp.copied')}
                  onCopy={() =>
                    handleCopy('entityId', data.serviceProvider.entityId)
                  }
                />
                <CopyableRow
                  label={t('sp.acsUrl')}
                  value={data.serviceProvider.acsUrl}
                  copied={copiedField === 'acsUrl'}
                  copyLabel={t('sp.copy')}
                  copiedLabel={t('sp.copied')}
                  onCopy={() =>
                    handleCopy('acsUrl', data.serviceProvider.acsUrl)
                  }
                />
                <CopyableRow
                  label={t('sp.metadataUrl')}
                  value={data.serviceProvider.metadataUrl}
                  copied={copiedField === 'metadataUrl'}
                  copyLabel={t('sp.copy')}
                  copiedLabel={t('sp.copied')}
                  onCopy={() =>
                    handleCopy('metadataUrl', data.serviceProvider.metadataUrl)
                  }
                />
              </div>
            )}

            <form onSubmit={onSubmit} className="space-y-4" noValidate>
              {/* Touch floor on the label, not the box (MOBILE.md §3) —
                  see the note in `shared/checkbox.tsx`. `Checkbox` is used
                  directly rather than `CheckboxField` so react-hook-form's
                  `register` ref reaches the input through `forwardRef`. */}
              <label className="flex items-start gap-3 max-lg:min-h-11">
                <Checkbox
                  className="mt-0.5"
                  disabled={!isManager}
                  data-testid="saml-enabled-toggle"
                  {...register('enabled')}
                />
                <span>
                  <span className="block text-sm font-medium text-text-primary">
                    {t('fields.enabled.label')}
                  </span>
                  <span className="block text-xs text-text-secondary">
                    {t('fields.enabled.hint')}
                  </span>
                </span>
              </label>

              <FormField
                label={t('fields.entityId.label')}
                hint={t('fields.entityId.hint')}
                error={errors.idpEntityId?.message}
                required
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="text"
                    placeholder={t('fields.entityId.placeholder')}
                    error={Boolean(errors.idpEntityId)}
                    disabled={!isManager}
                    data-testid="saml-entity-id-input"
                    {...register('idpEntityId')}
                  />
                )}
              </FormField>

              <FormField
                label={t('fields.ssoUrl.label')}
                hint={t('fields.ssoUrl.hint')}
                error={errors.idpSsoUrl?.message}
                required
              >
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    type="url"
                    placeholder={t('fields.ssoUrl.placeholder')}
                    error={Boolean(errors.idpSsoUrl)}
                    disabled={!isManager}
                    data-testid="saml-sso-url-input"
                    {...register('idpSsoUrl')}
                  />
                )}
              </FormField>

              <FormField
                label={t('fields.certificate.label')}
                hint={t('fields.certificate.hint')}
                error={errors.idpCertificate?.message}
                required
              >
                {(fieldProps) => (
                  <Textarea
                    {...fieldProps}
                    rows={6}
                    spellCheck={false}
                    placeholder={t('fields.certificate.placeholder')}
                    className="font-mono text-xs"
                    error={Boolean(errors.idpCertificate)}
                    disabled={!isManager}
                    data-testid="saml-certificate-input"
                    {...register('idpCertificate')}
                  />
                )}
              </FormField>

              <FormField
                label={t('fields.defaultRole.label')}
                hint={t('fields.defaultRole.hint')}
                error={errors.defaultRole?.message}
                required
              >
                {(fieldProps) => (
                  <Select
                    {...fieldProps}
                    disabled={!isManager}
                    data-testid="saml-default-role-select"
                    {...register('defaultRole')}
                  >
                    {JIT_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {tRole(role)}
                      </option>
                    ))}
                  </Select>
                )}
              </FormField>

              {enabledWatched && (
                <Alert variant="info" title={t('enabledNoticeTitle')}>
                  {t('enabledNoticeBody')}
                </Alert>
              )}

              {isManager && (
                <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                  {hasConnection && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="md"
                      onClick={handleDelete}
                      disabled={deleting || isSubmitting}
                      data-testid="saml-delete-button"
                    >
                      {deleting ? (
                        <>
                          <LoadingSpinner size={16} />
                          <span>{t('deleting')}</span>
                        </>
                      ) : (
                        t('delete')
                      )}
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant="primary"
                    size="md"
                    disabled={!isDirty || isSubmitting || deleting}
                    data-testid="saml-save-button"
                  >
                    {isSubmitting ? (
                      <>
                        <LoadingSpinner size={16} />
                        <span>{t('saving')}</span>
                      </>
                    ) : (
                      t('save')
                    )}
                  </Button>
                </div>
              )}
            </form>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** A labelled, read-only value with a copy-to-clipboard button. */
function CopyableRow({
  label,
  value,
  copied,
  copyLabel,
  copiedLabel,
  onCopy,
}: {
  label: string;
  value: string;
  copied: boolean;
  copyLabel: string;
  copiedLabel: string;
  onCopy: () => void;
}): JSX.Element {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-text-secondary">{label}</p>
      <div className="flex items-stretch gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-border bg-bg-secondary px-3 py-2 font-mono text-xs text-text-primary">
          {value}
        </code>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onCopy}
          aria-label={copied ? copiedLabel : copyLabel}
        >
          {copied ? (
            <Check className="h-4 w-4 text-status-success" />
          ) : (
            <Copy className="h-4 w-4" />
          )}
          <span>{copied ? copiedLabel : copyLabel}</span>
        </Button>
      </div>
    </div>
  );
}
