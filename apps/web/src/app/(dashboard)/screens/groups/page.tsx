'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowLeft, Layers, Pencil, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslations } from 'next-intl';
import { notify } from '@/lib/notify';
import { z } from 'zod';
import type { ScreenGroup } from '@vewport/shared-types';
import { ApiError } from '@/lib/api-client';
import { PageHeader } from '@/components/shared/PageHeader';
import {
  createGroup,
  deleteGroup,
  updateGroup,
} from '@/lib/screen-groups-api';
import { useScreenGroupsQuery } from '@/hooks/useScreens';
import { useGroupsList, useScreensStore } from '@/stores/screensStore';
import { cn } from '@/lib/utils';
import { QueryError } from '@/components/shared/query-error';
import { Button } from '@/components/shared/button';
import { EmptyState as SharedEmptyState } from '@/components/shared/empty-state';
import {
  DataCard,
  DataCardStack,
  DataTableScroller,
} from '@/components/shared/DataCardStack';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { FormField } from '@/components/shared/form-field';
import { Input } from '@/components/shared/input';
import { LoadingSpinner } from '@/components/shared/loading-spinner';

const NAME_MAX = 100;
const DESCRIPTION_MAX = 500;
const CONFIRM_RESET_MS = 3000;

interface GroupFormValues {
  name: string;
  description?: string;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, max - 1).trimEnd() + '…';
}

type DialogMode = { kind: 'create' } | { kind: 'edit'; group: ScreenGroup };

export default function ScreenGroupsPage(): JSX.Element {
  const t = useTranslations('screens');
  const groups = useGroupsList();

  const [dialogMode, setDialogMode] = useState<DialogMode | null>(null);

  // Groups flow through TanStack Query (org-keyed, store-seeding):
  // `useScreenGroupsQuery` seeds `groupsById` (read above via `useGroupsList`).
  // Per-group screen counts come from the group list items' `screenCount`, so
  // this page does NOT need to load the (now lazily-paged) screens list.
  const groupsQuery = useScreenGroupsQuery();

  // `screenCount` is reported per group by the list endpoint — derive the
  // id→count map straight off the query items. Defaults to 0 until the
  // query resolves so a group row never shows a stale count.
  const screenCountByGroupId = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const item of groupsQuery.data ?? []) counts[item.id] = item.screenCount;
    return counts;
  }, [groupsQuery.data]);

  const loading = groupsQuery.isLoading;

  const openCreate = (): void => setDialogMode({ kind: 'create' });
  const openEdit = (group: ScreenGroup): void => setDialogMode({ kind: 'edit', group });
  const closeDialog = (): void => setDialogMode(null);

  return (
    <div className="mx-auto w-full max-w-5xl">
      <Button asChild variant="secondary" size="sm" className="mb-4">
        <Link href="/screens">
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t('groups.back')}
        </Link>
      </Button>
      <PageHeader
        title={t('groups.header.title')}
        description={t('groups.header.description')}
        actions={
          <Button onClick={openCreate} size="md">
            <Plus className="h-4 w-4" aria-hidden />
            {t('groups.action.newGroup')}
          </Button>
        }
      />

      {loading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner label={t('groups.loading')} />
        </div>
      ) : groupsQuery.isError ? (
        <QueryError
          testId="groups-error"
          error={groupsQuery.error}
          onRetry={() => void groupsQuery.refetch()}
        />
      ) : groups.length === 0 ? (
        <EmptyState onCreate={openCreate} />
      ) : (
        <GroupsTable
          groups={groups}
          countByGroupId={screenCountByGroupId}
          onEdit={openEdit}
        />
      )}

      {dialogMode && (
        <GroupFormDialog
          mode={dialogMode}
          onClose={closeDialog}
        />
      )}
    </div>
  );
}

interface EmptyStateProps {
  onCreate: () => void;
}

function EmptyState({ onCreate }: EmptyStateProps): JSX.Element {
  const t = useTranslations('screens');
  return (
    <SharedEmptyState
      testId="screen-groups-empty"
      icon={Layers}
      title={t('groups.empty.title')}
      description={t('groups.empty.description')}
      primaryCta={{
        label: t('groups.empty.ctaCreate'),
        icon: Plus,
        onClick: onCreate,
      }}
      secondaryCta={{
        label: t('groups.empty.ctaBack'),
        href: '/screens',
      }}
    />
  );
}

