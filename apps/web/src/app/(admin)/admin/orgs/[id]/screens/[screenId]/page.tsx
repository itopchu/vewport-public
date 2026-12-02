'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Loader2, ShieldAlert } from 'lucide-react';
import { ScreenOrientation } from '@vewport/shared-types';
import {
  useAdminOrgSummary,
  useAdminScreenDetail,
  useAssignAdminScreenGroup,
  useAssignAdminScreenPlaylist,
  useSetAdminScreenEmergencyOverride,
  useUpdateAdminScreen,
} from '@/hooks/useAdmin';
import { listAdminPlaylists, type AdminUpdateScreenPayload } from '@/lib/admin-api';
import { uuidRegex } from '@/components/designer/designer-utils';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { Card } from '@/components/shared/card';
import { QueryError } from '@/components/shared/query-error';
import { formatErrorMessage } from '@/lib/utils';

/**
 * Platform-admin SCREEN-settings editor wrapper.
 *
 * Edits ANY org's screen settings + group / now-playing-content assignment from
 * the admin console — admin token, NO `X-Org-Id`, no impersonation. The server
 * reuses the tenant ScreensService with a SUPER_ADMIN ownership bypass so an
 * unclaimed-pool screen is still editable and the live-binding fan-out fires.
 *
 * Screens are FORM-based (not a canvas), so unlike the design editor there is
 * no adapter / `DesignerShell` — this is a focused settings form. The org id
 * comes from the SHARED `[id]` slug (Next.js forbids a sibling `[orgId]`);
 * `[screenId]` is the screen.
 */
