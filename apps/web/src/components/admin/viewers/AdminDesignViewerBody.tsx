'use client';

import { useEffect, useState } from 'react';
import { Palette } from 'lucide-react';
import type { DesignData } from '@vewport/shared-types';
import { renderDesignDataToBlob } from '@/lib/design-preview';

interface AdminDesignViewerBodyProps {
  /** The full Fabric canvas document, or null if the design was never saved. */
  canvasData: DesignData | null;
  width: number;
  height: number;
}

/**
 * Read-only design render for the admin viewer. Renders `canvasData` off-screen
 * via {@link renderDesignDataToBlob} — the one true "render exactly the canvas"
 * path the dashboard's on-save thumbnail + list previews both use — so the
 * platform console paints the full artboard at native geometry without a Fabric
 * editor or the tenant api. Falls back to a dimensions glyph when there is no
 * canvas data (never-saved design) or the render fails.
 */
export function AdminDesignViewerBody({
  canvasData,
  width,
  height,
}: AdminDesignViewerBodyProps): JSX.Element {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (canvasData === null) {
      setFailed(true);
      return undefined;
    }
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    setUrl(null);
    renderDesignDataToBlob(canvasData)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return (): void => {
      active = false;
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // best-effort revoke
        }
      }
    };
  }, [canvasData]);

  if (failed) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-text-tertiary">
        <Palette className="h-6 w-6" aria-hidden />
        <span className="font-mono text-2xs">
          {width}×{height}
        </span>
      </div>
    );
  }
  if (!url) {
    return <div className="absolute inset-0 animate-pulse bg-bg-tertiary" />;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url}
      alt=""
      className="absolute inset-0 h-full w-full object-contain"
    />
  );
}
