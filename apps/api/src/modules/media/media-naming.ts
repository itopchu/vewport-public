/**
 * Shared media file-naming helpers (#14). The auto-suffix disambiguator and its
 * attempt bound were duplicated byte-for-byte in `media.service.ts` and
 * `media-folders.service.ts` (and `MAX_SUFFIX_ATTEMPTS` re-declared four times);
 * they now live here so the upload path, the move path, and the folder-delete
 * orphan path can never drift. Kept colocated in the media module (its only
 * consumers) per the REUSABILITY promotion ladder.
 */

/**
 * The longest auto-suffix run before we surface a conflict instead of looping
 * forever — i.e. the bound for "this many same-named entries in one folder".
 * 50 is far beyond any realistic collision while still being a hard stop.
 */
export const MAX_SUFFIX_ATTEMPTS = 50;

/**
 * Insert a ` (n)` disambiguator into a file name on a `(folder, name)`
 * collision — `logo.png` → `logo (2).png`, `logo (3).png`, …; a name with no
 * extension just gets the suffix appended. `n` is the 1-based ordinal of the
 * attempt (so the FIRST suffixed variant is `(2)`, matching real filesystems).
 * Bounded to the 512-char `file_name` column by trimming the BASE, never the
 * suffix, so the disambiguator is always intact.
 */
export function suffixFileName(name: string, n: number): string {
  const suffix = ' (' + String(n) + ')';
  const dot = name.lastIndexOf('.');
  const hasExt = dot > 0 && dot < name.length - 1;
  const base = hasExt ? name.slice(0, dot) : name;
  const ext = hasExt ? name.slice(dot) : '';
  const room = 512 - suffix.length - ext.length;
  const trimmedBase = room > 0 ? base.slice(0, room) : base.slice(0, 1);
  return trimmedBase + suffix + ext;
}

/**
 * The minimal repository surface the shared suffix-retry loop needs — just
 * `save`. Both the real TypeORM `Repository` and a transaction-bound repo
 * satisfy it, so the helper works inside or outside a transaction.
 */
export interface SaveableRepo<T> {
  save(entity: T): Promise<T>;
}

/**
 * Deterministic save-with-auto-suffix loop (#14/#20): persist a row, and on a
 * `(org, folder, fileName)` UNIQUE violation bump the suffix (`name.ext` →
 * `name (2).ext` → …) and retry, up to {@link MAX_SUFFIX_ATTEMPTS}. The single
 * implementation behind `createEntryForBlob` / `saveEntryWithFileNameSuffix`
 * (media.service) AND the folder-delete orphan path (media-folders.service), so
 * the collision behaviour can never drift between them.
 *
 * `setFileName(entity, name)` writes the candidate name onto the entity (the
 * caller owns the entity shape). `isCollision(error)` decides whether an error
 * is the retryable name-uniqueness violation (true → bump + retry) vs. a hard
 * error (false → rethrow via `onHardError`). The initial `desiredFileName` is
 * the entity's current name; attempt 0 tries it verbatim.
 *
 * Returns the saved row. Throws (via `onHardError`) when the suffix budget is
 * exhausted, carrying the last collision error for context.
 */
export async function saveWithFileNameSuffix<T>(params: {
  repo: SaveableRepo<T>;
  entity: T;
  desiredFileName: string;
  setFileName: (entity: T, fileName: string) => void;
  isCollision: (error: unknown) => boolean;
  onHardError: (error: unknown) => Error;
}): Promise<T> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < MAX_SUFFIX_ATTEMPTS; attempt++) {
    const candidate =
      attempt === 0
        ? params.desiredFileName
        : suffixFileName(params.desiredFileName, attempt + 1);
    params.setFileName(params.entity, candidate);
    try {
      return await params.repo.save(params.entity);
    } catch (error: unknown) {
      if (params.isCollision(error)) {
        lastError = error;
        continue;
      }
      throw params.onHardError(error);
    }
  }
  throw params.onHardError(lastError);
}
