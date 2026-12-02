import { SetMetadata } from '@nestjs/common';

/** Route-metadata key marking a ScreenTokenGuard handler as recorder-reachable. */
export const ALLOW_RECORDER_GRANT = 'allowRecorderGrant';

/**
 * Opt a `ScreenTokenGuard`-protected handler into acceptance of the headless
 * recorder's read-only `recv1.` grant.
 *
 * Deny-by-default: `ScreenTokenGuard` rejects a recorder grant on every route
 * it protects UNLESS the handler carries this marker, so a read-only recorder
 * token can never reach a write route (heartbeat, snapshot, analytics,
 * diagnostics, disconnect-PIN). Annotate ONLY the read route the recorder
 * worker actually needs (`GET /player/config`).
 */
export const AllowRecorderGrant = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_RECORDER_GRANT, true);