interface GroupsTableProps {
  groups: ScreenGroup[];
  countByGroupId: Record<string, number>;
  onEdit: (group: ScreenGroup) => void;
}

function GroupsTable({ groups, countByGroupId, onEdit }: GroupsTableProps): JSX.Element {
  const t = useTranslations('screens');
  return (
    <>
      {/* Touch: card stack. The table's actions column sits last, so on a phone
          every "Delete group" was parked outside the scroll viewport — and the
          table pushed the page itself into horizontal overflow (MOBILE.md §4). */}
      <DataCardStack data-testid="screen-group-cards">
        {groups.map((group) => (
          <GroupCard
            key={group.id}
            group={group}
            screenCount={countByGroupId[group.id] ?? 0}
            onEdit={onEdit}
          />
        ))}
      </DataCardStack>
      <DataTableScroller className="rounded-lg border border-border bg-bg-secondary">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-bg-tertiary/60">
            <tr className="text-left text-xs font-semibold uppercase tracking-wide text-text-tertiary">
              <th scope="col" className="px-4 py-3">
                {t('groups.table.header.name')}
              </th>
              <th scope="col" className="hidden px-4 py-3 lg:table-cell">
                {t('groups.table.header.description')}
              </th>
              <th scope="col" className="px-4 py-3">
                {t('groups.table.header.screens')}
              </th>
              <th scope="col" className="px-4 py-3 text-right">
                <span className="sr-only">{t('groups.table.header.actionsSr')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <GroupRow
                key={group.id}
                group={group}
                screenCount={countByGroupId[group.id] ?? 0}
                onEdit={onEdit}
              />
            ))}
          </tbody>
        </table>
      </DataTableScroller>
    </>
  );
}

interface GroupRowProps {
  group: ScreenGroup;
  screenCount: number;
  onEdit: (group: ScreenGroup) => void;
}

interface GroupActionsProps {
  group: ScreenGroup;
  onEdit: (group: ScreenGroup) => void;
}

/**
 * Rename + click-to-confirm delete. Extracted so the touch card stack and the
 * pointer table render the SAME control rather than two copies that can drift
 * (REUSABILITY Rule 14). Each branch mounts its own instance, so the confirm
 * state is per-branch — harmless, since CSS only ever shows one.
 */
