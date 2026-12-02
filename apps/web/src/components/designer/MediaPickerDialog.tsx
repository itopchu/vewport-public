'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { MediaAssetStatus, MediaType, type MediaAsset } from '@vewport/shared-types';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { LoadingSpinner } from '@/components/shared/loading-spinner';
import { QueryError } from '@/components/shared/query-error';
import { MediaGrid } from '@/components/media/MediaGrid';
import { UploadDropzone } from '@/components/media/UploadDropzone';
import {
  flattenMediaPages,
  useInvalidateMedia,
  useMediaList,
} from '@/hooks/useMedia';
import { useAdminOrgMediaList } from '@/hooks/useAdmin';
import { useAdminMediaOrgId } from './AdminMediaSourceContext';
import { useMediaStore } from '@/stores/mediaStore';
import { cn } from '@/lib/utils';
import { Search } from 'lucide-react';

type PickerTab = 'library' | 'upload';

type PickableMediaType = MediaType.IMAGE | MediaType.VIDEO | MediaType.AUDIO;

interface MediaPickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mediaType: PickableMediaType;
  onSelect: (asset: MediaAsset) => void;
}

export function MediaPickerDialog({
  open,
  onOpenChange,
  mediaType,
  onSelect,
}: MediaPickerDialogProps): JSX.Element {
  const [tab, setTab] = useState<PickerTab>('library');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // When picking for a VIDEO element, external EMBED (iframe) and STREAM
  // (real <video>) assets are valid sources too — both are "video-like". The
  // list API filters by a single mediaType, so for video we fetch unfiltered
  // and keep VIDEO + EMBED + STREAM client-side; image/audio pickers keep the
  // exact server-side filter.
  const allowExternalVideo = mediaType === MediaType.VIDEO;

  // Admin mode: when the designer runs inside the platform-admin console the
  // picker lists the TARGET org's media through the admin endpoint (admin
  // token, no tenant org) instead of the tenant `activeOrgId`-scoped list.
  // `null` ⇒ tenant designer (the default, unchanged path).
  const adminOrgId = useAdminMediaOrgId();
  const isAdmin = adminOrgId !== null;

  // ST-3: back the picker with the SAME cache-backed query the Library page
  // uses instead of a one-shot fetch-on-open. The query polls every 2 s while
  // any loaded asset is `processing` (so a just-uploaded asset flips to ready
  // in place) and shares its cache key with the rest of the app, so an upload
  // made elsewhere becomes visible here without reopening the dialog.
  //
  // Both queries are always called (rules of hooks); only the active source is
  // `enabled` (the tenant query is disabled in admin mode and vice-versa), so
  // exactly one fetch runs.
  const invalidateMedia = useInvalidateMedia();
  const tenantQuery = useMediaList(
    {
      pageSize: 48,
      ...(allowExternalVideo ? {} : { mediaType }),
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    },
    !isAdmin,
  );
  const adminQuery = useAdminOrgMediaList(isAdmin ? adminOrgId : null, {
    ...(allowExternalVideo ? {} : { mediaType }),
    ...(debouncedSearch ? { search: debouncedSearch } : {}),
  });
  const queryLoading = isAdmin ? adminQuery.isLoading : tenantQuery.isLoading;
  const queryError = isAdmin ? adminQuery.isError : tenantQuery.isError;
  const retryQuery = (): void => {
    if (isAdmin) void adminQuery.refetch();
    else void tenantQuery.refetch();
  };

  const allAssets = useMemo(() => {
    if (isAdmin) {
      return (adminQuery.data?.pages ?? []).flatMap((p) => p.data);
    }
    return flattenMediaPages(tenantQuery.data);
  }, [isAdmin, adminQuery.data, tenantQuery.data]);
  const loading = queryLoading && allAssets.length === 0;

  useEffect(() => {
    if (queryError) {
      notify.error('Failed to load media library.');
    }
  }, [queryError]);

  const isSelectableType = useCallback(
    (t: MediaType): boolean =>
      t === mediaType ||
      (allowExternalVideo &&
        (t === MediaType.EMBED || t === MediaType.STREAM)),
    [allowExternalVideo, mediaType],
  );

  // The picker's relevant assets: the requested type (plus external
  // video-likes when picking for a video element). Includes still-processing
  // rows so a fresh upload is visible immediately; selection is gated to
  // READY below.
  const relevant = useMemo(
    () => allAssets.filter((a) => isSelectableType(a.mediaType)),
    [allAssets, isSelectableType],
  );

  // READY first, then still-processing tiles after them so they read as
  // "incoming" rather than gaps in the grid.
  const visible = useMemo(() => {
    const ready = relevant.filter((a) => a.status === MediaAssetStatus.READY);
    const processing = relevant.filter(
      (a) => a.status === MediaAssetStatus.PROCESSING,
    );
    return [...ready, ...processing];
  }, [relevant]);

  const selected = useMemo(
    () =>
      visible.find(
        (a) => a.id === selectedId && a.status === MediaAssetStatus.READY,
      ) ?? null,
    [visible, selectedId],
  );

  useEffect(() => {
    if (!open) {
      setSelectedId(null);
      setSearch('');
      setDebouncedSearch('');
      setTab('library');
    }
  }, [open]);

  const handleSelect = (asset: MediaAsset): void => {
    // Still-processing tiles are shown but not selectable.
    if (asset.status !== MediaAssetStatus.READY) return;
    setSelectedId(asset.id);
  };

  const handleConfirm = (): void => {
    if (!selected) return;
    onSelect(selected);
    onOpenChange(false);
  };

  const handleUploaded = useCallback(
    (asset: MediaAsset, duplicate: boolean): void => {
      useMediaStore.getState().upsertAsset(asset);
      if (duplicate) {
        notify.info(`${asset.fileName} already exists — reusing.`);
      } else {
        notify.success(`Uploaded ${asset.fileName}`);
      }
      // Refresh the shared media cache so the new (or just-finalized) asset
      // appears in the grid; the query's processing-poll then flips it to
      // ready in place without a reopen.
      void invalidateMedia();
      if (asset.status === MediaAssetStatus.READY && isSelectableType(asset.mediaType)) {
        onSelect(asset);
        onOpenChange(false);
      } else if (isSelectableType(asset.mediaType)) {
        setSelectedId(asset.id);
        setTab('library');
      }
    },
    [invalidateMedia, onOpenChange, onSelect, isSelectableType],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl" data-testid="media-picker">
        <DialogHeader>
          <DialogTitle>Pick from media library</DialogTitle>
          <DialogDescription>
            {isAdmin
              ? `Choose an existing ${mediaType} from this account's library.`
              : `Choose an existing ${mediaType} or upload a new one.`}
          </DialogDescription>
        </DialogHeader>

        {/* Admin mode lists a customer's library read-only — there is no
            admin upload endpoint, so the Upload tab is hidden. */}
        {isAdmin ? null : (
          <div className="flex items-center gap-2 border-b border-border">
            <button
              type="button"
              onClick={() => setTab('library')}
              data-testid="media-picker-tab-library"
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                tab === 'library'
                  ? 'border-accent-primary text-text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary',
              )}
            >
              Library
            </button>
            <button
              type="button"
              onClick={() => setTab('upload')}
              data-testid="media-picker-tab-upload"
              className={cn(
                '-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                tab === 'upload'
                  ? 'border-accent-primary text-text-primary'
                  : 'border-transparent text-text-secondary hover:text-text-primary',
              )}
            >
              Upload
            </button>
          </div>
        )}

        <div className="min-h-[22.5rem]">
          {isAdmin || tab === 'library' ? (
            <div className="space-y-3">
              <div className="relative">
                <Search
                  aria-hidden
                  className="h-3.5 w-3.5 pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
                />
                <Input
                  type="search"
                  placeholder="Search library…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                  aria-label="Search library"
                  data-testid="media-picker-search"
                />
              </div>

              <div className="max-h-[30rem] overflow-y-auto rounded-md border border-border bg-bg-primary">
                {loading ? (
                  <div className="flex items-center justify-center py-16">
                    <LoadingSpinner />
                  </div>
                ) : queryError ? (
                  <div className="p-6">
                    <QueryError
                      testId="media-picker-error"
                      message="Couldn't load the media library."
                      onRetry={retryQuery}
                    />
                  </div>
                ) : visible.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 p-12 text-center text-sm text-text-secondary">
                    <p>
                      {isAdmin
                        ? `No ${mediaType}s in this account's library.`
                        : `No ${mediaType}s in your library yet.`}
                    </p>
                    {isAdmin ? null : (
                      <Button variant="secondary" onClick={() => setTab('upload')}>
                        Upload one
                      </Button>
                    )}
                  </div>
                ) : (
                  <MediaGrid
                    assets={visible}
                    selectedId={selectedId ?? undefined}
                    onSelect={handleSelect}
                  />
                )}
              </div>
            </div>
          ) : (
            <UploadDropzone onUploaded={handleUploaded} compact />
          )}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            disabled={!selected}
            data-testid="media-picker-confirm"
          >
            Use selected
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
