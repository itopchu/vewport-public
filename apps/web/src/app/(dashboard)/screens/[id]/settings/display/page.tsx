'use client';

import { ScreenDisplaySettingsCard } from '@/components/screens/ScreenDisplaySettingsCard';

/**
 * Settings → Display. Aspect-ratio preset, orientation, resolution and the
 * per-screen force-fullscreen behavior.
 */
export default function ScreenDisplaySettingsPage(): JSX.Element {
  return (
    <div className="space-y-4">
      <ScreenDisplaySettingsCard />
    </div>
  );
}
