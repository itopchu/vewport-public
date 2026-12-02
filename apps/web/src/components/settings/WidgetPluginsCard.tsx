'use client';

import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { Puzzle, Trash2, UploadCloud } from 'lucide-react';
import { OrgRole, type WidgetPlugin } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { WIDGET_PLUGIN_ACCEPT } from '@/lib/widget-plugins-api';
import {
  useWidgetPlugins,
  useUploadWidgetPlugin,
  useUpdateWidgetPlugin,
  useDeleteWidgetPlugin,
} from '@/hooks/useWidgetPlugins';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from '@/components/shared/card';
import { Badge } from '@/components/shared/badge';
import { Button } from '@/components/shared/button';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { QueryError } from '@/components/shared/query-error';
import { cn } from '@/lib/utils';

/** ADMIN+ install plugins — higher trust than media/fonts (ADR 183, SW1 RolesGuard). */
const MANAGE_ROLES: ReadonlySet<OrgRole> = new Set([
  OrgRole.OWNER,
  OrgRole.ADMIN,
]);

function hasZipExt(name: string): boolean {
  return name.split('.').pop()?.toLowerCase() === 'zip';
}

const STATUS_TONE: Record<WidgetPlugin['status'], 'success' | 'neutral' | 'warning'> = {
  active: 'success',
  disabled: 'neutral',
  draft: 'warning',
};

function needsReimport(plugin: WidgetPlugin): boolean {
  return plugin.mode === 'sandboxed' && plugin.deliveryProfile !== 'isolated-v1' && plugin.deliveryProfile !== 'gateway-required';
}

/**
 * ADR 183 — third-party widget plugins management surface (settings →
 * organization). Upload a `.zip` bundle, list installed plugins with
 * name/version/status, enable/disable, and delete (confirm-guarded). ADMIN+
 * gated to match the API. Mirrors the Brand-fonts card (ADR 179).
 */
