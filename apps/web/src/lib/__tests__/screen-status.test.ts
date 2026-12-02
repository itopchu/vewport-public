import { describe, expect, it } from 'vitest';
import { ScreenStatus } from '@vewport/shared-types';
import type { Screen } from '@vewport/shared-types';
import { isScreenPaired } from '../screen-status';

type ScreenBindState = Pick<Screen, 'locked' | 'status'>;

const make = (state: ScreenBindState): ScreenBindState => state;

describe('isScreenPaired', () => {
  it('trusts the authoritative `locked` flag when present', () => {
    expect(isScreenPaired(make({ locked: true, status: ScreenStatus.PAIRING }))).toBe(true);
    expect(isScreenPaired(make({ locked: false, status: ScreenStatus.ONLINE }))).toBe(false);
  });

  it('falls back to status when `locked` is absent (legacy payloads)', () => {
    expect(isScreenPaired(make({ status: ScreenStatus.PAIRING }))).toBe(false);
    expect(isScreenPaired(make({ status: ScreenStatus.ONLINE }))).toBe(true);
  });

  it('treats an offline-but-paired screen as paired in the fallback (not "online"-keyed)', () => {
    // A paired screen can drop offline; the fallback must NOT report it unpaired.
    expect(isScreenPaired(make({ status: ScreenStatus.OFFLINE }))).toBe(true);
  });
});
