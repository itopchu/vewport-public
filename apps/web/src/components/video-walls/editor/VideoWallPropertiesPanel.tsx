'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import type {
  DirectElementKind,
  VideoWallRect,
  VideoWallTile,
  Playlist,
} from '@vewport/shared-types';
import { Button } from '@/components/shared/button';
import { useConfirm } from '@/components/shared/confirm-dialog';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { Switch } from '@/components/shared/switch';
import { env } from '@/lib/env';
import { formatErrorMessage } from '@/lib/utils';
import { useAuthStore } from '@/stores/authStore';
import {
  MIN_ITEM_SIZE,
  useVideoWallEditorStore,
} from '@/stores/videoWallEditorStore';
import { TilePairCodeDialog } from '@/components/video-walls/TilePairCodeDialog';
import { TileStatusBadge } from '@/components/video-walls/TileStatusBadge';
import {
  TILE_ASPECT_MAX,
  TILE_ASPECT_MIN,
  TILE_ASPECT_PRESETS,
  matchTileAspectPreset,
} from './tile-aspect-presets';
import type { VideoWallTileSource } from './video-wall-data-adapter';

interface VideoWallPropertiesPanelProps {
  playlists: Playlist[];
  /**
   * Platform-admin mode. The admin console gets the FULL tile model (rename /
   * aspect / geometry / enabled / remove, via the admin-scoped tile source) —
   * only "Show pairing code" is suppressed: pairing a physical device is a
   * tenant lifecycle action with no admin route.
   */
  adminMode?: boolean;
  /**
   * Tile lifecycle source — tenant client, or the admin-scoped implementation
   * when the editor runs inside the admin console. The inspector's confirmed
   * Remove-tile DELETEs through it.
   */
  tileSource: VideoWallTileSource;
}

const ELEMENT_KINDS: readonly DirectElementKind[] = ['media', 'text', 'widget'];

/**
 * The right-hand inspector. With no selection it edits layout-level
 * settings (name + virtual canvas size); with an item selected it edits
 * that content window / element / tile. The numeric rect fields are the
 * keyboard-accessible counterpart to dragging on the canvas.
 */
