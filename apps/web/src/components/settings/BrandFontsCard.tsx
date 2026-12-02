'use client';

import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { Trash2, Type, UploadCloud } from 'lucide-react';
import { OrgRole } from '@vewport/shared-types';
import { useAuthStore } from '@/stores/authStore';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { ORG_FONT_ACCEPT } from '@/lib/fonts-api';
import {
  useAddOrgFont,
  useDeleteOrgFont,
  useRegisterOrgFonts,
} from '@/hooks/useOrgFonts';
import { orgFontStack } from '@/components/designer/org-font-stack';
import { QueryError } from '@/components/shared/query-error';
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
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { cn } from '@/lib/utils';

const ALLOWED_EXT = ['woff2', 'woff', 'ttf', 'otf'] as const;

const MANAGE_ROLES: ReadonlySet<OrgRole> = new Set([
  OrgRole.OWNER,
  OrgRole.ADMIN,
  OrgRole.EDITOR,
]);

function hasAllowedExt(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return (ALLOWED_EXT as readonly string[]).includes(ext);
}

/**
 * ADR 179 — org brand fonts management surface (settings, NOT the media
 * library). Upload a font file, name its family, preview it live, and delete.
 * EDITOR+ gated to match the API; the query + face registration are shared with
 * the designer picker.
 */
export function BrandFontsCard(): JSX.Element {
  const t = useTranslations('settings.fonts');
  const getErrorMessage = useErrorMessage();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const organizations = useAuthStore((s) => s.organizations);
  const role = organizations.find((o) => o.id === activeOrgId)?.role;
  const canManage = role !== undefined && MANAGE_ROLES.has(role);

  // useRegisterOrgFonts fetches the list AND registers each face with the
  // browser so the preview lines below render in the real font.
  const { data: fonts, isLoading, isError, error: fontsError, refetch: refetchFonts } =
    useRegisterOrgFonts();
  const addFont = useAddOrgFont();
  const deleteFont = useDeleteOrgFont();

  const [family, setFamily] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const pickFile = (next: File | null): void => {
    setFormError(null);
    if (next && !hasAllowedExt(next.name)) {
      setFormError(t('errors.badFormat'));
      setFile(null);
      return;
    }
    setFile(next);
    // Default the family name to the file's base name on first pick.
    if (next && family.trim() === '') {
      setFamily(next.name.replace(/\.[^.]+$/, ''));
    }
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
    if (family.trim() === '') {
      setFormError(t('errors.familyRequired'));
      return;
    }
    if (!file) {
      setFormError(t('errors.fileRequired'));
      return;
    }
    try {
      await addFont.mutateAsync({ file, family: family.trim() });
      setFamily('');
      setFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      notify.success(t('toasts.added'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toasts.addFailed', { message }));
    }
  };

  const onDelete = async (id: string): Promise<void> => {
    try {
      await deleteFont.mutateAsync(id);
      notify.success(t('toasts.deleted'));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError ? error.message : getErrorMessage(error);
      notify.error(t('toasts.deleteFailed', { message }));
    }
  };

  const list = fonts ?? [];

  return (
    <Card data-testid="settings-brand-fonts-card" className="lg:col-span-2">
      <CardHeader>
        <div className="flex items-start gap-3">
          <Type className="h-6 w-6 shrink-0 text-accent-primary" />
          <div className="min-w-0 flex-1">
            <CardTitle>{t('title')}</CardTitle>
            <CardDescription>{t('description')}</CardDescription>
          </div>
          {!canManage && (
            <Badge tone="neutral" size="sm" className="shrink-0">
              {t('editorBadge')}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-6">
        {canManage && (
          <div className="space-y-4">
            <FormField label={t('family.label')} error={formError ?? undefined}>
              {(fieldProps) => (
                <Input
                  {...fieldProps}
                  type="text"
                  value={family}
                  onChange={(e) => setFamily(e.target.value)}
                  placeholder={t('family.placeholder')}
                  data-testid="brand-font-family-input"
                />
              )}
            </FormField>

            <div
              role="button"
              tabIndex={0}
              aria-label={t('chooseFile')}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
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
              data-testid="brand-font-dropzone"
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
                accept={ORG_FONT_ACCEPT}
                onChange={onFileChange}
                className="sr-only"
                data-testid="brand-font-file-input"
              />
            </div>

            <div className="flex justify-end">
              <Button
                type="button"
                variant="primary"
                size="md"
                onClick={() => void onSubmit()}
                disabled={addFont.isPending}
                data-testid="brand-font-add-button"
              >
                {addFont.isPending ? (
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
              testId="brand-fonts-error"
              message={t('loadError')}
              error={fontsError}
              onRetry={() => void refetchFonts()}
            />
          ) : list.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-tertiary">
              {t('empty')}
            </p>
          ) : (
            <ul
              className="divide-y divide-border rounded-lg border border-border"
              data-testid="brand-font-list"
            >
              {list.map((f) => (
                <li
                  key={f.id}
                  className="flex items-center justify-between gap-4 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-text-primary">
                        {f.family}
                      </span>
                      <Badge tone="neutral" size="sm" className="uppercase">
                        {f.format}
                      </Badge>
                    </div>
                    <p
                      className="mt-1 truncate text-lg text-text-secondary"
                      style={{ fontFamily: orgFontStack(f.family) }}
                    >
                      {t('previewText')}
                    </p>
                  </div>
                  {canManage && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-9 w-9 shrink-0 text-text-tertiary hover:text-error-400"
                      aria-label={t('delete', { family: f.family })}
                      onClick={() => void onDelete(f.id)}
                      disabled={deleteFont.isPending}
                      data-testid={`brand-font-delete-${f.id}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