export function WidgetPluginsCard(): JSX.Element {
  const t = useTranslations('settings.widgetPlugins');
  const getErrorMessage = useErrorMessage();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const role = organizations.find((o) => o.id === activeOrgId)?.role;
  const canManage = role !== undefined && MANAGE_ROLES.has(role);

  const { data: plugins, isLoading, isError, error: pluginsError, refetch: refetchPlugins } =
    useWidgetPlugins();
  const upload = useUploadWidgetPlugin();
  const update = useUpdateWidgetPlugin();
  const remove = useDeleteWidgetPlugin();
  const { confirm, confirmElement } = useConfirm();

  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const pickFile = (next: File | null): void => {
    setFormError(null);
    if (next && !hasZipExt(next.name)) {
      setFormError(t('errors.badFormat'));
      setFile(null);
      return;
    }
    setFile(next);
  };

  const onFileChange = (e: ChangeEvent<HTMLInputElement>): void => {
    pickFile(e.target.files?.[0] ?? null);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setDragOver(false);
    if (!canManage) return;
    pickFile(e.dataTransfer.files?.[0] ?? null);
  };

  const onSubmit = async (): Promise<void> => {
    setFormError(null);
    if (!file) {
      setFormError(t('errors.fileRequired'));
      return;
    }
    try {
      await upload.mutateAsync(file);
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      notify.success(t('toasts.added'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      // Bundle-validation failures (bad manifest, oversize, path traversal) come
      // back as a clear API message — surface it inline AND as a toast.
      setFormError(message);
      notify.error(t('toasts.addFailed', { message }));
    }
  };

  const onToggle = async (p: WidgetPlugin): Promise<void> => {
    const nextStatus = p.status === 'active' ? 'disabled' : 'active';
    try {
      await update.mutateAsync({ id: p.id, status: nextStatus });
      notify.success(
        nextStatus === 'active' ? t('toasts.enabled') : t('toasts.disabled'),
      );
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toasts.updateFailed', { message }));
    }
  };

  const onDelete = async (p: WidgetPlugin): Promise<void> => {
    const ok = await confirm({
      title: t('confirmDelete.title', { name: p.name }),
      body: t('confirmDelete.body'),
      confirmLabel: t('confirmDelete.confirm'),
      destructive: true,
    });
    if (!ok) return;
    try {
      await remove.mutateAsync(p.id);
      notify.success(t('toasts.deleted'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toasts.deleteFailed', { message }));
    }
  };

  const list = plugins ?? [];

  return (
    <Card data-testid="settings-widget-plugins-card" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Puzzle className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!canManage && (
            <Badge tone="neutral" size="sm" className="shrink-0">
              {t('adminBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {canManage && (
          <div className="space-y-4">
            <div
              role="button"
              tabIndex={0}
              aria-label={t('chooseFile')}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
              data-testid="widget-plugin-dropzone"
              className={cn(
                'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
                dragOver
                  ? 'border-accent-primary bg-accent-primary-muted/20'
                  : 'border-border hover:border-border-focus',
              )}
            >
              <UploadCloud className="h-6 w-6 text-text-tertiary" aria-hidden />
              <p className="text-sm text-text-secondary">
                {file ? t('selectedFile', { name: file.name }) : t('dropHint')}
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept={WIDGET_PLUGIN_ACCEPT}
                aria-label={t('chooseFile')}
                onClick={(event) => event.stopPropagation()}
                onChange={onFileChange}
                className="sr-only"
                data-testid="widget-plugin-file-input"
              />
            </div>

            {formError && (
              <p className="text-sm text-error-400" role="alert">
                {formError}
              </p>
            )}

            <div className="flex justify-end">
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => void onSubmit()}
                disabled={upload.isPending}
                data-testid="widget-plugin-add-button"
              >
                {upload.isPending ? (
                  <>
                    <LoadingSpinner size={16} />
                    <span>{t('adding')}</span>
                  </>
                ) : (
                  t('add')
                )}
              </Button>
            </div>
          </div>
        )}

        <div>
          {isLoading ? (
            <div className="flex items-center justify-center py-6">
              <LoadingSpinner size={20} label={t('loading')} />
            </div>
          ) : isError ? (
            <QueryError
              testId="widget-plugins-error"
              message={t('loadError')}
              error={pluginsError}
              onRetry={() => void refetchPlugins()}
            />
          ) : list.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-tertiary">
              {t('empty')}
            </p>
          ) : (
            <ul
              className="divide-y divide-border rounded-lg border border-border"
              data-testid="widget-plugin-list"
            >
              {list.map((p) => (
                <li
                  key={p.id}
                  className="flex flex-col items-start justify-between gap-4 px-4 py-3 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-text-primary">
                        {p.name}
                      </span>
                      <Badge tone="neutral" size="sm">
                        {t('version', { version: p.version })}
                      </Badge>
                      <Badge tone={STATUS_TONE[p.status]} size="sm">
                        {t(`status.${p.status}`)}
                      </Badge>
                      <Badge tone="neutral" size="sm" className="uppercase">
                        {t(`mode.${p.mode}`)}
                      </Badge>
                    </div>
                    {needsReimport(p) && <p className="mt-2 text-sm text-text-secondary">{t('reinstallRequired')}</p>}
                    {p.deliveryProfile === 'gateway-required' && <p className="mt-2 text-sm text-text-secondary">{t('gatewayRequired')}</p>}
                  </div>
                  {canManage && (
                    <div className="flex w-full shrink-0 flex-wrap items-center gap-2 sm:w-auto">
                      {needsReimport(p) && (
                        <Button type="button" variant="secondary" size="sm" className="min-h-11" onClick={() => fileInputRef.current?.click()} data-testid={`widget-plugin-reimport-${p.id}`}>
                          {t('reinstall')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="min-h-11 sm:min-h-0"
                        onClick={() => void onToggle(p)}
                        disabled={update.isPending || (p.status !== 'active' && needsReimport(p))}
                        data-testid={`widget-plugin-toggle-${p.id}`}
                      >
                        {p.status === 'active' ? t('disable') : t('enable')}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-9 min-h-11 w-9 min-w-11 text-text-tertiary hover:text-error-400 sm:min-h-0 sm:min-w-0"
                        aria-label={t('delete', { name: p.name })}
                        onClick={() => void onDelete(p)}
                        disabled={remove.isPending}
                        data-testid={`widget-plugin-delete-${p.id}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
      {confirmElement}
    </Card>
  );
}