export default function AdminScreenEditorPage(): JSX.Element {
  const params = useParams<{ id: string; screenId: string }>();
  const orgId = params?.id ?? '';
  const screenId = params?.screenId ?? '';

  const validIds = uuidRegex.test(orgId) && uuidRegex.test(screenId);

  const detail = useAdminScreenDetail(screenId, validIds);
  const summary = useAdminOrgSummary(orgId);

  // Playlist options for the now-playing select (cross-org, scoped to this org).
  // Groups have no admin listing endpoint, so the group field is a clearable
  // UUID input rather than a select — see the field below.
  const playlists = useQuery({
    queryKey: ['admin', 'screen-editor', 'playlists', orgId],
    queryFn: () => listAdminPlaylists({ orgId, pageSize: 100 }),
    enabled: validIds,
    staleTime: 30_000,
  });

  const updateScreen = useUpdateAdminScreen();
  const assignGroup = useAssignAdminScreenGroup();
  const assignPlaylist = useAssignAdminScreenPlaylist();
  const setOverride = useSetAdminScreenEmergencyOverride();

  const screen = detail.data;
  const orgName =
    summary.data?.org.name ?? screen?.organizationName ?? 'account';

  // Local editable form state, seeded from the loaded screen once.
  const [form, setForm] = useState({
    name: '',
    slug: '',
    orientation: ScreenOrientation.LANDSCAPE,
    resolutionW: '1920',
    resolutionH: '1080',
    groupId: '',
    playlistId: '',
    emergencyOverrideUrl: '',
  });
  const [seeded, setSeeded] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (screen && !seeded) {
      setForm({
        name: screen.name,
        slug: screen.slug,
        orientation: screen.orientation,
        resolutionW: String(screen.resolutionW),
        resolutionH: String(screen.resolutionH),
        groupId: screen.currentGroupId ?? '',
        playlistId: screen.currentPlaylistId ?? '',
        emergencyOverrideUrl: screen.emergencyOverrideUrl ?? '',
      });
      setSeeded(true);
    }
  }, [screen, seeded]);

  const saving =
    updateScreen.isPending ||
    assignGroup.isPending ||
    assignPlaylist.isPending ||
    setOverride.isPending;

  const mutationError =
    updateScreen.error ??
    assignGroup.error ??
    assignPlaylist.error ??
    setOverride.error ??
    null;

  const playlistOptions = useMemo(
    () => playlists.data?.data ?? [],
    [playlists.data],
  );

  async function handleSaveSettings(): Promise<void> {
    if (!screen) return;
    setFeedback(null);
    // Warn before changing a name/slug — the slug is the tenant's player kiosk
    // URL; a name change regenerates it server-side.
    const slugChanging =
      form.slug !== screen.slug || form.name !== screen.name;
    if (slugChanging) {
      const ok = window.confirm(
        'Changing the name or slug changes this screen’s player kiosk URL ' +
          'and breaks any previously shared link. Continue?',
      );
      if (!ok) return;
    }
    const payload: AdminUpdateScreenPayload = {
      name: form.name,
      slug: form.slug,
      orientation: form.orientation,
      resolutionW: Number(form.resolutionW),
      resolutionH: Number(form.resolutionH),
    };
    const updated = await updateScreen.mutateAsync({ id: screen.id, payload });
    setForm((f) => ({
      ...f,
      name: updated.name,
      slug: updated.slug,
      orientation: updated.orientation,
      resolutionW: String(updated.resolutionW),
      resolutionH: String(updated.resolutionH),
    }));
    setFeedback('Settings saved.');
  }

  async function handleSaveGroup(): Promise<void> {
    if (!screen) return;
    setFeedback(null);
    const groupId = form.groupId.trim() === '' ? null : form.groupId.trim();
    await assignGroup.mutateAsync({ id: screen.id, groupId });
    setFeedback('Group updated.');
  }

  async function handleSavePlaylist(): Promise<void> {
    if (!screen) return;
    setFeedback(null);
    const playlistId = form.playlistId === '' ? null : form.playlistId;
    const updated = await assignPlaylist.mutateAsync({
      id: screen.id,
      playlistId,
    });
    setForm((f) => ({ ...f, playlistId: updated.currentPlaylistId ?? '' }));
    setFeedback('Now-playing content updated.');
  }

  async function handleSaveOverride(): Promise<void> {
    if (!screen) return;
    setFeedback(null);
    const url =
      form.emergencyOverrideUrl.trim() === ''
        ? null
        : form.emergencyOverrideUrl.trim();
    const updated = await setOverride.mutateAsync({ id: screen.id, url });
    setForm((f) => ({
      ...f,
      emergencyOverrideUrl: updated.emergencyOverrideUrl ?? '',
    }));
    setFeedback(url === null ? 'Emergency override cleared.' : 'Emergency override set.');
  }

  if (!validIds) {
    return (
      <div className="flex flex-col gap-4" data-testid="admin-screen-editor-invalid">
        <Link
          href="/admin"
          className="inline-flex items-center gap-2 text-sm text-text-secondary transition-colors hover:text-text-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          Back to console
        </Link>
        <p className="text-sm text-status-error">Invalid screen or organization id.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="admin-screen-editor">
      <div className="flex flex-wrap items-center gap-3">
        <Link
          href={`/admin/orgs/${orgId}`}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
          data-testid="admin-screen-editor-back"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          <span>Back to {orgName}</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert
            className="h-4 w-4 flex-shrink-0 text-status-warning"
            aria-hidden
          />
          <p className="truncate text-sm text-text-primary">
            Editing screen{' '}
            <span className="font-medium">{screen?.name ?? 'Screen'}</span>
            <span className="text-text-tertiary"> · {orgName}</span>
          </p>
        </div>
        <span className="ml-auto flex-shrink-0 rounded-full border border-border bg-bg-tertiary px-2 py-0.5 text-2xs font-medium uppercase tracking-wider text-text-secondary">
          Platform admin
        </span>
      </div>

      {detail.isLoading ? (
        <div
          className="flex items-center justify-center gap-2 py-10 text-sm text-text-secondary"
          data-testid="admin-screen-editor-loading"
        >
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Loading screen…
        </div>
      ) : detail.isError ? (
        <QueryError
          testId="admin-screen-editor-error"
          message="Couldn't load this screen."
          error={detail.error}
          onRetry={detail.refetch}
        />
      ) : !screen ? (
        <Card data-testid="admin-screen-editor-error">
          <p className="text-sm text-status-error">Screen not found.</p>
        </Card>
      ) : (
        <>
          {(feedback || mutationError) && (
            <div
              className={
                mutationError
                  ? 'rounded-md border border-status-error/40 bg-status-error/10 px-3 py-2 text-sm text-status-error'
                  : 'rounded-md border border-status-success/40 bg-status-success/10 px-3 py-2 text-sm text-status-success'
              }
              data-testid="admin-screen-editor-feedback"
              role="status"
            >
              {mutationError ? formatErrorMessage(mutationError) : feedback}
            </div>
          )}

          {/* Settings */}
          <Card className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold text-text-primary">Settings</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="screen-name">Name</Label>
                <Input
                  id="screen-name"
                  value={form.name}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  data-testid="admin-screen-name"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="screen-slug">Slug</Label>
                <Input
                  id="screen-slug"
                  value={form.slug}
                  onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))}
                  data-testid="admin-screen-slug"
                />
                <p className="text-xs text-text-tertiary">
                  Used in the player kiosk URL. Changing it breaks any shared link.
                </p>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="screen-orientation">Orientation</Label>
                <Select
                  id="screen-orientation"
                  value={form.orientation}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      orientation: e.target.value as ScreenOrientation,
                    }))
                  }
                  data-testid="admin-screen-orientation"
                >
                  <option value={ScreenOrientation.LANDSCAPE}>Landscape</option>
                  <option value={ScreenOrientation.PORTRAIT}>Portrait</option>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Resolution (W × H)</Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={320}
                    max={7680}
                    value={form.resolutionW}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, resolutionW: e.target.value }))
                    }
                    aria-label="Resolution width"
                    data-testid="admin-screen-res-w"
                  />
                  <span className="text-text-tertiary">×</span>
                  <Input
                    type="number"
                    min={240}
                    max={4320}
                    value={form.resolutionH}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, resolutionH: e.target.value }))
                    }
                    aria-label="Resolution height"
                    data-testid="admin-screen-res-h"
                  />
                </div>
              </div>
            </div>
            <div>
              <Button
                onClick={() => void handleSaveSettings()}
                disabled={saving}
                data-testid="admin-screen-save-settings"
              >
                {updateScreen.isPending ? 'Saving…' : 'Save settings'}
              </Button>
            </div>
          </Card>

          {/* Now-playing content (playlist) */}
          <Card className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold text-text-primary">
              Now-playing content
            </h2>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="screen-playlist">Playlist</Label>
              <Select
                id="screen-playlist"
                value={form.playlistId}
                onChange={(e) =>
                  setForm((f) => ({ ...f, playlistId: e.target.value }))
                }
                disabled={playlists.isLoading}
                data-testid="admin-screen-playlist"
              >
                <option value="">— None —</option>
                {playlistOptions.map((pl) => (
                  <option key={pl.id} value={pl.id}>
                    {pl.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Button
                onClick={() => void handleSavePlaylist()}
                disabled={saving}
                data-testid="admin-screen-save-playlist"
              >
                {assignPlaylist.isPending ? 'Saving…' : 'Save content'}
              </Button>
            </div>
          </Card>

          {/* Group membership */}
          <Card className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold text-text-primary">Group</h2>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="screen-group">Group ID</Label>
              <Input
                id="screen-group"
                value={form.groupId}
                onChange={(e) =>
                  setForm((f) => ({ ...f, groupId: e.target.value }))
                }
                placeholder="Group UUID, or empty to clear"
                data-testid="admin-screen-group"
              />
              <p className="text-xs text-text-tertiary">
                Enter a screen-group UUID, or leave empty to remove the screen
                from its group.
              </p>
            </div>
            <div>
              <Button
                variant="secondary"
                onClick={() => void handleSaveGroup()}
                disabled={saving}
                data-testid="admin-screen-save-group"
              >
                {assignGroup.isPending ? 'Saving…' : 'Save group'}
              </Button>
            </div>
          </Card>

          {/* Emergency override */}
          <Card className="flex flex-col gap-4">
            <h2 className="text-lg font-semibold text-text-primary">
              Emergency override
            </h2>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="screen-override">Takeover URL</Label>
              <Input
                id="screen-override"
                value={form.emergencyOverrideUrl}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    emergencyOverrideUrl: e.target.value,
                  }))
                }
                placeholder="https://…, or empty to clear"
                data-testid="admin-screen-override"
              />
              <p className="text-xs text-text-tertiary">
                A public http(s) URL rendered full-screen above all other
                content until cleared. SSRF-guarded.
              </p>
            </div>
            <div>
              <Button
                variant="secondary"
                onClick={() => void handleSaveOverride()}
                disabled={saving}
                data-testid="admin-screen-save-override"
              >
                {setOverride.isPending ? 'Saving…' : 'Save override'}
              </Button>
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
