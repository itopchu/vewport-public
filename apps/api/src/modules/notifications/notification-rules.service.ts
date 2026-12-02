import {
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  NotificationChannel,
  NotificationRuleConditions,
  NotificationRuleKind,
} from '@vewport/shared-types';
import type { CreateNotificationRuleDto } from './dto/create-notification-rule.dto';
import type { UpdateNotificationRuleDto } from './dto/update-notification-rule.dto';
import { NotificationRule } from './entities/notification-rule.entity';
import {
  normalizeConditionsForKind,
  type RawConditionsInput,
} from './notification-conditions.util';

/**
 * CRUD for per-organization notification rules.
 *
 * Strictly tenant-isolated: every query is filtered by `organizationId`
 * so an org can never read, mutate, or delete another org's rules. On
 * create/update the `conditions` payload is normalised against the
 * rule's `kind` via {@link normalizeConditionsForKind} so a stored rule
 * is always coherent.
 */
@Injectable()
export class NotificationRulesService {
  private readonly logger = new Logger(NotificationRulesService.name);

  constructor(
    @InjectRepository(NotificationRule)
    private readonly ruleRepo: Repository<NotificationRule>,
  ) {}

  /** Lists every rule for an organization, newest-first. */
  async findAll(orgId: string): Promise<NotificationRule[]> {
    return this.ruleRepo.find({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
    });
  }

  /** Loads a single rule, scoped to the organization. */
  async findOne(orgId: string, id: string): Promise<NotificationRule> {
    const rule = await this.ruleRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!rule) {
      this.logger.warn(
        'Notification rule ' + id + ' not found in org ' + orgId,
      );
      throw new NotFoundException('Notification rule ' + id + ' not found');
    }
    return rule;
  }

  /** Creates a new rule for the organization. */
  async create(
    orgId: string,
    dto: CreateNotificationRuleDto,
  ): Promise<NotificationRule> {
    const conditions: NotificationRuleConditions = normalizeConditionsForKind(
      dto.kind,
      dto.conditions,
    );
    const channels: NotificationChannel[] = dto.channels.map((c) => ({
      type: 'email',
      address: c.address,
    }));

    this.logger.log(
      'Creating notification rule (kind=' +
        dto.kind +
        ', channels=' +
        String(channels.length) +
        ') for org ' +
        orgId,
    );
    try {
      const entity = this.ruleRepo.create({
        organizationId: orgId,
        kind: dto.kind,
        enabled: dto.enabled ?? true,
        conditions,
        channels,
        // Normalise '' (a blank textarea) and whitespace-only input
        // to null so the column reads "no description" rather than
        // "intentionally empty string".
        description: normaliseDescription(dto.description),
      });
      const saved = await this.ruleRepo.save(entity);
      this.logger.log(
        'Notification rule ' + saved.id + ' created in org ' + orgId,
      );
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to create notification rule for org ' +
          orgId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to create notification rule',
      );
    }
  }

  /**
   * Updates a rule. Omitted fields are left unchanged. The resulting
   * `kind` + `conditions` are always re-validated together, so a
   * partial update can never leave a rule incoherent.
   */
  async update(
    orgId: string,
    id: string,
    dto: UpdateNotificationRuleDto,
  ): Promise<NotificationRule> {
    const existing = await this.findOne(orgId, id);

    const nextKind: NotificationRuleKind = dto.kind ?? existing.kind;

    // Re-normalise conditions whenever either side changes. When only
    // `kind` changes we re-check the existing conditions against the
    // new kind; when only `conditions` changes we check it against the
    // current kind.
    if (dto.kind !== undefined || dto.conditions !== undefined) {
      const rawConditions: RawConditionsInput =
        dto.conditions ?? existing.conditions;
      existing.conditions = normalizeConditionsForKind(nextKind, rawConditions);
      existing.kind = nextKind;
    }

    if (dto.enabled !== undefined) {
      existing.enabled = dto.enabled;
    }

    if (dto.channels !== undefined) {
      existing.channels = dto.channels.map((c) => ({
        type: 'email',
        address: c.address,
      }));
    }

    // `undefined` on the wire means "leave the existing description
    // unchanged"; an explicit '' / whitespace string clears it back to
    // null (so the user can delete the note via the editor).
    if (dto.description !== undefined) {
      existing.description = normaliseDescription(dto.description);
    }

    this.logger.log(
      'Updating notification rule ' + id + ' in org ' + orgId,
    );
    try {
      const saved = await this.ruleRepo.save(existing);
      this.logger.log('Notification rule ' + saved.id + ' updated');
      return saved;
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to update notification rule ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to update notification rule',
      );
    }
  }

  /**
   * Deletes a rule. Its `notification_events` rows cascade away via the
   * FK `ON DELETE CASCADE`.
   */
  async remove(orgId: string, id: string): Promise<void> {
    const existing = await this.findOne(orgId, id);
    this.logger.log(
      'Deleting notification rule ' + id + ' in org ' + orgId,
    );
    try {
      await this.ruleRepo.remove(existing);
      this.logger.log('Notification rule ' + id + ' deleted');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to delete notification rule ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to delete notification rule',
      );
    }
  }
}

/**
 * Trims a user-supplied description and collapses blanks to `null`.
 *
 * The DTO accepts `undefined` (omit on update = keep existing) and
 * an optional string. A textarea that the operator emptied arrives as
 * `''`; a whitespace-only entry is functionally blank too. Both
 * collapse to `null` so the persisted state is "no description"
 * rather than a string the UI has to special-case.
 */
function normaliseDescription(input: string | undefined): string | null {
  if (input === undefined) return null;
  const trimmed = input.trim();
  return trimmed.length === 0 ? null : trimmed;
}
