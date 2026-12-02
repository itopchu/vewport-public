'use client';

import { useMemo, useState } from 'react';
import { notify } from '@/lib/notify';
import { useTranslations } from 'next-intl';
import {
  isLikelyEmbedUrl,
  StreamAuthType,
  StreamProtocol,
  type MediaAsset,
} from '@vewport/shared-types';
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
import { Select } from '@/components/shared/select';
import { addStream } from '@/lib/media-api';
import { ApiError } from '@/lib/api-client';
import { useErrorMessage } from '@/hooks/useErrorMessage';
import { Radio, ShieldAlert } from 'lucide-react';

interface AddStreamDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Tags applied to the created stream (e.g. the active library filter). */
  defaultTags?: string[];
  /** Fired with the created STREAM asset (so callers can refresh / select it). */
  onAdded?: (asset: MediaAsset) => void;
}

/**
 * "Add stream" dialog — create an external video STREAM asset (played in a
 * real <video>, NOT an iframe), optionally behind an authenticated
 * connection. Mirrors the embed-URL entry's UX but adds a protocol select
 * and an auth section. The `secret` input is WRITE-ONLY (type=password) and
 * is never displayed back; on a future edit the API returns only a masked
 * hint.
 *
 * Only the browser-native protocols (HLS / progressive file) are offered;
 * the API rejects the rest with a clear message anyway. An EU
 * third-party-transfer notice (referencing docs/COMPLIANCE-EU.md) is shown
 * because an authenticated external stream sends viewer requests + headers
 * to a third-party host.
 */
