'use client';

import { ScreenSlugSettingsCard } from '@/components/screens/ScreenSlugSettingsCard';
import { ScreenPairingSecurityCard } from '@/components/screens/ScreenPairingSecurityCard';
import { EmergencyOverrideSection } from '@/components/screens/EmergencyOverrideSection';
import { KioskSection } from '@/components/screens/KioskSection';
import { ScreenDangerZoneSection } from '@/components/screens/ScreenDangerZoneSection';
import { useScreenDetail } from '@/components/screens/ScreenDetailProvider';
import { env } from '@/lib/env';

/**
 * Settings → Advanced. Everything an operator should have to go looking for:
 * the URL slug (renaming it rewrites the address bar), pairing security (the
 * per-screen override of the workspace default), the emergency takeover,
 * kiosk mode, and the delete affordance.
 *
 * Order is deliberate — routine-but-consequential first, destructive last, so
 * the danger zone never sits above something an operator came here to change.
 * `ScreenDangerZoneSection` takes no props: its arm-then-confirm state is owned
 * by `[id]/layout.tsx` and shared with the topbar delete button.
 */
export default function ScreenAdvancedSettingsPage(): JSX.Element {
  const { screen } = useScreenDetail();

  return (
    <div className="space-y-4">
      <ScreenSlugSettingsCard />
      <ScreenPairingSecurityCard />
      <EmergencyOverrideSection screen={screen} />
      {/* Kiosk mode controls — dark while the kiosk system is parked
          (signage-first launch, see env.kioskEnabled). */}
      {env.kioskEnabled && <KioskSection screen={screen} />}
      <ScreenDangerZoneSection />
    </div>
  );
}
