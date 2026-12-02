import {
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ScreenDiagnostic } from './entities/screen-diagnostic.entity';
import { CreateScreenDiagnosticDto } from './dto/create-screen-diagnostic.dto';

/**
 * Newest-N diagnostics rows retained per screen. Every insert prunes the
 * trail back to this many rows for the affected screen, so the table stays
 * bounded without a background worker (sketch: "store the last 50").
 */
const MAX_ROWS_PER_SCREEN = 50;

/**
 * Default page size for the dashboard read. The "Recent issues" panel
 * surfaces a short list — ~20 rows is plenty for an operator triaging a
 * screen that just went ERROR.
 */
const DEFAULT_LIST_LIMIT = 20;

/**
 * Owns the `screen_diagnostics` table: the player-driven write path and the
 * dashboard read path. Tenant isolation is enforced on every query — the
 * write path stamps `organizationId` from the token-bound screen, the read
 * path filters by it.
 */
@Injectable()
export class ScreenDiagnosticsService {
  private readonly logger = new Logger(ScreenDiagnosticsService.name);

  constructor(
    @InjectRepository(ScreenDiagnostic)
    private readonly diagnosticRepo: Repository<ScreenDiagnostic>,
  ) {}

  /**
   * Persist one diagnostics report for a screen, then prune the screen's
   * trail back to the newest {@link MAX_ROWS_PER_SCREEN} rows.
   *
   * `orgId` and `screenId` come from the authenticated screen token — never
   * from the request body — so a compromised player cannot write rows for a
   * screen it does not own.
   */
  async record(
    orgId: string,
    screenId: string,
    dto: CreateScreenDiagnosticDto,
  ): Promise<ScreenDiagnostic> {
    const recovered = dto.recovered ?? false;
    this.logger.log(
      'Recording ' +
        (recovered ? 'recovery' : 'error') +
        ' diagnostic kind=' +
        dto.kind +
        ' for screen ' +
        screenId +
        ' in org ' +
        orgId,
    );

    let saved: ScreenDiagnostic;
    try {
      const row = this.diagnosticRepo.create({
        organizationId: orgId,
        screenId,
        kind: dto.kind,
        message: dto.message,
        stack: dto.stack ?? null,
        payloadHash: dto.payloadHash ?? null,
        userAgent: dto.userAgent ?? null,
        recovered,
      });
      saved = await this.diagnosticRepo.save(row);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to persist diagnostic for screen ' +
          screenId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to record diagnostic');
    }

    await this.pruneScreen(screenId);
    return saved;
  }

  /**
   * Return the most recent diagnostics for a screen, newest first, scoped
   * to the owning organization. The controller has already verified the
   * screen exists in `orgId`; the `organizationId` filter here is a
   * defence-in-depth tenant guard on the diagnostics table itself.
   */
  async listForScreen(
    orgId: string,
    screenId: string,
    limit: number = DEFAULT_LIST_LIMIT,
  ): Promise<ScreenDiagnostic[]> {
    try {
      return await this.diagnosticRepo.find({
        where: { organizationId: orgId, screenId },
        order: { createdAt: 'DESC' },
        take: limit,
      });
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to list diagnostics for screen ' +
          screenId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to load diagnostics');
    }
  }

  /**
   * Delete every diagnostic for a screen beyond the newest
   * {@link MAX_ROWS_PER_SCREEN}. Idempotent and best-effort: a prune
   * failure must not fail the insert that triggered it (the row is already
   * committed and the table will be re-pruned on the next report), so the
   * error is logged and swallowed.
   */
  private async pruneScreen(screenId: string): Promise<void> {
    try {
      // Find the created_at of the newest row that should be KEPT. Anything
      // strictly older than that boundary is surplus. The composite index
      // (screen_id, created_at DESC) makes this OFFSET scan cheap.
      const boundary = await this.diagnosticRepo.find({
        where: { screenId },
        order: { createdAt: 'DESC' },
        skip: MAX_ROWS_PER_SCREEN - 1,
        take: 1,
        select: { createdAt: true },
      });
      const cutoffRow = boundary[0];
      if (!cutoffRow) {
        // Fewer than MAX_ROWS_PER_SCREEN rows — nothing to prune.
        return;
      }

      const result = await this.diagnosticRepo
        .createQueryBuilder()
        .delete()
        .from(ScreenDiagnostic)
        .where('screen_id = :screenId', { screenId })
        .andWhere('created_at < :cutoff', { cutoff: cutoffRow.createdAt })
        .execute();

      const affected = result.affected ?? 0;
      if (affected > 0) {
        this.logger.log(
          'Pruned ' +
            String(affected) +
            ' surplus diagnostics for screen ' +
            screenId,
        );
      }
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // Best-effort: the insert already succeeded. Log and move on.
      this.logger.warn(
        'Diagnostics prune failed for screen ' +
          screenId +
          ' (non-fatal): ' +
          err.message,
      );
    }
  }
}
