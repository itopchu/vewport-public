'use client';

import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { MapPin, Pencil, Plus, Star, Trash2, Lock } from 'lucide-react';
import { OrgRole, type Site } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { SUPPORTED_TIMEZONES } from '@/lib/organizations-api';
import {
  useSitesQuery,
  useCreateSite,
  useUpdateSite,
  useMakeDefaultSite,
  useDeleteSite,
} from '@/hooks/useSites';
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
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { useConfirm } from '@/components/shared/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';

interface SiteFormValues {
  name: string;
  timezone: string;
}

/**
 * Sites (locations) CRUD surface for the Settings shell. Mirrors
 * {@link OrganizationSettingsCard}'s layout, loading/error/empty states, and
 * shared form/dialog primitives. Create / rename / make-default / delete are
 * gated to OWNER/ADMIN (matching the API's `@Roles`); a read-only viewer sees
 * the list with the actions hidden behind an "owners & admins only" badge.
 */
export function SitesSettingsCard(): JSX.Element {
  const t = useTranslations('settings.sites');
  const getErrorMessage = useErrorMessage();
  const { data: sites, isLoading, isError, error, refetch: refetchSites } = useSitesQuery();

  const activeOrgId = useAuthStore((state) => state.activeOrgId);
  const organizations = useAuthStore((state) => state.organizations);
  const activeOrg = organizations.find((o) => o.id === activeOrgId) ?? null;
  const canManage =
    activeOrg?.role === OrgRole.OWNER || activeOrg?.role === OrgRole.ADMIN;

  const createMutation = useCreateSite();
  const makeDefaultMutation = useMakeDefaultSite();
  const deleteMutation = useDeleteSite();
  const { confirm, confirmElement } = useConfirm();

  const [editing, setEditing] = useState<Site | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [pendingDefaultId, setPendingDefaultId] = useState<string | null>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);

  const openCreate = (): void => {
    setEditing(null);
    setEditorOpen(true);
  };
  const openEdit = (site: Site): void => {
    setEditing(site);
    setEditorOpen(true);
  };

  const handleMakeDefault = async (site: Site): Promise<void> => {
    if (site.isDefault) return;
    setPendingDefaultId(site.id);
    try {
      await makeDefaultMutation.mutateAsync(site.id);
      notify.success(t('toasts.madeDefault', { name: site.name }));
    } catch (err: unknown) {
      const message = err instanceof ApiError ? err.message : getErrorMessage(err);
      notify.error(t('toasts.makeDefaultFailed', { message }));
    } finally {
      setPendingDefaultId(null);
    }
  };

  const handleDelete = async (site: Site): Promise<void> => {
    const ok = await confirm({
      title: t('delete.confirmTitle', { name: site.name }),
      body: t('delete.confirmBody'),
      confirmLabel: t('delete.confirmLabel'),
      destructive: true,
    });
    if (!ok) return;
    setPendingDeleteId(site.id);
    try {
      await deleteMutation.mutateAsync(site.id);
      notify.success(t('toasts.deleted', { name: site.name }));
    } catch (err: unknown) {
      // The API answers 409 with a human-readable message when the site is the
      // default or still owns screens — surface it verbatim so the operator
      // knows to move the screens first.
      const message = err instanceof ApiError ? err.message : getErrorMessage(err);
      notify.error(t('toasts.deleteFailed', { message }));
    } finally {
      setPendingDeleteId(null);
    }
  };

  return (
    <Card data-testid="settings-sites-card">
      <CardHeader>
        <div className="flex items-start gap-3">
          <MapPin className="h-6 w-6 shrink-0 text-accent-primary" aria-hidden />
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
              {t('manageOnlyBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {confirmElement}

        {isLoading ? (
          <div className="flex items-center justify-center py-6">
            <LoadingSpinner size={20} label={t('loading')} />
          </div>
        ) : isError ? (
          <QueryError
            testId="sites-error"
            error={error}
            onRetry={() => void refetchSites()}
          />
        ) : (
          <div className="space-y-4">
            {canManage && (
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={openCreate}
                  data-testid="settings-sites-create"
                >
                  <Plus className="h-4 w-4" aria-hidden />
                  {t('actions.create')}
                </Button>
              </div>
            )}

            {!sites || sites.length === 0 ? (
              <div className="rounded-md border border-dashed border-border bg-bg-tertiary/40 px-6 py-10 text-center">
                <p className="text-sm text-text-secondary">{t('empty.body')}</p>
              </div>
            ) : (
              <ul className="space-y-2" data-testid="settings-sites-list">
                {sites.map((site) => {
                  const busyDefault =
                    pendingDefaultId === site.id && makeDefaultMutation.isPending;
                  const busyDelete =
                    pendingDeleteId === site.id && deleteMutation.isPending;
                  return (
                    <li
                      key={site.id}
                      className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-bg-tertiary/40 px-3 py-2.5"
                      data-testid={`settings-site-row-${site.id}`}
                    >
                      <MapPin
                        className="h-4 w-4 shrink-0 text-text-tertiary"
                        aria-hidden
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-text-primary">
                            {site.name}
                          </span>
                          {site.isDefault && (
                            <Badge tone="brand" size="xs">
                              {t('defaultBadge')}
                            </Badge>
                          )}
                        </div>
                        {site.timezone && (
                          <p className="mt-0.5 truncate text-xs text-text-tertiary">
                            {site.timezone}
                          </p>
                        )}
                      </div>

                      {canManage && (
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => openEdit(site)}
                            data-testid={`settings-site-edit-${site.id}`}
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden />
                            {t('actions.rename')}
                          </Button>
                          {!site.isDefault && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => void handleMakeDefault(site)}
                              disabled={busyDefault}
                              data-testid={`settings-site-make-default-${site.id}`}
                            >
                              <Star className="h-3.5 w-3.5" aria-hidden />
                              {busyDefault
                                ? t('actions.makingDefault')
                                : t('actions.makeDefault')}
                            </Button>
                          )}
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleDelete(site)}
                            disabled={site.isDefault || busyDelete}
                            tooltip={
                              site.isDefault ? t('delete.defaultBlocked') : undefined
                            }
                            data-testid={`settings-site-delete-${site.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden />
                            {busyDelete ? t('actions.deleting') : t('actions.delete')}
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </CardContent>

      {canManage && (
        <SiteEditorDialog
          key={editing?.id ?? 'create'}
          open={editorOpen}
          onOpenChange={setEditorOpen}
          site={editing}
          createMutation={createMutation}
        />
      )}
    </Card>
  );
}

interface SiteEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The site being renamed, or null to create a new one. */
  site: Site | null;
  createMutation: ReturnType<typeof useCreateSite>;
}

/**
 * Create / rename dialog. Reuses the shared FormField + Input + Select +
 * Dialog primitives. Create posts name + optional timezone; rename PATCHes the
 * same fields. The default-flag and deletion live on the row, not here.
 */
function SiteEditorDialog({
  open,
  onOpenChange,
  site,
  createMutation,
}: SiteEditorDialogProps): JSX.Element {
  const t = useTranslations('settings.sites');
  const getErrorMessage = useErrorMessage();
  const tCommon = useTranslations('common');
  const updateMutation = useUpdateSite();
  const isEdit = site !== null;
  const submitting = createMutation.isPending || updateMutation.isPending;

  const schema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t('form.errors.nameRequired'))
          .max(120, t('form.errors.nameTooLong')),
        // Empty string ⇒ no timezone (sent as null).
        timezone: z.string(),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<SiteFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(schema),
    defaultValues: {
      name: site?.name ?? '',
      timezone: site?.timezone ?? '',
    },
  });

  const onSubmit = handleSubmit(async (values) => {
    const name = values.name.trim();
    const timezone = values.timezone.length > 0 ? values.timezone : null;
    try {
      if (isEdit && site) {
        await updateMutation.mutateAsync({ id: site.id, patch: { name, timezone } });
        notify.success(t('toasts.renamed', { name }));
      } else {
        await createMutation.mutateAsync({ name, timezone });
        notify.success(t('toasts.created', { name }));
      }
      onOpenChange(false);
    } catch (err: unknown) {
      const message = err instanceof ApiError ? err.message : getErrorMessage(err);
      notify.error(t('toasts.saveFailed', { message }));
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="settings-site-editor">
        <DialogHeader>
          <DialogTitle>{isEdit ? t('form.editTitle') : t('form.createTitle')}</DialogTitle>
          <DialogDescription>{t('form.description')}</DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField label={t('form.name.label')} required error={errors.name?.message}>
            {(field) => (
              <Input
                {...field}
                placeholder={t('form.name.placeholder')}
                error={Boolean(errors.name)}
                data-testid="settings-site-name-input"
                {...register('name')}
              />
            )}
          </FormField>

          <FormField
            label={t('form.timezone.label')}
            error={errors.timezone?.message}
            hint={t('form.timezone.hint')}
          >
            {(field) => (
              <Select
                {...field}
                data-testid="settings-site-timezone-select"
                {...register('timezone')}
              >
                <option value="">{t('form.timezone.none')}</option>
                {SUPPORTED_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </Select>
            )}
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >
              {tCommon('cancel')}
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? (
                <>
                  <LoadingSpinner size={16} />
                  <span>{tCommon('saving')}</span>
                </>
              ) : isEdit ? (
                tCommon('save')
              ) : (
                t('form.submit')
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
