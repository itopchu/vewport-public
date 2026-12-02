import { HttpException } from '@nestjs/common';
import type { BulkResult } from '@vewport/shared-types';

/**
 * Runs a single-item async operation across a list of ids and collects a
 * per-id {@link BulkResult}.
 *
 * Contract:
 * - Each id is processed independently inside its own try/catch — a
 *   failure on one id NEVER aborts the rest and NEVER rolls back the ids
 *   that already succeeded.
 * - The operation is expected to be an existing, tested single-item
 *   service method (e.g. `screensService.assignPlaylist`). It already
 *   enforces tenant isolation; this runner adds no new business logic.
 * - Failures are reduced to a stable, client-safe message: NestJS
 *   `HttpException`s contribute their HTTP message; anything else falls
 *   back to `Error.message` / `String(value)`.
 *
 * Ids are processed sequentially. Bulk batches are capped (see
 * `BULK_ACTION_MAX_IDS`), and sequential execution keeps fan-out load
 * predictable (notably for `force-refresh`, which dispatches a player
 * command per id) at the cost of a little latency.
 */
export async function runBulk(
  ids: readonly string[],
  operation: (id: string) => Promise<unknown>,
): Promise<BulkResult> {
  const result: BulkResult = { succeeded: [], failed: [] };

  for (const id of ids) {
    try {
      await operation(id);
      result.succeeded.push(id);
    } catch (error: unknown) {
      result.failed.push({ id, error: describeBulkError(error) });
    }
  }

  return result;
}

/**
 * Reduces an arbitrary thrown value to a single human-readable string
 * for the `failed[].error` field of a {@link BulkResult}.
 *
 * Exported so other per-item batch endpoints that need a different result
 * SHAPE (e.g. the screens batch-confirm endpoint, which reports `bound` per
 * item rather than a succeeded/failed partition) can reuse the exact same
 * client-safe error-message reduction without re-implementing it.
 */
export function describeBulkError(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (typeof response === 'string') {
      return response;
    }
    if (
      response !== null &&
      typeof response === 'object' &&
      'message' in response
    ) {
      const { message } = response as { message: unknown };
      if (typeof message === 'string') {
        return message;
      }
      if (Array.isArray(message)) {
        return message.map((m) => String(m)).join('; ');
      }
    }
    return error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
