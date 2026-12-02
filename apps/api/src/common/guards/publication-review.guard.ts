import { CanActivate, ConflictException, ExecutionContext, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AGENT_OPERATION_REQUIRED, AGENT_PUBLICATION_REVIEW_REQUIRED, ScreenBulkAction } from '@vewport/shared-types';
import { PUBLICATION_REVIEW_POLICY_KEY, type PublicationReviewPolicy } from '../decorators/require-publication-review.decorator';
import '../types/tenant-request';

/** Legacy key writes cannot stand in for a target/content-specific dashboard approval. */
@Injectable()
export class PublicationReviewGuard implements CanActivate {
  private readonly logger = new Logger(PublicationReviewGuard.name);
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!request.apiKeyId) return true;
    const policy = this.reflector.getAllAndOverride<PublicationReviewPolicy | undefined>(PUBLICATION_REVIEW_POLICY_KEY,
      [context.getHandler(), context.getClass()]) ?? 'always';
    const input: unknown = request.body;
    const body = input !== null && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
    if (policy === 'screen-patch' && body) {
      // Default-deny new fields. Opaque metadata can affect legacy playback telemetry,
      // so it is not accepted as a key-only substitute for a player report.
      const permitted = new Set(['name', 'slug', 'pairingLocked', 'disconnectPin']);
      if (Object.keys(body).every(key => permitted.has(key))) return true;
    }
    if (policy === 'screen-bulk' && body && Object.prototype.hasOwnProperty.call(body, 'action') && body.action === ScreenBulkAction.FORCE_REFRESH) return true;
    this.logger.warn('Refused legacy API-key publication/configuration write');
    if (policy === 'immutable-import') throw new ConflictException({ code: AGENT_OPERATION_REQUIRED,
      message: 'API-key URL import requires a reserved immutable draft operation. The legacy import can update shared media; no import was performed. Use the dashboard while the staged import workflow is being completed.' });
    throw new ConflictException({ code: AGENT_PUBLICATION_REVIEW_REQUIRED,
      message: 'This API-key write requires a reviewed publication operation. Use the Vewport dashboard while the staged API workflow is being completed; no legacy content mutation was performed.' });
  }
}
