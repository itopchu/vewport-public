import type { ScreenMetadata } from '@vewport/shared-types';
import { env } from './env';

export function collectDeviceInfo(): ScreenMetadata {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';
  const platform =
    typeof navigator !== 'undefined' && 'platform' in navigator ? navigator.platform : 'unknown';
  return {
    appVersion: env.appVersion,
    osVersion: platform,
    deviceModel: ua,
  };
}