export function VideoWallPropertiesPanel({
  playlists,
  adminMode = false,
  tileSource,
}: VideoWallPropertiesPanelProps): JSX.Element {
  const t = useTranslations('videoWalls.editor');
  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const selection = useVideoWallEditorStore((s) => s.selection);
  const setName = useVideoWallEditorStore((s) => s.setName);
  const setVirtualSize = useVideoWallEditorStore((s) => s.setVirtualSize);
  const updateZone = useVideoWallEditorStore((s) => s.updateZone);
  const updateElement = useVideoWallEditorStore((s) => s.updateElement);
  const setRect = useVideoWallEditorStore((s) => s.setRect);
  const removeSelected = useVideoWallEditorStore((s) => s.removeSelected);

  if (!layout) return <aside className="w-72 border-l border-border" />;

  const zone =
    selection?.kind === 'zone'
      ? layout.zones.find((z) => z.id === selection.id)
      : undefined;
  const element =
    selection?.kind === 'element'
      ? layout.elements.find((e) => e.id === selection.id)
      : undefined;
  const tile = selection?.kind === 'tile' ? tiles[selection.id] : undefined;

  return (
    <aside
      className="flex w-72 shrink-0 flex-col gap-5 overflow-y-auto border-l border-border bg-bg-secondary p-4"
      data-testid="layout-editor-panel"
      data-tour-id="videowall-properties"
    >
      {!selection ? (
        <Section title={t('props.layoutTitle')}>
          <Field label={t('props.name')}>
            <Input
              value={layout.name}
              maxLength={255}
              onChange={(e) => setName(e.target.value)}
              data-testid="layout-editor-name"
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t('props.virtualW')}>
              <Input
                type="number"
                min={1}
                value={layout.virtualW || 1920}
                onChange={(e) =>
                  setVirtualSize(
                    Math.max(1, toInt(e.target.value, layout.virtualW || 1920)),
                    layout.virtualH || 1080,
                  )
                }
                data-testid="layout-editor-virtual-w"
              />
            </Field>
            <Field label={t('props.virtualH')}>
              <Input
                type="number"
                min={1}
                value={layout.virtualH || 1080}
                onChange={(e) =>
                  setVirtualSize(
                    layout.virtualW || 1920,
                    Math.max(1, toInt(e.target.value, layout.virtualH || 1080)),
                  )
                }
                data-testid="layout-editor-virtual-h"
              />
            </Field>
          </div>
          <p className="text-xs leading-relaxed text-text-tertiary">
            {t('props.virtualSizeHint')}
          </p>
          <p className="text-xs leading-relaxed text-text-tertiary">
            {t('props.nothingSelected')}
          </p>
        </Section>
      ) : null}

      {zone ? (
        <Section title={t('props.zoneTitle')}>
          <Field label={t('props.name')}>
            <Input
              value={zone.name}
              maxLength={255}
              onChange={(e) => updateZone(zone.id, { name: e.target.value })}
              data-testid="layout-editor-zone-name"
            />
          </Field>
          <RectFields
            rect={zone.rect}
            onChange={(rect) => setRect('zone', zone.id, rect)}
          />
          <Field label={t('props.playlist')}>
            <Select
              value={zone.playlistId ?? ''}
              onChange={(e) =>
                updateZone(zone.id, { playlistId: e.target.value || null })
              }
              data-testid="layout-editor-zone-playlist"
            >
              <option value="">{t('props.noPlaylist')}</option>
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <DeleteButton label={t('props.deleteZone')} onClick={removeSelected} />
        </Section>
      ) : null}

      {element ? (
        <Section title={t('props.elementTitle')}>
          <Field label={t('props.elementKind')}>
            <Select
              value={element.kind}
              onChange={(e) =>
                updateElement(element.id, {
                  kind: e.target.value as DirectElementKind,
                })
              }
              data-testid="layout-editor-element-kind"
            >
              {ELEMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`kinds.${k}`)}
                </option>
              ))}
            </Select>
          </Field>
          <RectFields
            rect={element.rect}
            onChange={(rect) => setRect('element', element.id, rect)}
          />
          <p className="text-xs leading-relaxed text-text-tertiary">
            {t('props.elementPayloadNote')}
          </p>
          <DeleteButton
            label={t('props.deleteElement')}
            onClick={removeSelected}
          />
        </Section>
      ) : null}

      {tile ? (
        <TileSection
          tile={tile}
          wallId={layout.id}
          adminMode={adminMode}
          tileSource={tileSource}
        />
      ) : null}
    </aside>
  );
}

/**
 * Inspector for one wall tile.
 *
 * Rename / aspect / enabled edit the store's working copy and are persisted
 * by the editor's save as a per-tile PATCH (dirty-tracked) — they never hit
 * the api directly. The two server-lifecycle actions live here instead:
 * "Show pairing code" (operator-shows-code direction: the DASHBOARD displays
 * the code, the DEVICE types it into the player — tenant-only, no admin
 * route) and the confirmed Remove-tile (DELETE through the tile source,
 * then drop the working copy).
 */
