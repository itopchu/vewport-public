import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import type { PaginatedResult } from '@vewport/shared-types';
import { likeContains } from '../../common/util/like-escape';
import { CreateScreenGroupDto } from './dto/create-screen-group.dto';
import { ListGroupsQueryDto } from './dto/list-groups-query.dto';
import { UpdateScreenGroupDto } from './dto/update-screen-group.dto';
import { ScreenGroupMember } from './entities/screen-group-member.entity';
import { ScreenGroup } from './entities/screen-group.entity';

export interface ScreenGroupListRow {
  group: ScreenGroup;
  screenCount: number;
}

export interface ScreenGroupDetail {
  group: ScreenGroup;
  screenIds: string[];
}

interface RawListRow {
  group_id: string;
  group_organization_id: string;
  group_name: string;
  group_description: string | null;
  group_created_at: Date;
  group_updated_at: Date;
  screen_count: string;
}

interface IdRow {
  id: string;
}

interface ScreenIdRow {
  screen_id: string;
}

@Injectable()
export class ScreenGroupsService {
  private readonly logger = new Logger(ScreenGroupsService.name);

  constructor(
    @InjectRepository(ScreenGroup)
    private readonly groupRepo: Repository<ScreenGroup>,
    @InjectRepository(ScreenGroupMember)
    private readonly memberRepo: Repository<ScreenGroupMember>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async create(orgId: string, dto: CreateScreenGroupDto): Promise<ScreenGroup> {
    this.logger.log(
      'Creating screen group "' + dto.name + '" for org ' + orgId,
    );
    try {
      const entity = this.groupRepo.create({
        organizationId: orgId,
        name: dto.name,
        description: dto.description ?? null,
      });
      const saved = await this.groupRepo.save(entity);
      this.logger.log(
        'Screen group ' + saved.id + ' created in org ' + orgId,
      );
      return saved;
    } catch (error: unknown) {
      if (error instanceof QueryFailedError) {
        const msg = error.message.toLowerCase();
        if (
          msg.includes('uq_screen_groups_org_name_lower') ||
          msg.includes('duplicate')
        ) {
          throw new ConflictException(
            'A group with this name already exists',
          );
        }
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to create screen group for org ' + orgId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to create screen group');
    }
  }

  async findAll(
    orgId: string,
    query: ListGroupsQueryDto,
  ): Promise<PaginatedResult<ScreenGroupListRow>> {
    const qb = this.groupRepo
      .createQueryBuilder('g')
      .leftJoin(
        ScreenGroupMember,
        'm',
        'm.group_id = g.id',
      )
      .select('g.id', 'group_id')
      .addSelect('g.organization_id', 'group_organization_id')
      .addSelect('g.name', 'group_name')
      .addSelect('g.description', 'group_description')
      .addSelect('g.created_at', 'group_created_at')
      .addSelect('g.updated_at', 'group_updated_at')
      .addSelect('COUNT(m.screen_id)', 'screen_count')
      .where('g.organization_id = :orgId', { orgId });

    if (query.search && query.search.length > 0) {
      qb.andWhere("LOWER(g.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }

    qb.groupBy('g.id')
      .orderBy('g.created_at', 'DESC')
      .offset(query.skip)
      .limit(query.take);

    const rows = await qb.getRawMany<RawListRow>();

    const countQb = this.groupRepo
      .createQueryBuilder('g')
      .where('g.organization_id = :orgId', { orgId });
    if (query.search && query.search.length > 0) {
      countQb.andWhere("LOWER(g.name) LIKE :search ESCAPE '\\'", {
        search: likeContains(query.search),
      });
    }
    const total = await countQb.getCount();

    const data: ScreenGroupListRow[] = rows.map((row) => {
      const group = new ScreenGroup();
      group.id = row.group_id;
      group.organizationId = row.group_organization_id;
      group.name = row.group_name;
      group.description = row.group_description;
      group.createdAt = row.group_created_at;
      group.updatedAt = row.group_updated_at;
      return {
        group,
        screenCount: Number.parseInt(row.screen_count, 10) || 0,
      };
    });

    return {
      data,
      meta: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    };
  }

  async findOne(orgId: string, id: string): Promise<ScreenGroupDetail> {
    const group = await this.groupRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!group) {
      throw new NotFoundException('Screen group ' + id + ' not found');
    }
    const screenIds = await this.loadScreenIds(orgId, group.id);
    return { group, screenIds };
  }

  async update(
    orgId: string,
    id: string,
    dto: UpdateScreenGroupDto,
  ): Promise<ScreenGroup> {
    const existing = await this.groupRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      this.logger.warn(
        'Screen group ' + id + ' not found in org ' + orgId + ' (update)',
      );
      throw new NotFoundException('Screen group ' + id + ' not found');
    }

    if (dto.name !== undefined) {
      existing.name = dto.name;
    }
    if (dto.description !== undefined) {
      existing.description = dto.description ?? null;
    }

    this.logger.log(
      'Updating screen group ' + id + ' in org ' + orgId,
    );
    try {
      const saved = await this.groupRepo.save(existing);
      this.logger.log('Screen group ' + saved.id + ' updated');
      return saved;
    } catch (error: unknown) {
      if (error instanceof QueryFailedError) {
        const msg = error.message.toLowerCase();
        if (
          msg.includes('uq_screen_groups_org_name_lower') ||
          msg.includes('duplicate')
        ) {
          throw new ConflictException(
            'A group with this name already exists',
          );
        }
      }
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to update screen group ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to update screen group');
    }
  }

  async remove(orgId: string, id: string): Promise<void> {
    const existing = await this.groupRepo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!existing) {
      this.logger.warn(
        'Screen group ' + id + ' not found in org ' + orgId + ' (remove)',
      );
      throw new NotFoundException('Screen group ' + id + ' not found');
    }
    this.logger.log(
      'Deleting screen group ' + id + ' in org ' + orgId,
    );
    try {
      await this.groupRepo.remove(existing);
      this.logger.log('Screen group ' + id + ' deleted');
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to delete screen group ' + id + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException('Failed to delete screen group');
    }
  }

