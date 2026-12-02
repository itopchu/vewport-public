'use client';

import { ActivateDevicePage } from '@/components/screens/ActivateDevicePage';

/**
 * `/activate?code=XXXXXX` — approve the device-auth sign-in code a TV shows
 * (through login if needed; AuthGate preserves the query). After approval the
 * operator picks the screen ON the TV — this page's only job is the approve.
 */
export default function ActivatePage(): JSX.Element {
  return <ActivateDevicePage />;
}