function TileSection({
  tile,
  wallId,
  adminMode,
  tileSource,
}: {
  tile: VideoWallTile;
  wallId: string;
  adminMode: boolean;
  tileSource: VideoWallTileSource;
}): JSX.Element {
  const t = useTranslations('videoWalls.editor.tiles.props');
  const tPreset = useTranslations('videoWalls.editor.tiles.presets');
  const patchTile = useVideoWallEditorStore((s) => s.patchTile);
  const removeTile = useVideoWallEditorStore((s) => s.removeTile);
  const setRect = useVideoWallEditorStore((s) => s.setRect);
  const orgSlug = useAuthStore((state) =>
    state.organizations.find((o) => o.id === state.activeOrgId)?.slug,
  );
  const { confirm, confirmElement } = useConfirm();

  const [removing, setRemoving] = useState<boolean>(false);
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);
  const [pairOpen, setPairOpen] = useState<boolean>(false);

  const playerUrl = buildPlayerUrl(tile.slug, orgSlug);
  const playerUrlDisplay = stripScheme(playerUrl);
  const presetId = matchTileAspectPreset(tile.aspectW, tile.aspectH);

  async function copyUrl(): Promise<void> {
    try {
      if (!navigator.clipboard) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(playerUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1500);
      notify.success(t('toast.urlCopied'));
    } catch (err: unknown) {
      notify.error(t('toast.copyFailed', { error: formatErrorMessage(err) }));
    }
  }

  function handleAspectPreset(id: string): void {
    if (id === 'custom') return; // ratio only changes once the numbers are edited
    const preset = TILE_ASPECT_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    patchTile(tile.id, { aspectW: preset.w, aspectH: preset.h });
  }

  function handleAspectField(field: 'w' | 'h', value: number): void {
    const clamped = Math.min(
      TILE_ASPECT_MAX,
      Math.max(TILE_ASPECT_MIN, Math.round(value)),
    );
    patchTile(
      tile.id,
      field === 'w' ? { aspectW: clamped } : { aspectH: clamped },
    );
  }

  /**
   * DELETE the server row first, then drop the working copy — the store
   * action alone never deletes anything, so a failed DELETE leaves the tile
   * intact on the canvas.
   */
  async function handleRemove(): Promise<void> {
    if (removing) return;
    const ok = await confirm({
      title: t('removeConfirmTitle', { name: tile.name }),
      body: t('removeConfirmBody'),
      confirmLabel: t('remove'),
      destructive: true,
    });
    if (!ok) return;
    setRemoving(true);
    try {
      await tileSource.deleteTile(wallId, tile.id);
      removeTile(tile.id);
      notify.success(t('toast.removed', { name: tile.name }));
    } catch (err: unknown) {
      notify.error(t('toast.removeFailed', { error: formatErrorMessage(err) }));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <Section title={t('title')}>
      <Field label={t('name')}>
        <Input
          value={tile.name}
          maxLength={120}
          onChange={(e) => patchTile(tile.id, { name: e.target.value })}
          data-testid="layout-editor-tile-name"
        />
      </Field>

      <div className="flex items-center justify-between">
        <Label className="text-xs font-medium text-text-secondary">
          {t('status')}
        </Label>
        <TileStatusBadge
          status={tile.status}
          testId="layout-editor-tile-status"
        />
      </div>

      <Field label={t('slug')}>
        <Input
          value={tile.slug}
          readOnly
          disabled
          className="font-mono text-xs"
          data-testid="layout-editor-tile-slug"
        />
      </Field>

      <Field label={t('playerUrl')}>
        <div
          className="flex items-center gap-1 rounded-md border border-border bg-bg-elevated px-2 py-1.5"
          data-testid="layout-editor-tile-url"
        >
          <span
            className="min-w-0 flex-1 select-all truncate font-mono text-xs text-text-primary"
            title={playerUrlDisplay}
          >
            {playerUrlDisplay}
          </span>
          <button
            type="button"
            onClick={() => void copyUrl()}
            aria-label={t('copyUrlAria')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-text-tertiary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
            data-testid="layout-editor-tile-copy-url"
          >
            {copiedUrl ? (
              <Check className="h-3 w-3" aria-hidden />
            ) : (
              <Copy className="h-3 w-3" aria-hidden />
            )}
          </button>
        </div>
      </Field>

      <div className="flex items-center justify-between">
        <Label
          htmlFor="layout-editor-tile-enabled"
          className="text-xs font-medium text-text-secondary"
        >
          {t('enabled')}
        </Label>
        <Switch
          id="layout-editor-tile-enabled"
          checked={tile.enabled}
          onCheckedChange={(checked) => patchTile(tile.id, { enabled: checked })}
          data-testid="layout-editor-tile-enabled"
        />
      </div>
      <p className="text-[0.6875rem] leading-snug text-text-tertiary">
        {t('enabledHint')}
      </p>

      <Field label={t('aspect')}>
        <Select
          value={presetId}
          onChange={(e) => handleAspectPreset(e.target.value)}
          data-testid="layout-editor-tile-aspect-preset"
        >
          {TILE_ASPECT_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {tPreset(p.labelKey)}
            </option>
          ))}
          <option value="custom">{tPreset('custom')}</option>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('aspectW')}>
          <Input
            type="number"
            min={TILE_ASPECT_MIN}
            max={TILE_ASPECT_MAX}
            value={tile.aspectW}
            onChange={(e) =>
              handleAspectField('w', toInt(e.target.value, tile.aspectW))
            }
            data-testid="layout-editor-tile-aspect-w"
          />
        </Field>
        <Field label={t('aspectH')}>
          <Input
            type="number"
            min={TILE_ASPECT_MIN}
            max={TILE_ASPECT_MAX}
            value={tile.aspectH}
            onChange={(e) =>
              handleAspectField('h', toInt(e.target.value, tile.aspectH))
            }
            data-testid="layout-editor-tile-aspect-h"
          />
        </Field>
      </div>

      <RectFields
        rect={tile.viewport}
        onChange={(rect) => setRect('tile', tile.id, rect)}
        aspectRatio={tile.aspectH > 0 ? tile.aspectW / tile.aspectH : undefined}
      />

      {/* OPERATOR-SHOWS-CODE pairing: the dashboard displays the minted code
          and the device types it into the player. Pairing a physical device
          is a tenant lifecycle action with no admin route — hidden in the
          admin console. */}
      {adminMode ? null : (
        <Button
          type="button"
          variant="secondary"
          onClick={() => setPairOpen(true)}
          className="w-full justify-center gap-1.5"
          data-testid="layout-editor-tile-pair-code"
        >
          <KeyRound className="h-3.5 w-3.5" aria-hidden />
          {t('showPairCode')}
        </Button>
      )}

      <DeleteButton
        label={t('remove')}
        onClick={() => void handleRemove()}
        disabled={removing}
      />

      {adminMode ? null : (
        <TilePairCodeDialog
          open={pairOpen}
          onOpenChange={setPairOpen}
          wallId={wallId}
          tile={tile}
        />
      )}
      {confirmElement}
    </Section>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section className="space-y-3">
      <h2 className="font-display text-xs font-semibold uppercase tracking-wide text-text-tertiary">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <div className="space-y-1">
      <Label className="text-xs font-medium text-text-secondary">{label}</Label>
      {children}
    </div>
  );
}

