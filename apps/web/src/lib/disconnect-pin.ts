/**
 * Disconnect-PIN input helpers, shared by the workspace-default editor
 * (`PairingSettingsCard`) and the per-screen override editor
 * (`ScreenPairingSecurityCard`). Both PATCH the same wire shape — a 4..8
 * digit string sets the PIN, `null` clears it — so the client-side
 * validation must stay identical too.
 */

/** A disconnect PIN is 4..8 digits — mirrors the server's `@Matches(/^[0-9]{4,8}$/)`. */
export const PIN_PATTERN = /^[0-9]{4,8}$/;

/** Strip everything but digits and cap at the 8-digit maximum (mirrors the server bound). */
export function sanitizePin(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 8);
}
