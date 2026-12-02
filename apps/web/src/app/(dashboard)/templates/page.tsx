'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useQueryClient } from '@tanstack/react-query';
import * as Tabs from '@radix-ui/react-tabs';
import { LayoutTemplate, Plus } from 'lucide-react';
import { notify } from '@/lib/notify';
import {
  OrgRole,
  TEMPLATE_CATEGORIES,
  TemplateCategory,
  type DesignTemplate,
} from '@vewport/shared-types';
import { PageHeader } from '@/components/shared/PageHeader';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { CollectionToolbar } from '@/components/shared/CollectionToolbar';
import { EmptyState as SharedEmptyState } from '@/components/shared/empty-state';
import { Button } from '@/components/shared/button';
import { TemplateCard } from '@/components/templates/TemplateCard';
import { UseTemplateDialog } from '@/components/templates/UseTemplateDialog';
import { CreateTemplateDialog } from '@/components/templates/CreateTemplateDialog';
import { EditTemplateDialog } from '@/components/templates/EditTemplateDialog';
import {
  templatesKeys,
  useDeleteTemplate,
  useTemplatesList,
  type TemplatesListFilters,
} from '@/hooks/useTemplates';
import { useAuthStore } from '@/stores/authStore';
import { cn, formatErrorMessage } from '@/lib/utils';
import { templateCategoryKey } from '@/lib/format-template-category';

const ALL_CATEGORIES = 'ALL' as const;

type CategoryOption = TemplateCategory | typeof ALL_CATEGORIES;
type TabValue = 'system' | 'org';

