/**
 * Escape SQL `LIKE` wildcards (`%`, `_`) and the escape character itself
 * (`\`) so a user-supplied substring is matched literally rather than being
 * interpreted as a wildcard pattern. A search for `50%` must match the
 * literal text `50%`, not "anything starting with 50".
 *
 * MUST be paired with an explicit `ESCAPE '\'` clause on the `LIKE`
 * predicate (Postgres defaults the escape char to `\`, but stating it is
 * explicit and portable). The conventional usage is:
 *
 *   qb.andWhere("LOWER(x.name) LIKE :q ESCAPE '\\'", {
 *     q: '%' + escapeLikeTerm(term.toLowerCase()) + '%',
 *   });
 *
 * Note the doubled backslash in the TypeScript string literal: the SQL the
 * driver receives is a single `ESCAPE '\'`.
 */
export function escapeLikeTerm(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => '\\' + ch);
}

/**
 * Build the `%…%` contains-pattern for a `LIKE` predicate, lowercasing and
 * escaping wildcards in one step. Convenience wrapper over
 * {@link escapeLikeTerm} for the ubiquitous case-insensitive substring
 * search used across the org-scoped list endpoints.
 */
export function likeContains(term: string): string {
  return '%' + escapeLikeTerm(term.toLowerCase()) + '%';
}
