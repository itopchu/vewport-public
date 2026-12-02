'use client';

import { Fragment } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronRight, Home } from 'lucide-react';
import type { MediaFolder } from '@vewport/shared-types';
import { cn } from '@/lib/utils';
import {
  ALL_MEDIA_SCOPE,
  ROOT_FOLDER_SCOPE,
  type FolderScope,
} from './folder-scope';

interface MediaFolderBreadcrumbProps {
  /** The active scope (`null` ⇒ all media, `'root'`, or a folder id). */
  scope: FolderScope;
  /** Root → … → current folder chain for the active folder (empty at root). */
  ancestry: MediaFolder[];
  onScopeChange: (scope: FolderScope) => void;
}

/**
 * Folder breadcrumb (RFC §10): "All media / Root / Parent / Current", each
 * crumb clickable to navigate up. Rendered only when a real folder (or root)
 * is selected — at the all-media scope there is no path to show.
 */
export function MediaFolderBreadcrumb({
  scope,
  ancestry,
  onScopeChange,
}: MediaFolderBreadcrumbProps): JSX.Element | null {
  const t = useTranslations('media.folders');

  // Nothing to show for the all-media scope (no folder path).
  if (scope === ALL_MEDIA_SCOPE) return null;

  return (
    <nav
      aria-label={t('breadcrumbLabel')}
      data-testid="media-breadcrumb"
      className="flex flex-wrap items-center gap-1 border-b border-border px-4 py-2 text-xs text-text-secondary"
    >
      <Crumb
        label={t('allMedia')}
        icon={Home}
        onClick={() => onScopeChange(ALL_MEDIA_SCOPE)}
        testId="breadcrumb-all"
      />
      <Separator />
      <Crumb
        label={t('root')}
        active={scope === ROOT_FOLDER_SCOPE}
        onClick={() => onScopeChange(ROOT_FOLDER_SCOPE)}
        testId="breadcrumb-root"
      />
      {ancestry.map((folder, i) => {
        const isCurrent = i === ancestry.length - 1;
        return (
          <Fragment key={folder.id}>
            <Separator />
            <Crumb
              label={folder.name}
              active={isCurrent}
              onClick={() => onScopeChange(folder.id)}
              testId={isCurrent ? 'breadcrumb-current' : undefined}
            />
          </Fragment>
        );
      })}
    </nav>
  );
}

interface CrumbProps {
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  active?: boolean;
  onClick: () => void;
  testId?: string;
}

function Crumb({
  label,
  icon: Icon,
  active = false,
  onClick,
  testId,
}: CrumbProps): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'inline-flex max-w-[12rem] items-center gap-1 truncate rounded px-1.5 py-0.5 transition-colors',
        active
          ? 'font-medium text-text-primary'
          : 'hover:bg-bg-tertiary hover:text-text-primary',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent-ring)]',
      )}
    >
      {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />}
      <span className="truncate">{label}</span>
    </button>
  );
}

function Separator(): JSX.Element {
  return <ChevronRight className="h-3.5 w-3.5 shrink-0 text-text-tertiary" aria-hidden />;
}
