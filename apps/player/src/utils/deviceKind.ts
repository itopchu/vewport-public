import type { PlayerConfig, Screen } from '@vewport/shared-types';

/**
 * Video-wall full fork Phase 4 — the client-side tile discriminant.
 *
 * A device that paired as a wall TILE (via a `kind:'tile'` pairing code) is
 * handed the SAME `{ screen, token, config }` bundle as a normal screen, with
 * ONE difference: `config.screen.deviceKind === 'tile'`. A normal signage
 * screen OMITS `deviceKind` (undefined ⇒ reads as `display`), and an
 * interactive station carries `deviceKind === 'kiosk'`.
 *
 * NOTE ON TYPES: the wire value `'tile'` is deliberately NOT a member of the
 * `ScreenDeviceKind` enum (which is `display` | `kiosk` only) — the tile fork
 * is a separate entity the DTO stamps with the raw string literal. So the
 * player CANNOT compare against an enum member; it compares the field against
 * the string byte-for-byte. `deviceKind` is typed `ScreenDeviceKind | undefined`
 * upstream, so we widen through `string` to make the `'tile'` comparison
 * type-safe without an `any`.
 *
 * The discriminant is intentionally robust: anything that is not exactly the
 * string `'tile'` (absent, `'display'`, `'kiosk'`, an unknown future value)
 * reads as a screen — a tile must never be inferred by omission.
 */
export const TILE_DEVICE_KIND = 'tile' as const;

/** True when this screen summary describes a wall tile (`deviceKind === 'tile'`). */
export function isTileScreen(screen: Screen): boolean {
  // `deviceKind` is `ScreenDeviceKind | undefined`; widen to `string` so the
  // literal `'tile'` (outside the enum) compares without an `any`.
  const kind: string | undefined = screen.deviceKind;
  return kind === TILE_DEVICE_KIND;
}

/** True when this player config belongs to a wall tile. */
export function isTileConfig(config: PlayerConfig): boolean {
  return isTileScreen(config.screen);
}
