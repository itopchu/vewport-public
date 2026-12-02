'use client';

import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

interface ThumbnailProps {
  src: string | null | undefined;
  alt: string;
  fallbackIcon?: LucideIcon;
  fallbackIconSize?: number;
  /** Class on the outer container (sets aspect ratio, size, etc.). */
  className?: string;
  /** Class on the <img> itself when shown. */
  imgClassName?: string;
  /** Optional data-testid forwarded to the <img> so Playwright can target it. */
  imgTestId?: string;
  /** Forwarded to the <img loading> attribute. Defaults to undefined. */
  loading?: 'lazy' | 'eager';
  /**
   * Called when the <img> fires `onError` (the fallback icon still
   * renders). Lets hosts with a lower-tier preview source (e.g.
   * TemplateCard's client canvas render) react to a 404'd server
   * thumbnail instead of stopping at the icon.
   */
  onError?: () => void;
  /**
   * When true, render a checkerboard pattern behind the image so users
   * can see the real alpha channel instead of mistaking the
   * surrounding container colour for the image background. Pass `true`
   * for PNG / WebP / SVG / GIF tiles where transparency is meaningful.
   */
  alphaAware?: boolean;
}

/**
 * Reusable image thumbnail with a Lucide-icon fallback. Renders the
 * fallback when `src` is null/undefined/empty OR when the browser fires
 * `onError` (deleted file, expired share URL, seed placeholder, network
 * blip). Centralizes the broken-image guard pattern first introduced
 * on DesignCard so every gallery surface degrades the same way.
 */
export function Thumbnail({
  src,
  alt,
  fallbackIcon: Fallback = ImageIcon,
  fallbackIconSize = 32,
  className,
  imgClassName,
  imgTestId,
  loading,
  onError,
  alphaAware = false,
}: ThumbnailProps): JSX.Element {
  // Track WHICH src failed (not just a boolean) so a host that swaps in a
  // replacement source after an error (e.g. TemplateCard falling back to
  // its client canvas render) gets a fresh attempt instead of being
  // latched onto the fallback icon forever.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImg = Boolean(src) && failedSrc !== src;
  return (
    <div
      className={cn(
        'flex items-center justify-center overflow-hidden',
        // When the image may carry transparency, swap the flat
        // surface for the checkerboard pattern so alpha is visible.
        showImg && alphaAware ? 'bg-checker' : 'bg-bg-tertiary',
        className,
      )}
    >
      {showImg ? (
        // eslint-disable-next-line @next/next/no-img-element -- next/image needs remote-loader config we do not have for user-uploaded media; the broken-image guard above is sufficient.
        <img
          src={src ?? ''}
          alt={alt}
          className={cn('h-full w-full object-cover', imgClassName)}
          onError={() => {
            setFailedSrc(src ?? '');
            onError?.();
          }}
          loading={loading}
          data-testid={imgTestId}
        />
      ) : (
        <Fallback size={fallbackIconSize} className="text-text-tertiary" aria-hidden />
      )}
    </div>
  );
}
