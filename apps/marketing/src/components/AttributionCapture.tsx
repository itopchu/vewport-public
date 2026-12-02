'use client';

import { useEffect } from 'react';
import { captureFirstTouch } from '@/lib/attribution';

/**
 * Invisible first-touch attribution recorder. Mounted once per locale page via
 * the shared locale layout; on first load it stamps the `vewport.attribution`
 * cookie (first-touch wins, no-op thereafter). Renders nothing.
 *
 * First-party + functional, so it runs regardless of analytics consent.
 */
export function AttributionCapture(): null {
  useEffect(() => {
    captureFirstTouch();
  }, []);
  return null;
}