function RectFields({
  rect,
  onChange,
  aspectRatio,
}: {
  rect: VideoWallRect;
  onChange: (rect: VideoWallRect) => void;
  /** When set, W and H drive each other so the rect keeps this w/h. */
  aspectRatio?: number;
}): JSX.Element {
  const t = useTranslations('videoWalls.editor');
  function set(patch: Partial<VideoWallRect>): void {
    const next: VideoWallRect = { ...rect, ...patch };
    if (aspectRatio && aspectRatio > 0) {
      if (patch.w !== undefined) {
        next.h = Math.max(MIN_ITEM_SIZE, Math.round(next.w / aspectRatio));
      } else if (patch.h !== undefined) {
        next.w = Math.max(MIN_ITEM_SIZE, Math.round(next.h * aspectRatio));
      }
    }
    // No outer bounds — the playground is unbounded. Only enforce the
    // minimum item size so a rect can't collapse to zero.
    next.w = Math.max(MIN_ITEM_SIZE, next.w);
    next.h = Math.max(MIN_ITEM_SIZE, next.h);
    onChange(next);
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      <Field label={t('props.x')}>
        <Input
          type="number"
          value={rect.x}
          onChange={(e) => set({ x: toInt(e.target.value, rect.x) })}
          data-testid="layout-editor-rect-x"
        />
      </Field>
      <Field label={t('props.y')}>
        <Input
          type="number"
          value={rect.y}
          onChange={(e) => set({ y: toInt(e.target.value, rect.y) })}
          data-testid="layout-editor-rect-y"
        />
      </Field>
      <Field label={t('props.w')}>
        <Input
          type="number"
          value={rect.w}
          onChange={(e) => set({ w: toInt(e.target.value, rect.w) })}
          data-testid="layout-editor-rect-w"
        />
      </Field>
      <Field label={t('props.h')}>
        <Input
          type="number"
          value={rect.h}
          onChange={(e) => set({ h: toInt(e.target.value, rect.h) })}
          data-testid="layout-editor-rect-h"
        />
      </Field>
    </div>
  );
}

function DeleteButton({
  label,
  onClick,
  disabled = false,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <Button
      variant="danger"
      size="sm"
      className="w-full"
      onClick={onClick}
      disabled={disabled}
      data-testid="layout-editor-delete"
    >
      <Trash2 className="h-4 w-4" aria-hidden />
      {label}
    </Button>
  );
}

/** Parse an integer input, falling back to `fallback` on empty/NaN. */
function toInt(value: string, fallback: number): number {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

function stripScheme(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

function buildPlayerUrl(slug: string, orgSlug: string | undefined): string {
  const base = env.playerUrl.replace(/\/$/, '');
  return orgSlug && orgSlug.length > 0
    ? `${base}/${orgSlug}/${slug}`
    : `${base}/${slug}`;
}
