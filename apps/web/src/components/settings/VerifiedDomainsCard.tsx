'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { notify } from '@/lib/notify';
import { Check, Copy, Globe, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import {
  DOMAIN_ACCESS_MODES,
  type DomainAccessMode,
  OrgRole,
  type OrganizationAccessPolicyResponse,
  type OrganizationAccessRuleKind,
  type OrganizationAccessRuleResponse,
  type OrganizationDomainResponse,
} from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { cn } from '@/lib/utils';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import {
  addOrganizationDomain,
  deleteOrganizationDomain,
  listOrganizationDomains,
  verifyOrganizationDomain,
} from '@/lib/organization-domains-api';
import {
  addOrganizationAccessRule,
  deleteOrganizationAccessRule,
  getOrganizationAccessPolicy,
  isPlausibleAccessRulePattern,
  normalizeAccessRulePattern,
  updateDomainAccessMode,
} from '@/lib/organization-access-api';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { Alert } from '@/components/shared/alert';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { useConfirm } from '@/components/shared/confirm-dialog';

/**
 * Settings → Security → Verified domains.
 *
 * SECURITY: a verified domain is what authorizes this organization's identity
 * provider to vouch for a person. SAML JIT provisioning refuses to create a
 * user, or link an existing non-member, unless the org has proven DNS control
 * of that email's domain — this card is how that proof is established.
 *
 * The card deliberately makes the pending/verified distinction loud: an
 * unverified claim grants nothing, and a user who assumes otherwise will be
 * confused when SSO refuses a colleague. Sits directly below
 * {@link SamlSettingsCard}, which is the feature that depends on it.
 */
export function VerifiedDomainsCard(): JSX.Element {
  const t = useTranslations('settings.verifiedDomains');
  const tToast = useTranslations('settings.verifiedDomains.toasts');
  const getErrorMessage = useErrorMessage();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const isManager =
    activeOrg?.role === OrgRole.OWNER || activeOrg?.role === OrgRole.ADMIN;

  const { confirm, confirmElement } = useConfirm();
  const qc = useQueryClient();

  const [newDomain, setNewDomain] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // TanStack Query, keyed by the active org, so switching orgs starts a fresh
  // query and a slow response for the previous org can never clobber the new
  // one (the hand-rolled useEffect+setState this replaced had exactly that
  // cross-org race). Repo rule: client data fetching goes through TanStack
  // Query, never a useEffect fetch.
  const queryKey = ['organization-domains', activeOrgId] as const;
  const {
    data: domains = [],
    isLoading,
    error: loadError,
  } = useQuery<OrganizationDomainResponse[], Error>({
    queryKey,
    queryFn: listOrganizationDomains,
    enabled: isManager,
    staleTime: 60_000,
  });

  const toastError = (error: unknown): void => {
    notify.error(
      error instanceof ApiError ? error.message : getErrorMessage(error),
    );
  };

  const addMutation = useMutation({
    mutationFn: (domain: string) => addOrganizationDomain({ domain }),
    onSuccess: (created) => {
      qc.setQueryData<OrganizationDomainResponse[]>(queryKey, (prev = []) => [
        ...prev.filter((d) => d.id !== created.id),
        created,
      ]);
      setNewDomain('');
      notify.success(tToast('added', { domain: created.domain }));
    },
    onError: toastError,
  });

  const verifyMutation = useMutation({
    mutationFn: (id: string) => verifyOrganizationDomain(id),
    onSuccess: (verified) => {
      qc.setQueryData<OrganizationDomainResponse[]>(queryKey, (prev = []) =>
        prev.map((d) => (d.id === verified.id ? verified : d)),
      );
      // Verifying a domain can ARM the access policy — refetch its state so
      // the section below (and the /team notice) stop claiming inertness.
      void qc.invalidateQueries({
        queryKey: ['organization-access-policy', activeOrgId],
      });
      notify.success(tToast('verified', { domain: verified.domain }));
    },
    // A missing record is the NORMAL state while DNS propagates, so this is
    // informational rather than an error the user did something wrong to get.
    onError: toastError,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteOrganizationDomain(id),
    onSuccess: (_void, id) => {
      qc.setQueryData<OrganizationDomainResponse[]>(queryKey, (prev = []) =>
        prev.filter((d) => d.id !== id),
      );
      // Removing the last verified domain DISARMS the access policy — refetch
      // so the section's inert warning reappears immediately.
      void qc.invalidateQueries({
        queryKey: ['organization-access-policy', activeOrgId],
      });
    },
    onError: toastError,
  });

  const adding = addMutation.isPending;
  // Which row a per-row action is mutating, so only that row's buttons disable.
  const busyId =
    (verifyMutation.isPending ? verifyMutation.variables : undefined) ??
    (deleteMutation.isPending ? deleteMutation.variables : undefined) ??
    null;

  const handleAdd = (): void => {
    const value = newDomain.trim();
    if (!value || adding) return;
    addMutation.mutate(value);
  };

  const handleVerify = (row: OrganizationDomainResponse): void => {
    verifyMutation.mutate(row.id);
  };

  const handleDelete = async (row: OrganizationDomainResponse): Promise<void> => {
    const ok = await confirm({
      title: t('remove.title'),
      body: t('remove.description', { domain: row.domain }),
      confirmLabel: t('remove.confirm'),
      destructive: true,
    });
    if (!ok) return;
    deleteMutation.mutate(row.id, {
      onSuccess: () => notify.success(tToast('removed', { domain: row.domain })),
    });
  };

  const handleCopy = async (row: OrganizationDomainResponse): Promise<void> => {
    try {
      await navigator.clipboard.writeText(row.verificationToken);
      setCopiedId(row.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      notify.error(tToast('copyFailed'));
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Globe className="h-5 w-5" aria-hidden="true" />
          {t('title')}
        </CardTitle>
        <CardDescription>{t('description')}</CardDescription>
      </CardHeader>

      <CardContent className="space-y-6">
        {!isManager ? (
          <Alert variant="info">{t('managerOnly')}</Alert>
        ) : isLoading ? (
          <div className="flex justify-center py-6">
            <LoadingSpinner />
          </div>
        ) : loadError ? (
          <Alert variant="error">
            {loadError instanceof ApiError
              ? loadError.message
              : getErrorMessage(loadError)}
          </Alert>
        ) : (
          <>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <FormField label={t('form.label')} className="flex-1">
                {(fieldProps) => (
                  <Input
                    {...fieldProps}
                    value={newDomain}
                    onChange={(e) => setNewDomain(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAdd();
                      }
                    }}
                    placeholder={t('form.placeholder')}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={adding}
                  />
                )}
              </FormField>
              <Button
                type="button"
                onClick={() => void handleAdd()}
                disabled={adding || newDomain.trim().length === 0}
              >
                {adding ? t('form.adding') : t('form.add')}
              </Button>
            </div>

            {domains.length === 0 ? (
              <Alert variant="info">{t('empty')}</Alert>
            ) : (
              <ul className="space-y-4">
                {domains.map((row) => (
                  <li
                    key={row.id}
                    className="rounded-lg border border-[color:var(--border-1)] p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[color:var(--text-primary)]">
                          {row.domain}
                        </span>
                        {row.verified ? (
                          <Badge
                            tone="success"
                            icon={
                              <ShieldCheck
                                className="h-3.5 w-3.5"
                                aria-hidden="true"
                              />
                            }
                          >
                            {t('status.verified')}
                          </Badge>
                        ) : (
                          <Badge tone="warning">{t('status.pending')}</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {!row.verified && (
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => void handleVerify(row)}
                            disabled={busyId === row.id}
                          >
                            {busyId === row.id
                              ? t('actions.verifying')
                              : t('actions.verify')}
                          </Button>
                        )}
                        <Button
                          type="button"
                          variant="ghost"
                          aria-label={t('actions.remove')}
                          onClick={() => void handleDelete(row)}
                          disabled={busyId === row.id}
                        >
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>

                    {!row.verified && (
                      <div className="mt-4 space-y-3 rounded-md bg-[color:var(--surface-2)] p-3">
                        <p className="text-sm text-[color:var(--text-secondary)]">
                          {t('instructions')}
                        </p>
                        <dl className="space-y-2 text-sm">
                          <div>
                            <dt className="text-[color:var(--text-secondary)]">
                              {t('record.type')}
                            </dt>
                            <dd className="font-mono text-[color:var(--text-primary)]">
                              TXT
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[color:var(--text-secondary)]">
                              {t('record.host')}
                            </dt>
                            <dd className="break-all font-mono text-[color:var(--text-primary)]">
                              {row.verificationHost}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[color:var(--text-secondary)]">
                              {t('record.value')}
                            </dt>
                            <dd className="flex items-start gap-2">
                              <code className="break-all font-mono text-[color:var(--text-primary)]">
                                {row.verificationToken}
                              </code>
                              <Button
                                type="button"
                                variant="ghost"
                                aria-label={t('actions.copy')}
                                onClick={() => void handleCopy(row)}
                              >
                                {copiedId === row.id ? (
                                  <Check
                                    className="h-4 w-4"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Copy className="h-4 w-4" aria-hidden="true" />
                                )}
                              </Button>
                            </dd>
                          </div>
                        </dl>
                        <p className="text-sm text-[color:var(--text-secondary)]">
                          {t('propagation')}
                        </p>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}

            <Alert variant="info">{t('whyItMatters')}</Alert>

            <AccessPolicySection activeOrgId={activeOrgId} />
          </>
        )}
      </CardContent>
      {confirmElement}
    </Card>
  );
}

interface AccessPolicySectionProps {
  activeOrgId: string | null;
}

/**
 * Domain access policy (ADR 176), rendered inside {@link VerifiedDomainsCard}
 * because the policy is powered by the verified domains above it.
 *
 * Three modes on `organizations.domainAccessMode`:
 *  - off       — no restrictions.
 *  - allowlist — invites/accepts allowed only for verified-domain emails or
 *                emails/domains matching an `allow` entry.
 *  - blocklist — invites/accepts refused for emails/domains matching a
 *                `block` entry.
 *
 * Whatever the mode, the policy is INERT until a domain is VERIFIED — the
 * loud warning below the selector says so whenever mode != off with zero
 * verified domains, so an owner can never believe an unarmed policy is
 * protecting the workspace. Only rendered inside the card's isManager branch
 * (OWNER/ADMIN — the same tier the API enforces on mode + entries).
 */
function AccessPolicySection({
  activeOrgId,
}: AccessPolicySectionProps): JSX.Element {
  const t = useTranslations('settings.verifiedDomains.accessPolicy');
  const getErrorMessage = useErrorMessage();
  const qc = useQueryClient();

  const [newPattern, setNewPattern] = useState('');
  const [patternError, setPatternError] = useState<string | null>(null);

  // One round-trip serves the whole section: mode + `armed` (the SERVER's
  // word on whether ≥1 domain is verified — never re-derived client-side, so
  // the inert warning can't disagree with what the API will enforce) + rules.
  const policyQueryKey = ['organization-access-policy', activeOrgId] as const;
  const policyQuery = useQuery<OrganizationAccessPolicyResponse, Error>({
    queryKey: policyQueryKey,
    queryFn: getOrganizationAccessPolicy,
    staleTime: 60_000,
  });

  const toastError = (error: unknown): void => {
    notify.error(
      error instanceof ApiError ? error.message : getErrorMessage(error),
    );
  };

  const modeMutation = useMutation({
    mutationFn: (mode: DomainAccessMode) => updateDomainAccessMode(mode),
    // PATCH returns the full refreshed policy — replace the cache with it.
    onSuccess: (policy) => {
      qc.setQueryData<OrganizationAccessPolicyResponse>(policyQueryKey, policy);
      notify.success(t('toasts.modeSaved'));
    },
    onError: toastError,
  });

  const addRuleMutation = useMutation({
    mutationFn: (payload: {
      rule: OrganizationAccessRuleKind;
      pattern: string;
    }) => addOrganizationAccessRule(payload),
    onSuccess: (created) => {
      qc.setQueryData<OrganizationAccessPolicyResponse>(
        policyQueryKey,
        (prev) =>
          prev && {
            ...prev,
            rules: [...prev.rules.filter((r) => r.id !== created.id), created],
          },
      );
      setNewPattern('');
      notify.success(t('toasts.ruleAdded', { pattern: created.pattern }));
    },
    onError: toastError,
  });

  const deleteRuleMutation = useMutation({
    mutationFn: (rule: OrganizationAccessRuleResponse) =>
      deleteOrganizationAccessRule(rule.id),
    onSuccess: (_void, rule) => {
      qc.setQueryData<OrganizationAccessPolicyResponse>(
        policyQueryKey,
        (prev) =>
          prev && {
            ...prev,
            rules: prev.rules.filter((r) => r.id !== rule.id),
          },
      );
      notify.success(t('toasts.ruleRemoved', { pattern: rule.pattern }));
    },
    onError: toastError,
  });

  // Until the policy loads, treat the mode as unknown and keep controls quiet.
  const mode: DomainAccessMode = policyQuery.data?.mode ?? 'off';
  const armed = policyQuery.data?.armed ?? false;
  const savingMode = modeMutation.isPending;
  // Allowlist manages `allow` entries; blocklist manages `block` entries. The
  // other kind's entries persist server-side but are not shown, so the list
  // always matches what the selected mode actually enforces.
  const activeKind: OrganizationAccessRuleKind =
    mode === 'blocklist' ? 'block' : 'allow';
  const rules = policyQuery.data?.rules ?? [];
  const visibleRules = rules
    .filter((r) => r.rule === activeKind)
    .sort((a, b) => a.pattern.localeCompare(b.pattern));

  const handleModeChange = (next: DomainAccessMode): void => {
    if (savingMode || next === mode) return;
    modeMutation.mutate(next);
  };

  const handleAddRule = (): void => {
    if (addRuleMutation.isPending) return;
    const pattern = normalizeAccessRulePattern(newPattern);
    if (pattern.length === 0) return;
    if (!isPlausibleAccessRulePattern(pattern)) {
      setPatternError(t('rules.invalid'));
      return;
    }
    setPatternError(null);
    addRuleMutation.mutate({ rule: activeKind, pattern });
  };

  return (
    <section
      className="space-y-4 border-t border-[color:var(--border-1)] pt-6"
      data-testid="domain-access-policy"
    >
      <div>
        <h3 className="text-sm font-semibold text-[color:var(--text-primary)]">
          {t('title')}
        </h3>
        <p className="mt-1 text-sm text-[color:var(--text-secondary)]">
          {t('description')}
        </p>
      </div>

      {policyQuery.isLoading ? (
        <div className="flex justify-center py-4">
          <LoadingSpinner />
        </div>
      ) : policyQuery.error ? (
        <Alert variant="error">{getErrorMessage(policyQuery.error)}</Alert>
      ) : (
        <>
          <fieldset>
            <legend className="sr-only">{t('title')}</legend>
            <div className="space-y-2">
              {DOMAIN_ACCESS_MODES.map((option) => (
                <label
                  key={option}
                  className={cn(
                    'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
                    mode === option
                      ? 'border-accent-primary bg-accent-primary/5'
                      : 'border-[color:var(--border-1)] hover:border-border-focus',
                    savingMode && 'cursor-not-allowed opacity-60',
                  )}
                >
                  <input
                    type="radio"
                    name="domain-access-mode"
                    value={option}
                    checked={mode === option}
                    onChange={() => handleModeChange(option)}
                    disabled={savingMode}
                    data-testid={`domain-access-mode-${option}`}
                    className="mt-1"
                  />
                  <div>
                    <p className="text-sm font-medium text-[color:var(--text-primary)]">
                      {t(`modes.${option}.label`)}
                    </p>
                    <p className="text-xs text-[color:var(--text-secondary)]">
                      {t(`modes.${option}.description`)}
                    </p>
                  </div>
                </label>
              ))}
            </div>
          </fieldset>

          {mode !== 'off' && !armed && (
            <div data-testid="domain-policy-inert-hint">
              <Alert variant="warning">{t('inertHint')}</Alert>
            </div>
          )}

          {mode !== 'off' && (
            <div className="space-y-3">
              <p className="text-sm font-medium text-[color:var(--text-primary)]">
                {activeKind === 'allow'
                  ? t('rules.allowLabel')
                  : t('rules.blockLabel')}
              </p>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <FormField
                  label={t('rules.inputLabel')}
                  error={patternError ?? undefined}
                  className="flex-1"
                >
                  {(fieldProps) => (
                    <Input
                      {...fieldProps}
                      value={newPattern}
                      onChange={(e) => {
                        setNewPattern(e.target.value);
                        if (patternError) setPatternError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddRule();
                        }
                      }}
                      placeholder={t('rules.placeholder')}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={addRuleMutation.isPending}
                      data-testid="domain-policy-rule-input"
                    />
                  )}
                </FormField>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleAddRule}
                  disabled={
                    addRuleMutation.isPending ||
                    newPattern.trim().length === 0
                  }
                  data-testid="domain-policy-rule-add"
                >
                  {addRuleMutation.isPending
                    ? t('rules.adding')
                    : t('rules.add')}
                </Button>
              </div>

              {visibleRules.length === 0 ? (
                <p className="text-sm text-[color:var(--text-secondary)]">
                  {activeKind === 'allow'
                    ? t('rules.emptyAllow')
                    : t('rules.emptyBlock')}
                </p>
              ) : (
                <ul className="space-y-2" data-testid="domain-policy-rules-list">
                  {visibleRules.map((rule) => (
                    <li
                      key={rule.id}
                      data-testid={`domain-policy-rule-${rule.id}`}
                      className="flex items-center justify-between gap-3 rounded-md border border-[color:var(--border-1)] px-3 py-2"
                    >
                      <span className="break-all font-mono text-sm text-[color:var(--text-primary)]">
                        {rule.pattern}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        aria-label={t('rules.remove')}
                        onClick={() => deleteRuleMutation.mutate(rule)}
                        disabled={
                          deleteRuleMutation.isPending &&
                          deleteRuleMutation.variables?.id === rule.id
                        }
                        data-testid={`domain-policy-rule-remove-${rule.id}`}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
