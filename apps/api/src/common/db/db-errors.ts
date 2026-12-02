import { QueryFailedError } from 'typeorm';

/**
 * Single predicate for "this error is a Postgres unique-violation on a named
 * constraint/index" (#19). Previously the (org,folder,name) / (org,parent,name) /
 * (org,checksum) matchers were each reimplemented across media.service,
 * media-folders.service, etc.; they now all delegate here so a new constraint
 * name only has to be threaded through one call site.
 *
 * Matches BOTH the structured driver error (the reliable path: pg's `23505` +
 * the offending `constraint` name) AND, as a fallback, the constraint name
 * appearing in the error message — covering drivers / test doubles that don't
 * surface a `driverError.constraint`.
 */
export function isUniqueViolation(
  error: unknown,
  constraintName: string,
): boolean {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = (
    error as QueryFailedError & {
      driverError?: { code?: string; constraint?: string };
    }
  ).driverError;
  if (
    driverError?.code === '23505' &&
    driverError.constraint === constraintName
  ) {
    return true;
  }
  return error.message.includes(constraintName);
}