function GroupActions({ group, onEdit }: GroupActionsProps): JSX.Element {
  const t = useTranslations('screens');
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, []);

  const clearTimer = (): void => {
    if (timeoutRef.current !== null) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  };

  const handleDeleteClick = async (): Promise<void> => {
    if (deleting) return;
    if (!confirming) {
      setConfirming(true);
      timeoutRef.current = setTimeout(() => {
        setConfirming(false);
        timeoutRef.current = null;
      }, CONFIRM_RESET_MS);
      return;
    }
    clearTimer();
    setDeleting(true);
    try {
      await deleteGroup(group.id);
      useScreensStore.getState().removeGroup(group.id);
      notify.success(t('groups.toast.deleted', { name: group.name }));
    } catch (error: unknown) {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : t('groups.toast.deleteFailed');
      notify.error(message);
      setConfirming(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Button variant="secondary" size="sm" onClick={() => onEdit(group)} disabled={deleting}>
        <Pencil className="h-3.5 w-3.5" aria-hidden />
        {t('groups.row.action.rename')}
      </Button>
      <Button
        variant={confirming ? 'danger' : 'secondary'}
        size="sm"
        onClick={() => void handleDeleteClick()}
        disabled={deleting}
        aria-label={confirming ? t('groups.row.action.deleteAriaConfirm') : t('groups.row.action.deleteAria')}
        className={cn(confirming && 'animate-pulse')}
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden />
        {deleting
          ? t('groups.row.action.deleting')
          : confirming
            ? t('groups.row.action.deleteConfirm')
            : t('groups.row.action.delete')}
      </Button>
    </>
  );
}

function GroupCard({ group, screenCount, onEdit }: GroupRowProps): JSX.Element {
  const t = useTranslations('screens');
  const description = group.description?.trim() ?? '';

  return (
    <DataCard
      title={group.name}
      fields={[
        {
          label: t('groups.table.header.screens'),
          value: t('groups.row.screenCount', { count: screenCount }),
        },
        ...(description
          ? [
              {
                label: t('groups.table.header.description'),
                value: description,
                block: true,
              },
            ]
          : []),
      ]}
      actions={<GroupActions group={group} onEdit={onEdit} />}
    />
  );
}

function GroupRow({ group, screenCount, onEdit }: GroupRowProps): JSX.Element {
  const t = useTranslations('screens');
  const description = group.description?.trim() ?? '';
  const shown = description ? truncate(description, 60) : '';

  return (
    <tr className="border-t border-border transition-colors hover:bg-bg-tertiary/40">
      <td className="px-4 py-3 font-medium text-text-primary">{group.name}</td>
      <td className="hidden px-4 py-3 text-text-secondary lg:table-cell">
        {description ? (
          <span title={description}>{shown}</span>
        ) : (
          <span className="text-text-tertiary">—</span>
        )}
      </td>
      <td className="px-4 py-3 text-text-secondary">
        {t('groups.row.screenCount', { count: screenCount })}
      </td>
      <td className="px-4 py-3">
        <div className="flex items-center justify-end gap-2">
          <GroupActions group={group} onEdit={onEdit} />
        </div>
      </td>
    </tr>
  );
}

interface GroupFormDialogProps {
  mode: DialogMode;
  onClose: () => void;
}

function GroupFormDialog({ mode, onClose }: GroupFormDialogProps): JSX.Element {
  const t = useTranslations('screens');
  const isEdit = mode.kind === 'edit';
  const defaultValues: GroupFormValues =
    mode.kind === 'edit'
      ? {
          name: mode.group.name,
          description: mode.group.description ?? '',
        }
      : { name: '', description: '' };

  const groupFormSchema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(1, t('groups.validation.nameRequired'))
          .max(NAME_MAX, t('groups.validation.nameMax', { max: NAME_MAX })),
        description: z
          .string()
          .trim()
          .max(DESCRIPTION_MAX, t('groups.validation.descriptionMax', { max: DESCRIPTION_MAX }))
          .optional()
          .or(z.literal('')),
      }),
    [t],
  );

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<GroupFormValues>({
    mode: 'onTouched',
    resolver: zodResolver(groupFormSchema),
    defaultValues,
  });

  const onSubmit = handleSubmit(async (values) => {
    const trimmedName = values.name.trim();
    const trimmedDesc = values.description?.trim() ?? '';
    try {
      if (mode.kind === 'edit') {
        const updated = await updateGroup(mode.group.id, {
          name: trimmedName,
          description: trimmedDesc.length > 0 ? trimmedDesc : null,
        });
        useScreensStore.getState().upsertGroup(updated);
        notify.success(t('groups.toast.updated', { name: updated.name }));
      } else {
        const created = await createGroup({
          name: trimmedName,
          ...(trimmedDesc.length > 0 ? { description: trimmedDesc } : {}),
        });
        useScreensStore.getState().upsertGroup(created);
        notify.success(t('groups.toast.created', { name: created.name }));
      }
      onClose();
    } catch (error: unknown) {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : isEdit
              ? t('groups.toast.updateFailed')
              : t('groups.toast.createFailed');
      notify.error(message);
    }
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t('groups.dialog.titleEdit') : t('groups.dialog.titleCreate')}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? t('groups.dialog.descriptionEdit')
              : t('groups.dialog.descriptionCreate')}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <FormField label={t('groups.dialog.field.name.label')} required error={errors.name?.message}>
            {(fieldProps) => (
              <Input
                {...fieldProps}
                {...register('name')}
                placeholder={t('groups.dialog.field.name.placeholder')}
                maxLength={NAME_MAX}
                autoFocus
                error={Boolean(errors.name)}
              />
            )}
          </FormField>

          <FormField
            label={t('groups.dialog.field.description.label')}
            hint={t('groups.dialog.field.description.hint', { max: DESCRIPTION_MAX })}
            error={errors.description?.message}
          >
            {(fieldProps) => (
              <Input
                {...fieldProps}
                {...register('description')}
                placeholder={t('groups.dialog.field.description.placeholder')}
                maxLength={DESCRIPTION_MAX}
                error={Boolean(errors.description)}
              />
            )}
          </FormField>

          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              onClick={onClose}
              disabled={isSubmitting}
            >
              {t('groups.dialog.action.cancel')}
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting
                ? t('groups.dialog.action.saving')
                : isEdit
                  ? t('groups.dialog.action.save')
                  : t('groups.dialog.action.create')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
