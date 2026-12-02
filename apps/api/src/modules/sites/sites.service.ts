import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import type { Site } from '@vewport/shared-types';
import { slugify } from '../organizations/organizations.service';
import { Screen } from '../screens/entities/screen.entity';
import { CreateSiteDto } from './dto/create-site.dto';
import { UpdateSiteDto } from './dto/update-site.dto';
import { SiteEntity } from './entities/site.entity';

@Injectable()
export class SitesService {
  private readonly logger = new Logger(SitesService.name);

  constructor(
    @InjectRepository(SiteEntity)
    private readonly siteRepo: Repository<SiteEntity>,
    @InjectRepository(Screen)
    private readonly screenRepo: Repository<Screen>,
  ) {}

  /** All sites for an org — default first, then oldest-first. */
  async list(orgId: string): Promise<SiteEntity[]> {
    return this.siteRepo.find({
      where: { organizationId: orgId },
      order: { isDefault: 'DESC', createdAt: 'ASC' },
    });
  }

  /** Org-scoped lookup that returns null (used by SiteGuard validation). */
  async findEntityForOrg(orgId: string, id: string, manager?: EntityManager): Promise<SiteEntity | null> {
    return (manager?.getRepository(SiteEntity) ?? this.siteRepo).findOne({ where: { id, organizationId: orgId } });
  }

  async getEntityOrFail(orgId: string, id: string): Promise<SiteEntity> {
    const site = await this.findEntityForOrg(orgId, id);
    if (!site) {
      this.logger.warn('Site ' + id + ' not found in org ' + orgId);
      throw new NotFoundException('Site ' + id + ' not found');
    }
    return site;
  }

  /** Allocate a slug unique within the org (suffixes on collision). */
  async allocateSlug(orgId: string, preferred: string): Promise<string> {
    const base = slugify(preferred) || 'site';
    let candidate = base;
    let suffix = 1;
    while (
      await this.siteRepo.exists({
        where: { organizationId: orgId, slug: candidate },
      })
    ) {
      suffix += 1;
      candidate = base + '-' + suffix;
      if (suffix > 1000) {
        throw new ConflictException('Could not allocate site slug');
      }
    }
    return candidate;
  }

  async create(orgId: string, dto: CreateSiteDto): Promise<SiteEntity> {
    const slug = await this.allocateSlug(orgId, dto.name);
    const entity = this.siteRepo.create({
      organizationId: orgId,
      name: dto.name.trim(),
      slug,
      timezone: dto.timezone ?? null,
      metadata: dto.metadata ?? {},
      isDefault: false,
    });
    const saved = await this.siteRepo.save(entity);
    this.logger.log(
      'Site ' + saved.id + ' ("' + saved.name + '") created for org ' + orgId,
    );
    return saved;
  }

  async update(orgId: string, id: string, dto: UpdateSiteDto): Promise<SiteEntity> {
    const site = await this.getEntityOrFail(orgId, id);
    if (dto.name !== undefined) site.name = dto.name.trim();
    if (dto.timezone !== undefined) site.timezone = dto.timezone ?? null;
    if (dto.metadata !== undefined) site.metadata = dto.metadata;
    const saved = await this.siteRepo.save(site);
    this.logger.log('Site ' + id + ' updated for org ' + orgId);
    return saved;
  }

  /** Make `id` the org's default site (atomically unsets the previous default). */
  async setDefault(orgId: string, id: string): Promise<SiteEntity> {
    const site = await this.getEntityOrFail(orgId, id);
    if (site.isDefault) return site;
    await this.siteRepo.manager.transaction(async (m) => {
      const repo = m.getRepository(SiteEntity);
      await repo.update({ organizationId: orgId, isDefault: true }, { isDefault: false });
      await repo.update({ id, organizationId: orgId }, { isDefault: true });
    });
    this.logger.log('Site ' + id + ' set as default for org ' + orgId);
    return this.getEntityOrFail(orgId, id);
  }

  /**
   * Delete a site. Refuses the default site and any site that still owns
   * screens (the operator must reassign or remove them first) so no screen is
   * ever orphaned.
   */
  async remove(orgId: string, id: string): Promise<void> {
    const site = await this.getEntityOrFail(orgId, id);
    if (site.isDefault) {
      throw new ConflictException(
        'The default site cannot be deleted. Make another site the default first.',
      );
    }
    const screenCount = await this.screenRepo.count({
      where: { siteId: id, organizationId: orgId },
    });
    if (screenCount > 0) {
      throw new ConflictException(
        'This site still has ' +
          screenCount +
          ' screen(s). Move or remove them before deleting the site.',
      );
    }
    await this.siteRepo.delete({ id, organizationId: orgId });
    this.logger.log('Site ' + id + ' deleted for org ' + orgId);
  }

  /**
   * Idempotently ensure the org has a default site and return it. Called at
   * org-creation and as a defensive fallback by SiteGuard. If a default already
   * exists it is returned; otherwise the oldest existing site is promoted, or a
   * fresh "Main site" is created. Safe to run inside a caller's transaction by
   * passing its {@link EntityManager}.
   */
  async ensureDefaultSite(
    orgId: string,
    manager?: EntityManager,
  ): Promise<SiteEntity> {
    const repo = manager
      ? manager.getRepository(SiteEntity)
      : this.siteRepo;

    const existing = await repo.findOne({
      where: { organizationId: orgId, isDefault: true },
    });
    if (existing) return existing;

    const oldest = await repo.findOne({
      where: { organizationId: orgId },
      order: { createdAt: 'ASC' },
    });
    if (oldest) {
      oldest.isDefault = true;
      return repo.save(oldest);
    }

    const slug = await this.allocateSlugWith(repo, orgId, 'Main site');
    const entity = repo.create({
      organizationId: orgId,
      name: 'Main site',
      slug,
      timezone: null,
      metadata: {},
      isDefault: true,
    });
    const saved = await repo.save(entity);
    this.logger.log('Default site ' + saved.id + ' created for org ' + orgId);
    return saved;
  }

  /** Resolve the org's default site id (creating one if missing). */
  async resolveDefaultSiteId(orgId: string, manager?: EntityManager): Promise<string> {
    const site = await this.ensureDefaultSite(orgId, manager);
    return site.id;
  }

  /** Map an entity to the wire {@link Site} shape. */
  toResponse(site: SiteEntity): Site {
    return {
      id: site.id,
      organizationId: site.organizationId,
      name: site.name,
      slug: site.slug,
      timezone: site.timezone,
      metadata: site.metadata ?? {},
      isDefault: site.isDefault,
      createdAt: site.createdAt.toISOString(),
      updatedAt: site.updatedAt.toISOString(),
    };
  }

  /** Slug allocation against an arbitrary repo (so it works inside a txn). */
  private async allocateSlugWith(
    repo: Repository<SiteEntity>,
    orgId: string,
    preferred: string,
  ): Promise<string> {
    const base = slugify(preferred) || 'site';
    let candidate = base;
    let suffix = 1;
    while (
      await repo.exists({ where: { organizationId: orgId, slug: candidate } })
    ) {
      suffix += 1;
      candidate = base + '-' + suffix;
      if (suffix > 1000) {
        throw new ConflictException('Could not allocate site slug');
      }
    }
    return candidate;
  }
}
