'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Monitor } from 'lucide-react';

/**
 * Below this viewport width the canvas editors are hidden behind a
 * guidance screen — they are dense, pointer-driven surfaces (and the
 * designer additionally pulls in Fabric + GSAP + transpiled workspace
 * packages) that stall or are unusable on mobile / tablet-portrait.
 * Matches Tailwind's `lg` breakpoint, per docs/MOBILE.md's editor-gating
 * rule. Mobile-friendly editing is a future workstream.
 */
export const EDITOR_MIN_WIDTH_PX = 1024;

interface EditorDeviceGateProps {
  /** Minimum viewport width (CSS px) required to mount the editor. */
  minWidth?: number;
  /** The editor — only mounted once the viewport is wide enough. */
  children: ReactNode;
  testId?: string;
}

/**
 * EditorDeviceGate — shared "this editor needs a desktop" gate
 * (extracted from DesignerShell, now also guarding the composition and
 * video-wall editors). SSR-safe: it renders the gate by default and
 * lets a client `matchMedia` effect promote to the real editor once the
 * viewport is known, so a heavy editor never mounts on a narrow client
 * even for a single frame.
 */
export function EditorDeviceGate({
  minWidth = EDITOR_MIN_WIDTH_PX,
  children,
  testId = 'editor-device-gate',
}: EditorDeviceGateProps): JSX.Element {
  const t = useTranslations('editor.deviceGate');
  const [isWideEnough, setIsWideEnough] = useState<boolean>(false);

  useEffect(() => {
    const query = window.matchMedia(`(min-width: ${minWidth}px)`);
    const apply = (): void => setIsWideEnough(query.matches);
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [minWidth]);

  if (!isWideEnough) {
    return (
      <div
        data-testid={testId}
        className="flex h-full min-h-[24rem] w-full flex-1 flex-col items-center justify-center bg-bg-primary p-6 text-center"
      >
        <Monitor className="h-10 w-10 text-text-tertiary" aria-hidden />
        <p className="mt-4 font-display text-lg font-semibold text-text-primary">
          {t('title')}
        </p>
        <p className="mt-1 max-w-sm text-sm text-text-secondary">
          {t('body', { minWidth })}
        </p>
      </div>
    );
  }

  return <>{children}</>;
}
