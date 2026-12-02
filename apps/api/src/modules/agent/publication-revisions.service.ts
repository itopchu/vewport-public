import { BadRequestException, ConflictException, HttpException, Injectable, InternalServerErrorException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import { In, type EntityManager, type Repository } from 'typeorm';
import { isPublicationRevision, PUBLICATION_RESOURCE_KINDS } from '@vewport/shared-types';
import type { PublicationResourceKind, PublicationResourceRef, PublicationRevisionRef } from '@vewport/shared-types';
import type { EnvConfig } from '../../config/app.config';
import { PublicationResourceRevision } from './entities/publication-resource-revision.entity';

/** Authorization and resource existence remain the caller's responsibility. */
@Injectable()
export class PublicationRevisionsService {
  private readonly logger = new Logger(PublicationRevisionsService.name);

  constructor(
    @InjectRepository(PublicationResourceRevision)
    private readonly revisionRepo: Repository<PublicationResourceRevision>,
    private readonly config: ConfigService<EnvConfig, true>,
  ) {}

  /** Capture alongside resource data in one consistent snapshot, or validate the data again. */
  async readMany(orgId: string, references: readonly PublicationResourceRef[], manager?: EntityManager): Promise<PublicationRevisionRef[]> {
    try {
      const normalized = this.normalize(orgId, references);
      const groups = new Map<PublicationResourceKind, string[]>();
      for (const reference of normalized) {
        const ids = groups.get(reference.kind) ?? [];
        ids.push(reference.resourceId); groups.set(reference.kind, ids);
      }
      const rows = await this.repository(manager).find({
        where: [...groups].map(([resourceKind, ids]) => ({ organizationId: orgId.toLowerCase(), resourceKind, resourceId: In(ids) })),
        select: { organizationId: true, resourceKind: true, resourceId: true, revision: true, incarnationId: true },
      });
      const found = new Map<string, Pick<PublicationRevisionRef, 'revision' | 'incarnationId'>>();
      const allowed = new Set(normalized.map(reference => this.key(reference)));
      for (const row of rows) {
        const key = this.key({ kind: row.resourceKind, resourceId: row.resourceId });
        if (row.organizationId !== orgId.toLowerCase() || !allowed.has(key) || !isPublicationRevision(row.revision)
          || typeof row.incarnationId !== 'string' || !isUUID(row.incarnationId)) {
          throw new InternalServerErrorException('Publication revision accounting is unavailable');
        }
        found.set(key, { revision: row.revision, incarnationId: row.incarnationId });
      }
      return normalized.map(reference => {
        const revision = found.get(this.key(reference));
        if (!revision) throw new NotFoundException('Publication resource is unavailable');
        return { ...reference, ...revision };
      });
    } catch (error: unknown) {
      throw this.wrapError(error, 'read');
    }
  }

  /**
   * Take these locks LAST, after all contended business-row locks/data checks.
   * Acquire no additional contended business locks afterward. Trigger writers use
   * the same kind/id order. Hold through the final binding/receipt commit; do not
   * use this as a substitute for authorization, existence or dependency-set checks.
   */
  async lockExpected(orgId: string, references: readonly PublicationRevisionRef[], manager: EntityManager): Promise<void> {
    try {
      const normalized = this.normalize(orgId, references);
      const expected = new Map<string, Pick<PublicationRevisionRef, 'revision' | 'incarnationId'>>();
      for (const reference of references) {
        if (!isPublicationRevision(reference.revision) || typeof reference.incarnationId !== 'string' || !isUUID(reference.incarnationId)) {
          throw new BadRequestException('Invalid publication revision');
        }
        expected.set(this.key(reference), { revision: reference.revision, incarnationId: reference.incarnationId.toLowerCase() });
      }
      const repository = this.repository(manager);
      for (const reference of normalized) {
        const revision = expected.get(this.key(reference));
        if (!revision) throw new BadRequestException('Missing publication revision');
        const row = await repository.findOne({
          where: { organizationId: orgId.toLowerCase(), resourceKind: reference.kind, resourceId: reference.resourceId, ...revision },
          lock: { mode: 'pessimistic_write' },
        });
        if (!row || row.organizationId !== orgId.toLowerCase() || row.resourceKind !== reference.kind
          || row.resourceId !== reference.resourceId || row.revision !== revision.revision || row.incarnationId !== revision.incarnationId) {
          throw new ConflictException('Reviewed resources changed. Prepare and review a new publication.');
        }
      }
    } catch (error: unknown) {
      throw this.wrapError(error, 'lock');
    }
  }

  private normalize(orgId: string, references: readonly PublicationResourceRef[]): PublicationResourceRef[] {
    if (typeof orgId !== 'string' || !isUUID(orgId)) throw new BadRequestException('Invalid publication organization');
    const maximum = this.config.get('AGENT_PUBLICATION_MAX_REFERENCES', { infer: true });
    if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 512) throw new InternalServerErrorException('Publication request budget is unavailable');
    if (!Array.isArray(references) || references.length === 0 || references.length > maximum) {
      throw new BadRequestException('Publication references exceed the configured request budget');
    }
    const seen = new Set<string>();
    const normalized: PublicationResourceRef[] = [];
    for (const reference of references) {
      if (!reference || !PUBLICATION_RESOURCE_KINDS.includes(reference.kind) || typeof reference.resourceId !== 'string' || !isUUID(reference.resourceId)) {
        throw new BadRequestException('Invalid publication resource');
      }
      const value = { kind: reference.kind, resourceId: reference.resourceId.toLowerCase() };
      const key = this.key(value);
      if (seen.has(key)) throw new BadRequestException('Duplicate publication resource');
      seen.add(key); normalized.push(value);
    }
    // ASCII ordering matches the database trigger helper's COLLATE "C".
    return normalized.sort((left, right) => this.key(left) < this.key(right) ? -1 : this.key(left) > this.key(right) ? 1 : 0);
  }

  private key(reference: PublicationResourceRef): string {
    return reference.kind + ':' + reference.resourceId.toLowerCase();
  }

  private repository(manager?: EntityManager): Repository<PublicationResourceRevision> {
    if (manager && !manager.queryRunner?.isTransactionActive) throw new InternalServerErrorException('Publication revision checks require an active supplied transaction');
    return manager?.getRepository(PublicationResourceRevision) ?? this.revisionRepo;
  }

  private wrapError(error: unknown, action: string): Error {
    if (error instanceof HttpException) return error;
    this.logger.error('Publication revision ' + action + ' failed', new Error('Sanitized publication revision storage failure').stack);
    return new ServiceUnavailableException('Publication revision checks are unavailable. No publication was authorized.');
  }
}