export function AddStreamDialog({
  open,
  onOpenChange,
  defaultTags,
  onAdded,
}: AddStreamDialogProps): JSX.Element {
  const t = useTranslations('media.stream');
  const tc = useTranslations('compliance');
  const getErrorMessage = useErrorMessage();

  const [url, setUrl] = useState('');
  const [protocol, setProtocol] = useState<StreamProtocol>(StreamProtocol.HLS);
  const [name, setName] = useState('');
  const [authType, setAuthType] = useState<StreamAuthType>(StreamAuthType.NONE);
  const [username, setUsername] = useState('');
  const [headerName, setHeaderName] = useState('');
  const [refreshEndpoint, setRefreshEndpoint] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  /**
   * A YouTube/Vimeo link is an EMBED, not a stream — adding it here would
   * create a broken stream (the HLS/file player can't render a YouTube watch
   * page). Detect it so we can block submit + point the operator at "Add URL".
   */
  const looksLikeEmbed = useMemo(() => isLikelyEmbedUrl(url.trim()), [url]);

  const reset = (): void => {
    setUrl('');
    setProtocol(StreamProtocol.HLS);
    setName('');
    setAuthType(StreamAuthType.NONE);
    setUsername('');
    setHeaderName('');
    setRefreshEndpoint('');
    setSecret('');
    setError(null);
  };

  const handleOpenChange = (next: boolean): void => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSubmit = async (): Promise<void> => {
    setError(null);
    const trimmed = url.trim();
    if (trimmed.length === 0) {
      setError(t('urlRequired'));
      return;
    }
    if (isLikelyEmbedUrl(trimmed)) {
      setError(t('embedUrlRejected'));
      return;
    }
    setSubmitting(true);
    try {
      const result = await addStream({
        url: trimmed,
        protocol,
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(defaultTags && defaultTags.length > 0 ? { tags: defaultTags } : {}),
        authType,
        ...(authType === StreamAuthType.BASIC && username.trim()
          ? { username: username.trim() }
          : {}),
        ...(authType === StreamAuthType.HEADER && headerName.trim()
          ? { headerName: headerName.trim() }
          : {}),
        ...(authType === StreamAuthType.SIGNED_URL && refreshEndpoint.trim()
          ? { refreshEndpoint: refreshEndpoint.trim() }
          : {}),
        ...(secret.length > 0 ? { secret } : {}),
      });
      notify.success(t('added', { name: result.asset.fileName }));
      onAdded?.(result.asset);
      handleOpenChange(false);
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : getErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const needsSecret = authType !== StreamAuthType.NONE;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg" data-testid="add-stream-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Radio size={18} aria-hidden className="text-text-tertiary" />
            {t('title')}
          </DialogTitle>
          <DialogDescription>{t('description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="stream-url">{t('urlLabel')}</Label>
            <Input
              id="stream-url"
              type="url"
              inputMode="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={t('urlPlaceholder')}
              aria-invalid={error || looksLikeEmbed ? true : undefined}
              data-testid="stream-url-input"
            />
            {looksLikeEmbed && (
              <p
                className="flex items-start gap-1.5 text-xs text-status-warning"
                data-testid="stream-embed-warning"
              >
                <ShieldAlert size={14} aria-hidden className="mt-0.5 flex-shrink-0" />
                {t('embedUrlRejected')}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="stream-protocol">{t('protocolLabel')}</Label>
              <Select
                id="stream-protocol"
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as StreamProtocol)}
                data-testid="stream-protocol-select"
              >
                <option value={StreamProtocol.HLS}>{t('protocolHls')}</option>
                <option value={StreamProtocol.FILE}>{t('protocolFile')}</option>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="stream-name">{t('nameLabel')}</Label>
              <Input
                id="stream-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('namePlaceholder')}
                data-testid="stream-name-input"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="stream-auth-type">{t('authLabel')}</Label>
            <Select
              id="stream-auth-type"
              value={authType}
              onChange={(e) => setAuthType(e.target.value as StreamAuthType)}
              data-testid="stream-auth-select"
            >
              <option value={StreamAuthType.NONE}>{t('authNone')}</option>
              <option value={StreamAuthType.BASIC}>{t('authBasic')}</option>
              <option value={StreamAuthType.BEARER}>{t('authBearer')}</option>
              <option value={StreamAuthType.HEADER}>{t('authHeader')}</option>
              <option value={StreamAuthType.SIGNED_URL}>{t('authSignedUrl')}</option>
            </Select>
          </div>

          {authType === StreamAuthType.BASIC && (
            <div className="space-y-1.5">
              <Label htmlFor="stream-username">{t('usernameLabel')}</Label>
              <Input
                id="stream-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="off"
                data-testid="stream-username-input"
              />
            </div>
          )}

          {authType === StreamAuthType.HEADER && (
            <div className="space-y-1.5">
              <Label htmlFor="stream-header-name">{t('headerNameLabel')}</Label>
              <Input
                id="stream-header-name"
                value={headerName}
                onChange={(e) => setHeaderName(e.target.value)}
                placeholder="X-Stream-Key"
                autoComplete="off"
                data-testid="stream-header-name-input"
              />
            </div>
          )}

          {authType === StreamAuthType.SIGNED_URL && (
            <div className="space-y-1.5">
              <Label htmlFor="stream-refresh-endpoint">{t('refreshEndpointLabel')}</Label>
              <Input
                id="stream-refresh-endpoint"
                type="url"
                value={refreshEndpoint}
                onChange={(e) => setRefreshEndpoint(e.target.value)}
                placeholder={t('refreshEndpointPlaceholder')}
                autoComplete="off"
                data-testid="stream-refresh-endpoint-input"
              />
            </div>
          )}

          {needsSecret && (
            <div className="space-y-1.5">
              <Label htmlFor="stream-secret">{t('secretLabel')}</Label>
              <Input
                id="stream-secret"
                type="password"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
                placeholder={t('secretPlaceholder')}
                autoComplete="new-password"
                data-testid="stream-secret-input"
              />
              <p className="text-3xs text-text-tertiary">{t('secretHint')}</p>
            </div>
          )}

          {authType !== StreamAuthType.NONE && (
            <div
              className="flex items-start gap-2 rounded-md border border-border bg-bg-tertiary/40 p-3"
              data-testid="stream-eu-notice"
            >
              <ShieldAlert
                size={16}
                aria-hidden
                className="mt-0.5 flex-shrink-0 text-status-warning"
              />
              <p className="text-xs text-text-secondary">
                {tc('thirdPartyTransferNotice')}
              </p>
            </div>
          )}

          {error && (
            <p className="text-xs text-status-error" data-testid="stream-error">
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
            disabled={submitting || url.trim().length === 0 || looksLikeEmbed}
            data-testid="stream-submit"
          >
            {submitting ? t('adding') : t('addButton')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