export default function TemplatesPage(): JSX.Element {
  const router = useRouter();
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const tCategory = useTranslations('templates.category');
  const queryClient = useQueryClient();
  const activeOrgId = useAuthStore((s) => s.activeOrgId);
  const orgs = useAuthStore((s) => s.organizations);

  const currentRole = useMemo(() => {
    if (!activeOrgId) return null;
    return orgs.find((o) => o.id === activeOrgId)?.role ?? null;
  }, [orgs, activeOrgId]);
  const canDelete =
    currentRole === OrgRole.OWNER || currentRole === OrgRole.ADMIN;
  // Any contributor (EDITOR+) can save their own reusable design as a
  // template — matches the backend POST /templates gate and the
  // "don't make people repeat the same work" goal. Editing/deleting
  // existing templates stays admin-only (backend PATCH/DELETE).
  const canCreate = canDelete || currentRole === OrgRole.EDITOR;
  const canEdit = canDelete; // org templates editable by admins only
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<DesignTemplate | null>(null);

  const [category, setCategory] = useState<CategoryOption>(ALL_CATEGORIES);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selected, setSelected] = useState<DesignTemplate | null>(null);
  const [activeTab, setActiveTab] = useState<TabValue>('system');

  // Debounce the search box so we don't fire a request on every keystroke.
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 300);
    return (): void => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [searchInput]);

  const filters = useMemo<TemplatesListFilters>(
    () => ({
      category: category === ALL_CATEGORIES ? null : category,
      q: debouncedSearch,
    }),
    [category, debouncedSearch],
  );

  const { data, isLoading, isError, error, refetch: refetchTemplatesQuery } =
    useTemplatesList(filters);

  const templates = useMemo<DesignTemplate[]>(
    () => data?.data ?? [],
    [data],
  );

  // The list query is `enabled` only when an org is active, so during the
  // brief hydration window before `activeOrgId` resolves the query sits in
  // `pending`/`isLoading` without firing — render the skeleton until either
  // the org resolves and the request settles, or it errors out.
  const loading = isLoading;

  const refetchTemplates = (): void => {
    void queryClient.invalidateQueries({
      queryKey: templatesKeys.all(activeOrgId),
    });
  };

  const deleteMut = useDeleteTemplate();

  const systemTemplates = useMemo(
    () => templates.filter((tpl) => tpl.isSystem),
    [templates],
  );
  const orgTemplates = useMemo(
    () =>
      templates.filter(
        (tpl) => !tpl.isSystem && tpl.organizationId === activeOrgId,
      ),
    [templates, activeOrgId],
  );

  const handleUse = (template: DesignTemplate): void => {
    setSelected(template);
  };

  const handleCreated = (designId: string): void => {
    setSelected(null);
    router.push('/designs/' + designId);
  };

  const handleDelete = (template: DesignTemplate): void => {
    if (deleteMut.isPending) return;
    deleteMut.mutate(template.id, {
      onSuccess: () => {
        notify.success(t('toasts.deleted'));
      },
      onError: (err: unknown) => {
        notify.error(
          t('toasts.deleteFailed', { error: formatErrorMessage(err) }),
        );
      },
    });
  };

  const hasFilters =
    debouncedSearch.length > 0 || category !== ALL_CATEGORIES;

  const clearFilters = (): void => {
    setSearchInput('');
    setCategory(ALL_CATEGORIES);
  };

  const handleCategoryClick = (next: TemplateCategory): void => {
    setCategory(next);
  };

  const visibleCount =
    activeTab === 'system' ? systemTemplates.length : orgTemplates.length;

  return (
    <div>
      <PageHeader
        title={t('page.title')}
        description={t('page.description')}
        actions={
          canCreate ? (
            <Button
              onClick={() => setCreateOpen(true)}
              data-testid="template-create-button"
            >
              <Plus aria-hidden className="h-4 w-4" />
              {t('actions.new')}
            </Button>
          ) : undefined
        }
      />

      <Card className="overflow-hidden p-0">
        <CollectionToolbar
          search={searchInput}
          onSearchChange={setSearchInput}
          searchPlaceholder={t('toolbar.searchPlaceholder')}
          searchAriaLabel={t('toolbar.searchAriaLabel')}
          searchTestId="template-search"
          filters={
            <>
              <label className="sr-only" htmlFor="template-category">
                {t('toolbar.categoryLabel')}
              </label>
              <select
                id="template-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as CategoryOption)}
                className="h-10 max-lg:h-11 rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary outline-none focus:border-border-focus focus:ring-2 focus:ring-accent-primary-muted"
                data-testid="template-category-filter"
              >
                <option value={ALL_CATEGORIES}>
                  {t('toolbar.allCategories')}
                </option>
                {TEMPLATE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {tCategory(templateCategoryKey(c))}
                  </option>
                ))}
              </select>
            </>
          }
        />

        {!loading && !isError && (
          <div
            className="flex items-center justify-between border-b border-border px-4 py-2 text-xs text-text-secondary"
            data-testid="template-meta"
          >
            <span data-testid="template-count">
              {hasFilters
                ? t('count.matching', { count: visibleCount })
                : t('count.all', { count: visibleCount })}
            </span>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="font-medium text-accent-text transition-colors hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]"
                data-testid="template-clear-filters"
              >
                {tCommon('clearFilters')}
              </button>
            )}
          </div>
        )}

        {isError && (
          <QueryError
            testId="template-error"
            error={error}
            onRetry={() => void refetchTemplatesQuery()}
            className="m-4"
          />
        )}

        <Tabs.Root
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as TabValue)}
          className="w-full p-4"
        >
          <Tabs.List
            className="mb-6 inline-flex gap-1 rounded-md border border-border bg-bg-tertiary p-1"
            aria-label={t('tabs.ariaLabel')}
          >
            <TabTrigger value="system">{t('tabs.system')}</TabTrigger>
            <TabTrigger value="org">{t('tabs.org')}</TabTrigger>
          </Tabs.List>

          <Tabs.Content value="system">
          {loading ? (
            <TemplateGridSkeleton />
          ) : systemTemplates.length === 0 ? (
            <EmptyState
              hasFilters={hasFilters}
              tab="system"
              onClearFilters={clearFilters}
            />
          ) : (
            <ul
              data-testid="template-list"
              className="grid grid-cols-2 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
            >
              {systemTemplates.map((tpl) => (
                <li key={tpl.id}>
                  <TemplateCard
                    template={tpl}
                    onUse={handleUse}
                    onCategoryClick={handleCategoryClick}
                  />
                </li>
              ))}
            </ul>
          )}
        </Tabs.Content>

        <Tabs.Content value="org">
          {loading ? (
            <TemplateGridSkeleton />
          ) : orgTemplates.length === 0 ? (
            <EmptyState
              hasFilters={hasFilters}
              tab="org"
              onClearFilters={clearFilters}
            />
          ) : (
            <ul
              data-testid="template-list-org"
              className="grid grid-cols-2 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
            >
              {orgTemplates.map((tpl) => (
                <li key={tpl.id}>
                  <TemplateCard
                    template={tpl}
                    onUse={handleUse}
                    showAuthor
                    onCategoryClick={handleCategoryClick}
                    onEdit={canEdit ? () => setEditing(tpl) : undefined}
                    onDelete={
                      canDelete ? () => handleDelete(tpl) : undefined
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </Tabs.Content>
      </Tabs.Root>
      </Card>

      {selected && (
        <UseTemplateDialog
          template={selected}
          onClose={() => setSelected(null)}
          onCreated={handleCreated}
        />
      )}
      {createOpen && (
        <CreateTemplateDialog
          onClose={() => setCreateOpen(false)}
          onCreated={(tpl) => {
            setCreateOpen(false);
            notify.success(t('toasts.created', { name: tpl.name }));
            refetchTemplates();
          }}
        />
      )}
      {editing && (
        <EditTemplateDialog
          template={editing}
          onClose={() => setEditing(null)}
          onUpdated={(tpl) => {
            setEditing(null);
            notify.success(t('toasts.updated', { name: tpl.name }));
            refetchTemplates();
          }}
        />
      )}
    </div>
  );
}

function TabTrigger({
  value,
  children,
}: {
  value: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <Tabs.Trigger
      value={value}
      className={cn(
        // py-1.5 renders ~30px. Hold the 44px touch floor through the tablet
        // range, matching SectionNav's `strip` variant and the Team page tabs
        // (MOBILE.md §3) — it relaxes at `lg`, where the strip is pointer-driven.
        'inline-flex items-center justify-center rounded-sm px-3 py-1.5 text-sm font-medium text-text-secondary transition-colors',
        'min-h-[var(--touch-target-min)] lg:min-h-0',
        'hover:text-text-primary',
        'data-[state=active]:bg-bg-secondary data-[state=active]:text-text-primary data-[state=active]:shadow-sm',
      )}
    >
      {children}
    </Tabs.Trigger>
  );
}

function TemplateGridSkeleton(): JSX.Element {
  return (
    <ul
      data-testid="template-skeleton"
      className="grid grid-cols-2 gap-3 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5"
      aria-hidden
    >
      {Array.from({ length: 6 }).map((_, i) => (
        <li
          key={i}
          className="flex animate-pulse flex-col overflow-hidden rounded-xl border border-border bg-bg-secondary"
        >
          <div className="aspect-[16/9] w-full bg-bg-tertiary" />
          <div className="flex flex-col gap-3 p-4">
            <div className="h-4 w-2/3 rounded bg-bg-tertiary" />
            <div className="h-3 w-full rounded bg-bg-tertiary" />
            <div className="h-3 w-5/6 rounded bg-bg-tertiary" />
            <div className="mt-2 h-8 w-24 self-end rounded-md bg-bg-tertiary" />
          </div>
        </li>
      ))}
    </ul>
  );
}

interface EmptyStateProps {
  hasFilters: boolean;
  tab: TabValue;
  onClearFilters: () => void;
}

function EmptyState({
  hasFilters,
  tab,
  onClearFilters,
}: EmptyStateProps): JSX.Element {
  const t = useTranslations('templates');
  const tCommon = useTranslations('common');
  const isOrg = tab === 'org';
  const title = hasFilters
    ? t('empty.noMatchTitle')
    : isOrg
      ? t('empty.orgTitle')
      : t('empty.systemTitle');
  const message = hasFilters
    ? t('empty.noMatchDescription')
    : isOrg
      ? t('empty.orgDescription')
      : t('empty.systemDescription');
  return (
    <SharedEmptyState
      testId="template-empty"
      icon={LayoutTemplate}
      title={title}
      description={message}
      primaryCta={
        hasFilters
          ? { label: tCommon('clearFilters'), onClick: onClearFilters }
          : undefined
      }
      secondaryCta={
        !hasFilters && isOrg
          ? { label: t('empty.openDesignCta'), href: '/designs' }
          : undefined
      }
    />
  );
}
