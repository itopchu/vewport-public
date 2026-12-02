'use client';

import { useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import { detectEmbed, type EmbedProvider, type MediaAsset } from '@vewport/shared-types';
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
import { Label } from '@/components/shared/label';
import { addEmbedMedia } from '@/lib/media-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { Globe, Link2, Loader2, Youtube } from 'lucide-react';

interface AddUrlDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Tags applied to the created embed (e.g. the active library filter). */
  defaultTags?: string[];
  /** Fired with the created EMBED asset (so callers can refresh / select it). */
  onAdded?: (asset: MediaAsset) => void;
}

/**
 * "Add URL" dialog — create an external EMBED media asset (YouTube / Vimeo /
 * generic web page) rendered as a sandboxed iframe (ZERO egress; we do NOT
 * proxy). This is the first-class, discoverable entry point for embeds; it
 * reuses {@link addEmbedMedia} (POST /v1/media/embed) and {@link detectEmbed}
 * for client-side validation + a live provider label.
 *
 * Note: an external live/on-demand video STREAM (HLS / progressive file,
 * played in a real `<video>` with optional auth) is a different content type
 * — that lives in `AddStreamDialog`. A YouTube/Vimeo link is NOT a stream and
 * is rejected there with a pointer back here.
 */
export function AddUrlDialog({
  open,
  onOpenChange,
  defaultTags,
  onAdded,
}: AddUrlDialogProps): JSX.Element {
  const t = useTranslations('media.url');
  const getErrorMessage = useErrorMessage();

  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const trimmed = url.trim();

  /** Live client-side detection (null until the URL is a usable http(s) embed). */
  const detected = useMemo(
    () => (trimmed.length > 0 ? detectEmbed(trimmed) : null),
    [trimmed],
  );

  const reset = (): void => {
    setUrl('');
    setError(null);
  };

  const handleOpenChange = (next: boolean): void => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSubmit = async (): Promise<void> => {
    setError(null);
    if (trimmed.length === 0) {
      setError(t('required'));
      return;
    }
    if (!detected) {
      setError(t('invalid'));
      return;
    }
    setSubmitting(true);
    try {
      const asset = await addEmbedMedia(trimmed, { tags: defaultTags });
      notify.success(t('added', { name: asset.fileName }));
      onAdded?.(asset);
      handleOpenChange(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md" data-testid="add-url-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link2 size={18} aria-hidden className="text-text-tertiary" />
            {t('title')}
          </DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="add-url-input">{t('urlLabel')}</Label>
            <Input
              id="add-url-input"
              type="url"
              inputMode="url"
              value={url}
              autoFocus
              onChange={(e) => {
                setUrl(e.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !submitting) {
                  e.preventDefault();
                  void handleSubmit();
                }
              }}
              placeholder={t('urlPlaceholder')}
              aria-invalid={error ? true : undefined}
              data-testid="add-url-input"
            />
            {detected ? (
              <DetectedLabel
                provider={detected.provider}
                label={providerLabel(detected.provider, t)}
              />
            ) : (
              <p className="text-3xs text-text-tertiary">{t('hint')}</p>
            )}
          </div>

          {error && (
            <p className="text-xs text-status-error" data-testid="add-url-error">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="secondary" onClick={() => handleOpenChange(false)}>
            {t('cancel')}
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            disabled={submitting || trimmed.length === 0}
            data-testid="add-url-submit"
          >
            {submitting ? (
              <Loader2 size={16} aria-hidden className="animate-spin" />
            ) : (
              <Link2 size={16} aria-hidden />
            )}
            {submitting ? t('adding') : t('addButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Map a detected provider to its i18n provider-name key. */
function providerKey(provider: EmbedProvider): 'providerYoutube' | 'providerVimeo' | 'providerGeneric' {
  switch (provider) {
    case 'youtube':
      return 'providerYoutube';
    case 'vimeo':
      return 'providerVimeo';
    default:
      return 'providerGeneric';
  }
}

/**
 * Human label for the detected provider. Google Slides / Power BI are brand
 * proper nouns (not translated), so they're rendered literally; the rest map
 * to the existing i18n provider keys.
 */
function providerLabel(
  provider: EmbedProvider,
  t: (key: string) => string,
): string {
  if (provider === 'gslides') return 'Google Slides (auto-advancing)';
  if (provider === 'powerbi') return 'Power BI dashboard';
  return t(providerKey(provider));
}

/** Tiny inline "detected as …" chip shown once a URL parses to an embed. */
function DetectedLabel({
  provider,
  label,
}: {
  provider: EmbedProvider;
  label: string;
}): JSX.Element {
  const Icon = provider === 'youtube' || provider === 'vimeo' ? Youtube : Globe;
  return (
    <p
      className="flex items-center gap-1.5 text-3xs text-text-secondary"
      data-testid="add-url-detected"
      data-provider={provider}
    >
      <Icon size={12} aria-hidden className="text-text-tertiary" />
      {label}
    </p>
  );
}
