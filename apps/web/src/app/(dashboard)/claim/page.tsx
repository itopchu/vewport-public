'use client';

import { ClaimDevicePage } from '@/components/screens/ClaimDevicePage';

/**
 * `/claim?code=XXXXXX` — the landing page for the QR a waiting display shows.
 * Scanning it with a phone's native camera opens this page (through login if
 * needed — AuthGate preserves the query); the operator picks which screen the
 * display becomes. Lives inside the dashboard shell so the operator keeps the
 * normal navigation once the screen is live.
 */
export default function ClaimPage(): JSX.Element {
  return <ClaimDevicePage />;
}
