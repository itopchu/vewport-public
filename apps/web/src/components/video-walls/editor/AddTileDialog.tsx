'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Loader2 } from 'lucide-react';
import { notify } from '@/lib/notify';
import { Button } from '@/components/shared/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shared/dialog';
import { Input } from '@/components/shared/input';
import { Label } from '@/components/shared/label';
import { Select } from '@/components/shared/select';
import { formatErrorMessage } from '@/lib/utils';
import { useVideoWallEditorStore } from '@/stores/videoWallEditorStore';
import {
  TILE_ASPECT_MAX,
  TILE_ASPECT_MIN,
  TILE_ASPECT_PRESETS,
} from './tile-aspect-presets';
import type { VideoWallTileSource } from './video-wall-data-adapter';

interface AddTileDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Tile lifecycle source — tenant client, or the admin-scoped
   * implementation when the editor runs inside the admin console.
   */
  tileSource: VideoWallTileSource;
}

interface FormState {
  name: string;
  presetId: string;
  customW: number;
  customH: number;
}

function initialFormState(): FormState {
  return { name: '', presetId: '16:9', customW: 16, customH: 9 };
}

/**
 * Dialog opened by the wall editor's "Add tile" button.
 *
 * Encodes the "add tile asks ONLY for a name + ratio" contract: the operator
 * names the tile and picks its aspect ratio (preset or custom W:H) — the
 * slug, native resolution, auto-tiled viewport and pairing identity are all
 * derived server-side by `POST /v1/video-walls/:wallId/tiles` (or its
 * admin-scoped counterpart, via `tileSource`). On success the returned row
 * is registered in the editor store and SELECTED on the canvas so the
 * operator immediately sees and can position its frame; the device is
 * paired later from the tile inspector's operator-shows-code flow.
 */
export function AddTileDialog({
  open,
  onOpenChange,
  tileSource,
}: AddTileDialogProps): JSX.Element {
  const t = useTranslations('videoWalls.editor.tiles.addDialog');
  const tPreset = useTranslations('videoWalls.editor.tiles.presets');
  const tCommon = useTranslations('common');

  const layout = useVideoWallEditorStore((s) => s.layout);
  const tiles = useVideoWallEditorStore((s) => s.tiles);
  const addTile = useVideoWallEditorStore((s) => s.addTile);

  const [form, setForm] = useState<FormState>(initialFormState);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  /** Reset on close so reopening starts clean. */
  useEffect(() => {
    if (!open) {
      setForm(initialFormState());
      setSubmitting(false);
      setValidationError(null);
    }
  }, [open]);

  function update(patch: Partial<FormState>): void {
    setForm((prev) => ({ ...prev, ...patch }));
    setValidationError(null);
  }

  /** The reduced ratio the current form state resolves to. */
  function resolveAspect(): { w: number; h: number } {
    if (form.presetId === 'custom') {
      return { w: form.customW, h: form.customH };
    }
    const preset = TILE_ASPECT_PRESETS.find((p) => p.id === form.presetId);
    return preset ? { w: preset.w, h: preset.h } : { w: 16, h: 9 };
  }

  function validate(): string | null {
    const name = form.name.trim();
    if (name.length === 0) return t('errors.nameRequired');
    if (name.length > 120) return t('errors.nameMax');
    const { w, h } = resolveAspect();
    if (
      !Number.isInteger(w) ||
      !Number.isInteger(h) ||
      w < TILE_ASPECT_MIN ||
      w > TILE_ASPECT_MAX ||
      h < TILE_ASPECT_MIN ||
      h > TILE_ASPECT_MAX
    ) {
      return t('errors.aspectRange');
    }
    return null;
  }

  async function handleSubmit(): Promise<void> {
    if (!layout || submitting) return;
    const err = validate();
    if (err) {
      setValidationError(err);
      return;
    }
    setSubmitting(true);
    const { w, h } = resolveAspect();
    try {
      const created = await tileSource.createTile(layout.id, {
        name: form.name.trim(),
        aspectW: w,
        aspectH: h,
      });
      // Registers the server row AND selects it, so the fresh frame is
      // highlighted on the canvas the moment the dialog closes.
      addTile(created);
      notify.success(t('toast.created', { name: created.name }));
      onOpenChange(false);
    } catch (e: unknown) {
      notify.error(t('toast.createFailed', { error: formatErrorMessage(e) }));
    } finally {
      setSubmitting(false);
    }
  }

  const namePlaceholder = t('fields.namePlaceholder', {
    n: Object.keys(tiles).length + 1,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md"
        data-testid="layout-editor-add-tile-dialog"
      >
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1">
            <Label className="text-xs font-medium text-text-secondary">
              {t('fields.nameLabel')}
            </Label>
            <Input
              value={form.name}
              maxLength={120}
              autoFocus
              placeholder={namePlaceholder}
              onChange={(e) => update({ name: e.target.value })}
              data-testid="layout-editor-add-tile-name"
            />
          </div>

          <div className="space-y-1">
            <Label className="text-xs font-medium text-text-secondary">
              {t('fields.aspectLabel')}
            </Label>
            <Select
              value={form.presetId}
              onChange={(e) => update({ presetId: e.target.value })}
              data-testid="layout-editor-add-tile-aspect"
            >
              {TILE_ASPECT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {tPreset(p.labelKey)}
                </option>
              ))}
              <option value="custom">{tPreset('custom')}</option>
            </Select>
          </div>

          {form.presetId === 'custom' ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label className="text-xs font-medium text-text-secondary">
                  {t('fields.customW')}
                </Label>
                <Input
                  type="number"
                  min={TILE_ASPECT_MIN}
                  max={TILE_ASPECT_MAX}
                  value={form.customW}
                  onChange={(e) =>
                    update({ customW: toInt(e.target.value, form.customW) })
                  }
                  data-testid="layout-editor-add-tile-aspect-w"
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs font-medium text-text-secondary">
                  {t('fields.customH')}
                </Label>
                <Input
                  type="number"
                  min={TILE_ASPECT_MIN}
                  max={TILE_ASPECT_MAX}
                  value={form.customH}
                  onChange={(e) =>
                    update({ customH: toInt(e.target.value, form.customH) })
                  }
                  data-testid="layout-editor-add-tile-aspect-h"
                />
              </div>
            </div>
          ) : null}

          <p className="text-xs leading-relaxed text-text-tertiary">
            {t('fields.aspectHint')}
          </p>

          {validationError ? (
            <p
              className="rounded-md border border-status-error/40 bg-status-error/10 px-3 py-2 text-xs text-status-error"
              role="alert"
              data-testid="layout-editor-add-tile-error"
            >
              {validationError}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tCommon('cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={submitting || !layout}
            data-testid="layout-editor-add-tile-submit"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('submitting')}
              </>
            ) : (
              t('submit')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Parse an integer input, falling back to `fallback` on empty/NaN. */
function toInt(value: string, fallback: number): number {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}