  async assignScreens(
    orgId: string,
    groupId: string,
    screenIds: string[],
  ): Promise<void> {
    const group = await this.groupRepo.findOne({
      where: { id: groupId, organizationId: orgId },
    });
    if (!group) {
      throw new NotFoundException('Screen group ' + groupId + ' not found');
    }

    const uniqueIds = Array.from(new Set(screenIds));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('screenIds must contain at least one id');
    }

    const rows = await this.dataSource.query<IdRow[]>(
      'SELECT id FROM "screens" WHERE id = ANY($1::uuid[]) AND organization_id = $2',
      [uniqueIds, orgId],
    );
    const foundIds = new Set(rows.map((r) => r.id));
    const missing = uniqueIds.filter((id) => !foundIds.has(id));
    if (missing.length > 0) {
      throw new BadRequestException(
        'The following screen ids do not belong to this organization or do not exist: ' +
          missing.join(', '),
      );
    }

    this.logger.log(
      'Assigning ' +
        uniqueIds.length +
        ' screens to group ' +
        groupId +
        ' in org ' +
        orgId,
    );

    try {
      await this.dataSource.transaction(async (tx) => {
        for (const screenId of uniqueIds) {
          await tx.query(
            'INSERT INTO "screen_group_members" ("group_id", "screen_id") VALUES ($1, $2) ON CONFLICT DO NOTHING',
            [groupId, screenId],
          );
        }
      });
      this.logger.log(
        'Screens assigned to group ' + groupId + ' (count=' + uniqueIds.length + ')',
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to assign screens to group ' + groupId + ': ' + err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to assign screens to group',
      );
    }
  }

  async unassignScreen(
    orgId: string,
    groupId: string,
    screenId: string,
  ): Promise<void> {
    const group = await this.groupRepo.findOne({
      where: { id: groupId, organizationId: orgId },
    });
    if (!group) {
      throw new NotFoundException('Screen group ' + groupId + ' not found');
    }

    const rows = await this.dataSource.query<IdRow[]>(
      'SELECT id FROM "screens" WHERE id = $1 AND organization_id = $2',
      [screenId, orgId],
    );
    if (rows.length === 0) {
      throw new NotFoundException(
        'Screen ' + screenId + ' not found in this organization',
      );
    }

    this.logger.log(
      'Unassigning screen ' +
        screenId +
        ' from group ' +
        groupId +
        ' in org ' +
        orgId,
    );

    try {
      const result = await this.memberRepo.delete({ groupId, screenId });
      this.logger.log(
        'Unassign affected=' + (result.affected ?? 0) + ' for group ' + groupId,
      );
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.logger.error(
        'Failed to unassign screen ' +
          screenId +
          ' from group ' +
          groupId +
          ': ' +
          err.message,
        err.stack,
      );
      throw new InternalServerErrorException(
        'Failed to unassign screen from group',
      );
    }
  }

  private async loadScreenIds(orgId: string, groupId: string): Promise<string[]> {
    const rows = await this.dataSource.query<ScreenIdRow[]>(
      `
        SELECT m.screen_id AS screen_id
        FROM "screen_group_members" m
        INNER JOIN "screens" s ON s.id = m.screen_id
        WHERE m.group_id = $1 AND s.organization_id = $2
        ORDER BY m.created_at ASC
      `,
      [groupId, orgId],
    );
    return rows.map((r) => r.screen_id);
  }
}
