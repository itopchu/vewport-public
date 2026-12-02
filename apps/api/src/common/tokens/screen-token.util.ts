import * as crypto from 'crypto';
import { BadRequestException } from '@nestjs/common';

/**
 * Screen & pairing-code crypto utilities.
 *
 * Screen token: 32 random bytes rendered as base64url (43 chars). Stored at rest
 * as SHA-256 hex in `screens.token_hash`. Mirrors Phase 1 refresh/invite/verify
 * token scheme (Decision #17 / #39 / #40) — see Decision #45.
 *
 * Pairing code: 6 chars drawn from a Crockford base32 alphabet trimmed of
 * visually-ambiguous `0 1 O I L`. The standard Crockford alphabet is 32 chars;
 * after removing those five ambiguous characters the working alphabet is 30
 * chars — we pick uniformly with `crypto.randomInt` across that range. Rendered
 * to the user as `XXX-XXX` and normalized back to a 6-char raw form before
 * hashing. Decision #43.
 */

const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const PAIRING_ALPHABET_SET = new Set(PAIRING_ALPHABET.split(''));
const PAIRING_CODE_LENGTH = 6;

export function generateScreenToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generatePairingCode(): string {
  const chars: string[] = [];
  for (let i = 0; i < PAIRING_CODE_LENGTH; i += 1) {
    const idx = crypto.randomInt(0, PAIRING_ALPHABET.length);
    chars.push(PAIRING_ALPHABET[idx] as string);
  }
  const raw = chars.join('');
  return raw.slice(0, 3) + '-' + raw.slice(3);
}

export function normalizePairingCode(input: string): string {
  if (typeof input !== 'string') {
    throw new BadRequestException('Invalid pairing code format');
  }
  const normalized = input.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (normalized.length !== PAIRING_CODE_LENGTH) {
    throw new BadRequestException('Invalid pairing code format');
  }
  for (const ch of normalized) {
    if (!PAIRING_ALPHABET_SET.has(ch)) {
      throw new BadRequestException('Invalid pairing code format');
    }
  }
  return normalized;
}

/**
 * Curated, room-glanceable wordlist for the mutual-confirmation verification
 * phrase (pairing-redesign P2.1). Chosen to be:
 *  - unambiguous when read aloud or from across a room (no homophones, no
 *    visually-confusable pairs);
 *  - inoffensive and brand-safe (colours, friendly animals, neutral nouns) — no
 *    words that could form an offensive combination;
 *  - short (≤ 7 chars) so two of them + two digits stay one glance wide on a
 *    big screen.
 * The phrase exists only to let a human confirm "the screen the operator is
 * looking at is the screen this code came from"; it is NOT a secret and never
 * grants access on its own — its presence in Redis (with a live TTL) is the
 * gate, not its value.
 */
const VERIFICATION_WORDS: readonly string[] = [
  'AMBER',
  'AZURE',
  'CORAL',
  'CRIMSON',
  'EMERALD',
  'GOLDEN',
  'INDIGO',
  'IVORY',
  'JADE',
  'OLIVE',
  'ORANGE',
  'PURPLE',
  'SCARLET',
  'SILVER',
  'TEAL',
  'VIOLET',
  'BADGER',
  'BEAVER',
  'BISON',
  'CONDOR',
  'DOLPHIN',
  'FALCON',
  'GAZELLE',
  'HERON',
  'JAGUAR',
  'LEMUR',
  'MARMOT',
  'OTTER',
  'PANDA',
  'PUFFIN',
  'TIGER',
  'WALRUS',
  'ANCHOR',
  'BEACON',
  'CANYON',
  'COMET',
  'GLACIER',
  'HARBOR',
  'LANTERN',
  'MEADOW',
  'PRAIRIE',
  'RIVER',
  'SUMMIT',
  'THUNDER',
  'VALLEY',
  'WILLOW',
];

/**
 * Generate a human verification phrase for mutual-confirmation pairing
 * (P2.1): two distinct curated words + two digits, e.g. `PURPLE-TIGER-42`.
 * Selection is crypto-random (`crypto.randomInt`); the two words are drawn
 * without replacement so a phrase never repeats a word. Glanceable across a
 * room so the operator + bystanders can confirm the on-screen phrase matches
 * the one the dashboard shows before the token is minted.
 */
export function generateVerificationPhrase(): string {
  const first = crypto.randomInt(0, VERIFICATION_WORDS.length);
  let second = crypto.randomInt(0, VERIFICATION_WORDS.length);
  // Draw the second word without replacement so the two words always differ.
  while (second === first) {
    second = crypto.randomInt(0, VERIFICATION_WORDS.length);
  }
  const digits = crypto.randomInt(10, 100); // always two digits (10–99)
  return (
    VERIFICATION_WORDS[first] +
    '-' +
    VERIFICATION_WORDS[second] +
    '-' +
    String(digits)
  );
}
