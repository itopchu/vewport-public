import {
  ConflictException,
  ForbiddenException,
  Injectable,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import type { DesignTemplatesListPage } from '@vewport/shared-types';
import { Design } from '../designs/entities/design.entity';
import { likeContains } from '../../common/util/like-escape';
import { DesignsService } from '../designs/designs.service';
import { CreateDesignFromTemplateDto } from './dto/create-design-from-template.dto';
import { CreateTemplateDto } from './dto/create-template.dto';
import { ListTemplatesQueryDto } from './dto/list-templates-query.dto';
import { TemplateResponseDto } from './dto/template-response.dto';
import { UpdateTemplateDto } from './dto/update-template.dto';
import { Template } from './entities/template.entity';

/** Internal envelope that `findAll` returns - mirrored by controller response. */
export interface TemplatesListPage {
  data: Template[];
  meta: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

@Injectable()
export class TemplatesService {
  private readonly logger = new Logger(TemplatesService.name);

  constructor(
    @InjectRepository(Template)
    private readonly templateRepo: Repository<Template>,
    @InjectRepository(Design)
    private readonly designsRepo: Repository<Design>,
    private readonly dataSource: DataSource,
    private readonly designsService: DesignsService,
  ) {}

  // ---- Reads ----

  /**
   * Paginated template listing.
   *
   * Visibility: system templates (global) OR templates belonging to the
   * caller's organization. Cross-tenant user templates are always
   * excluded by the `t.organization_id = :orgId` half of the OR clause.
   *
   * Ordering: system-first (so the curated catalog stays pinned at the
   * top of the gallery), then by usage, then freshest first.
   */
  async findAll(
    orgId: string,
    query: ListTemplatesQueryDto,
  ): Promise<TemplatesListPage> {
    // Gallery rows exclude the canvas blob — TemplateCard renders only the
    // thumbnail, and instantiation (createDesignFromTemplate) re-reads the
    // full row via findOne.
    const excluded = new Set(['canvasData']);
    const listColumns = this.templateRepo.metadata.columns
      .filter((c) => !excluded.has(c.propertyName))
      .map((c) => 't.' + c.propertyName);

    const qb = this.templateRepo
      .createQueryBuilder('t')
      .select(listColumns)
      .where('(t.is_system = true OR t.organization_id = :orgId)', { orgId })
      .orderBy('t.is_system', 'DESC')
      .addOrderBy('t.usage_count', 'DESC')
      .addOrderBy('t.created_at', 'DESC')
      .skip((query.page - 1) * query.pageSize)
      .take(query.pageSize);

    if (query.category !== undefined) {
      qb.andWhere('t.category = :category', { category: query.category });
    }

    if (query.q !== undefined && query.q.length > 0) {
      qb.andWhere("LOWER(t.name) LIKE :q ESCAPE '\\'", {
        q: likeContains(query.q),
      });
    }

    const [items, total] = await qb.getManyAndCount();

    return {
      data: items,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  /**
   * Single-row read scoped to the caller's org. A template is visible
   * if `isSystem = true` OR `organizationId = <caller org>`. Anything
   * else throws NotFoundException to avoid leaking existence.
   */
  async findOne(orgId: string, id: string): Promise<Template> {
    const template = await this.templateRepo
      .createQueryBuilder('t')
      .where('t.id = :id', { id })
      .andWhere('(t.is_system = true OR t.organization_id = :orgId)', { orgId })
      .getOne();
    if (!template) {
      throw new NotFoundException('Template ' + id + ' not found');
    }
    return template;
  }

  // ---- Writes ----

  /**
   * Creates a new Design in `orgId` using the template's canvas, then
   * atomically increments the template's usage counter. Wrapped in a
   * single transaction so a failure in either half rolls both back.
   *
   * Returns the freshly created Design entity - controller maps via
   * `DesignResponseDto.from()`.
   */
  async createDesignFromTemplate(
    orgId: string,
    // Phase 4b: tightened from `string | null` — DesignsService.create
    // now requires a non-null user id (NOT NULL on designs.created_by_id).
    userId: string,
    templateId: string,
    dto: CreateDesignFromTemplateDto,
  ): Promise<Design> {
    const template = await this.findOne(orgId, templateId);

    try {
      return await this.dataSource.transaction(async (manager) => {
        const design = await this.designsService.create(
          orgId,
          userId,
          {
            name: dto.name,
            description: template.description ?? undefined,
            width: template.width,
            height: template.height,
          },
          {
            canvasData: template.canvasData,
            manager,
          },
        );

        // Atomic increment - avoids read-modify-write races when multiple
        // users instantiate the same template concurrently.
        await manager.increment(Template, { id: template.id }, 'usageCount', 1);

        this.logger.log(
          'Created design ' + design.id + ' from template ' + template.id + ' in org ' + orgId,
        );
        return design;
      });
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      if (error instanceof QueryFailedError) {
        const err = error;
        this.logger.error(
          'createDesignFromTemplate query failed for template ' + templateId +
            ' in org ' + orgId + ': ' + err.message,
          err.stack,
        );
        throw new InternalServerErrorException(
          'Failed to create design from template',
        );
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'createDesignFromTemplate failed for template ' + templateId +
          ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to create design from template',
      );
    }
  }

  /**
   * Saves an existing Design from the caller's organization as a new
   * user-level template. Reuses the design's canvas / animation payload
   * verbatim; the new template starts at `usage_count = 0`.
   *
   * Tenant isolation:
   *   - Source Design must live in `orgId` (else NotFoundException to
   *     avoid leaking cross-tenant IDs).
   *   - New template is stamped with `organizationId = orgId` and
   *     `isSystem = false`, so downstream `findAll` / `findOne` filters
   *     keep it private to the org.
   */
  async createFromDesign(
    orgId: string,
    userId: string,
    dto: CreateTemplateDto,
  ): Promise<Template> {
    const design = await this.designsRepo.findOne({
      where: { id: dto.fromDesignId, organizationId: orgId },
    });
    if (!design) {
      throw new NotFoundException('Design not found in your organization');
    }

    if (design.canvasData === null) {
      // Templates require canvas_data NOT NULL at the DB level. A draft
      // Design that was never saved has canvasData = null; we refuse to
      // seed a template from nothing.
      throw new ConflictException(
        'Source design has no canvas data yet - save the design before turning it into a template.',
      );
    }

    try {
      const entity = this.templateRepo.create({
        name: dto.name,
        description: dto.description ?? null,
        category: dto.category,
        thumbnailUrl: design.thumbnailUrl ?? null,
        canvasData: design.canvasData,
        width: design.width,
        height: design.height,
        isSystem: false,
        usageCount: 0,
        organizationId: orgId,
        createdByUserId: userId,
      });
      const saved = await this.templateRepo.save(entity);
      this.logger.log(
        'User ' + userId + ' saved design ' + dto.fromDesignId +
          ' as template ' + saved.id + ' ("' + saved.name + '") in org ' + orgId,
      );
      return saved;
    } catch (error: unknown) {
      if (error instanceof ConflictException) throw error;
      if (error instanceof QueryFailedError) {
        if (error.message.toLowerCase().includes('duplicate')) {
          throw new ConflictException(
            'A template with this name already exists',
          );
        }
        this.logger.error(
          'createFromDesign query failed for design ' + dto.fromDesignId +
            ' in org ' + orgId + ': ' + error.message,
          error.stack,
        );
        throw new InternalServerErrorException('Failed to save template');
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'createFromDesign failed for design ' + dto.fromDesignId +
          ' in org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to save template');
    }
  }

  /**
   * Deletes a user-owned template.
   *
   * Hard rules:
   *   - Template must be visible to the caller (system OR own-org).
   *   - System templates can NEVER be deleted via this endpoint.
   *   - Defensive second check on `organizationId === orgId` in case
   *     `findOne` ever relaxes its filter.
   */
  /**
   * Updates editable metadata on a user-owned template (name,
   * description, category). System templates are immutable.
   *
   * Hard rules mirror `remove()`:
   *   - Template must be visible to the caller (system OR own-org).
   *   - System templates can NEVER be edited via this endpoint.
   *   - Defensive `organizationId === orgId` check.
   */
  async update(
    orgId: string,
    id: string,
    dto: UpdateTemplateDto,
  ): Promise<Template> {
    const template = await this.findOne(orgId, id);
    if (template.isSystem) {
      throw new ForbiddenException('System templates cannot be edited');
    }
    if (template.organizationId !== orgId) {
      throw new ForbiddenException(
        "You can only edit your own organization's templates",
      );
    }

    if (dto.name !== undefined) template.name = dto.name;
    if (dto.description !== undefined) {
      // Empty string clears the description (column is nullable).
      template.description = dto.description.length === 0 ? null : dto.description;
    }
    if (dto.category !== undefined) template.category = dto.category;

    try {
      const saved = await this.templateRepo.save(template);
      this.logger.log(
        'Updated template ' + id + ' in org ' + orgId +
          ' (fields: ' +
          [
            dto.name !== undefined ? 'name' : null,
            dto.description !== undefined ? 'description' : null,
            dto.category !== undefined ? 'category' : null,
          ]
            .filter((f): f is string => f !== null)
            .join(', ') +
          ')',
      );
      return saved;
    } catch (error: unknown) {
      if (error instanceof QueryFailedError) {
        if (error.message.toLowerCase().includes('duplicate')) {
          throw new ConflictException(
            'A template with this name already exists',
          );
        }
        this.logger.error(
          'update query failed for template ' + id + ' in org ' + orgId +
            ': ' + error.message,
          error.stack,
        );
        throw new InternalServerErrorException('Failed to update template');
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'update failed for template ' + id + ' in org ' + orgId + ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to update template');
    }
  }

  async remove(orgId: string, id: string): Promise<void> {
    const template = await this.findOne(orgId, id);
    if (template.isSystem) {
      throw new ForbiddenException('System templates cannot be deleted');
    }
    if (template.organizationId !== orgId) {
      throw new ForbiddenException(
        "You can only delete your own organization's templates",
      );
    }
    try {
      await this.templateRepo.delete({ id, organizationId: orgId });
      this.logger.log('Deleted template ' + id + ' from org ' + orgId);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to delete template ' + id + ' from org ' + orgId + ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to delete template');
    }
  }

  /**
   * Map an entity list to the public response DTO. Extracted so the
   * controller doesn't have to know the entity shape.
   */
  mapToResponseList(page: TemplatesListPage): DesignTemplatesListPage {
    return {
      data: page.data.map((t) => TemplateResponseDto.from(t)),
      meta: page.meta,
    };
  }
}
