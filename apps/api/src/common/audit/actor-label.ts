/**
 * Shared helper for building the denormalised `actorLabel` snapshot
 * written onto audit-log rows.
 *
 * The label is captured at write time and stored verbatim on the row,
 * so the audit entry still reads correctly after the actor's user
 * account is deleted. It prefers the actor's full name and falls back
 * to their email when no name is set.
 */

export interface ActorIdentity {
  firstName?: string | null;
  lastName?: string | null;
  email: string;
}

/**
 * Returns a human-readable label for an audit actor: the trimmed
 * "First Last" name when available, otherwise the email address.
 */
export function resolveActorLabel(identity: ActorIdentity): string {
  const first = (identity.firstName ?? '').trim();
  const last = (identity.lastName ?? '').trim();
  const name = (first + ' ' + last).trim();
  return name.length > 0 ? name : identity.email;
}
