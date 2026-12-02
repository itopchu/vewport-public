import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { randomUUID } from 'node:crypto';
import {
  DataSourceAuthType,
  type DataSourceConfig,
  type SavedDataSourceSummary,
} from '@vewport/shared-types';
import { SecretCipher } from '../../common/crypto/secret-cipher.service';
import { DataSource } from './entities/data-source.entity';
import { CreateDataSourceDto } from './dto/create-data-source.dto';
import { UpdateDataSourceDto } from './dto/update-data-source.dto';

/**
 * The widget proxy needs the effective config + (optional) auth header to fetch
 * a saved source. The header value carries the DECRYPTED secret — it lives only
 * inside the server-side fetch and is never returned to a client.
 */
export interface ResolvedDataSource {
  config: DataSourceConfig;
  authHeader?: { name: string; value: string };
}

@Injectable()
export class DataSourcesService {
  private readonly logger = new Logger(DataSourcesService.name);

  constructor(
    @InjectRepository(DataSource)
    private readonly repo: Repository<DataSource>,
    private readonly secretCipher: SecretCipher,
  ) {}

  async create(
    orgId: string,
    userId: string,
    dto: CreateDataSourceDto,
  ): Promise<SavedDataSourceSummary> {
    const authType = dto.authType ?? DataSourceAuthType.NONE;
    this.assertAuthShape(authType, dto.authHeaderName, dto.secret, true);

    const hasSecret =
      authType !== DataSourceAuthType.NONE &&
      dto.secret !== undefined &&
      dto.secret.length > 0;

    const entity = this.repo.create({
      id: randomUUID(),
      organizationId: orgId,
      createdByUserId: userId,
      name: dto.name.trim(),
      kind: dto.kind,
      url: dto.url,
      rowsPath: dto.rowsPath ?? null,
      fields: dto.fields ?? null,
      hasHeader: dto.hasHeader ?? true,
      maxRows: dto.maxRows ?? 100,
      authType,
      authHeaderName:
        authType === DataSourceAuthType.HEADER ? dto.authHeaderName ?? null : null,
      secretCiphertext: hasSecret
        ? this.secretCipher.encrypt(dto.secret as string)
        : null,
      secretHint: hasSecret ? this.secretCipher.mask(dto.secret as string) : null,
    });

    const saved = await this.repo.save(entity);
    this.logger.log(
      'Created data source ' + saved.id + ' (' + saved.kind + ', auth=' +
        saved.authType + ') in org ' + orgId,
    );
    return this.toSummary(saved);
  }

  async findAll(orgId: string): Promise<SavedDataSourceSummary[]> {
    const rows = await this.repo.find({
      where: { organizationId: orgId },
      order: { createdAt: 'DESC' },
    });
    return rows.map((r) => this.toSummary(r));
  }

  async findOneSummary(
    orgId: string,
    id: string,
  ): Promise<SavedDataSourceSummary> {
    return this.toSummary(await this.findOneOrFail(orgId, id));
  }

  async update(
    orgId: string,
    id: string,
    dto: UpdateDataSourceDto,
  ): Promise<SavedDataSourceSummary> {
    const entity = await this.findOneOrFail(orgId, id);
    const nextAuthType = dto.authType ?? entity.authType;
    this.assertAuthShape(
      nextAuthType,
      dto.authHeaderName ?? entity.authHeaderName ?? undefined,
      dto.secret,
      false,
    );

    // Credential-exfiltration guard (P2): the stored secret is write-only — an
    // operator (incl. an EDITOR) can never read it back. If the URL is pointed
    // at a NEW host while the secret is retained, `resolve()` would re-attach
    // that decrypted secret to the outbound fetch — leaking it to the new host.
    // So: when the host/origin changes AND a secret is currently stored AND no
    // fresh secret is supplied in the SAME request, clear the retained
    // credential and reset auth to NONE, forcing the operator to re-enter it for
    // the new host. Same-host path/query edits stay trusted. Origin comparison
    // (scheme+host+port) also catches an https→http downgrade on the same host.
    if (dto.url !== undefined && dto.url !== entity.url) {
      let newOrigin: string;
      try {
        newOrigin = new URL(dto.url).origin;
      } catch {
        throw new BadRequestException('Invalid data source URL');
      }
      let oldOrigin: string | null;
      try {
        oldOrigin = new URL(entity.url).origin;
      } catch {
        // A stored URL we can no longer parse cannot be proven same-host —
        // treat it as a host change so the secret is not silently carried over.
        oldOrigin = null;
      }
      const originChanged = oldOrigin === null || newOrigin !== oldOrigin;
      if (
        originChanged &&
        entity.secretCiphertext !== null &&
        dto.secret === undefined
      ) {
        this.logger.warn(
          'Data source ' +
            id +
            ' URL origin changed (' +
            (oldOrigin ?? 'unparseable') +
            ' → ' +
            newOrigin +
            ') without a fresh secret; clearing retained credential to prevent exfiltration',
        );
        entity.secretCiphertext = null;
        entity.secretHint = null;
        entity.authType = DataSourceAuthType.NONE;
        entity.authHeaderName = null;
      }
    }

    if (dto.name !== undefined) entity.name = dto.name.trim();
    if (dto.kind !== undefined) entity.kind = dto.kind;
    if (dto.url !== undefined) entity.url = dto.url;
    if (dto.rowsPath !== undefined) entity.rowsPath = dto.rowsPath || null;
    if (dto.fields !== undefined) entity.fields = dto.fields ?? null;
    if (dto.hasHeader !== undefined) entity.hasHeader = dto.hasHeader;
    if (dto.maxRows !== undefined) entity.maxRows = dto.maxRows;
    if (dto.authType !== undefined) {
      entity.authType = dto.authType;
      if (dto.authType !== DataSourceAuthType.HEADER) entity.authHeaderName = null;
      if (dto.authType === DataSourceAuthType.NONE) {
        entity.secretCiphertext = null;
        entity.secretHint = null;
      }
    }
    if (dto.authHeaderName !== undefined && entity.authType === DataSourceAuthType.HEADER) {
      entity.authHeaderName = dto.authHeaderName || null;
    }
    // Secret PATCH semantics: absent ⇒ keep, '' ⇒ clear, value ⇒ replace.
    if (dto.secret !== undefined) {
      if (dto.secret.length === 0) {
        entity.secretCiphertext = null;
        entity.secretHint = null;
      } else {
        entity.secretCiphertext = this.secretCipher.encrypt(dto.secret);
        entity.secretHint = this.secretCipher.mask(dto.secret);
      }
    }

    const saved = await this.repo.save(entity);
    this.logger.log('Updated data source ' + id + ' in org ' + orgId);
    return this.toSummary(saved);
  }

  async remove(orgId: string, id: string): Promise<void> {
    const entity = await this.findOneOrFail(orgId, id);
    await this.repo.remove(entity);
    this.logger.log('Deleted data source ' + id + ' in org ' + orgId);
  }

  /**
   * Resolve a saved source to the effective config + (decrypted) auth header
   * the widget proxy uses to fetch it. Org-scoped — a cross-org id 404s.
   */
  async resolve(orgId: string, id: string): Promise<ResolvedDataSource> {
    const entity = await this.findOneOrFail(orgId, id);
    const config: DataSourceConfig = {
      kind: entity.kind,
      url: entity.url,
      ...(entity.rowsPath ? { rowsPath: entity.rowsPath } : {}),
      ...(entity.fields ? { fields: entity.fields } : {}),
      hasHeader: entity.hasHeader,
      maxRows: entity.maxRows,
    };

    if (
      entity.authType === DataSourceAuthType.NONE ||
      !entity.secretCiphertext
    ) {
      return { config };
    }
    if (!this.secretCipher.isConfigured()) {
      throw new BadRequestException(
        'This data source is authenticated but STREAM_SECRET_ENC_KEY is not configured on the server',
      );
    }
    const secret = this.secretCipher.decrypt(entity.secretCiphertext);
    const authHeader =
      entity.authType === DataSourceAuthType.BEARER
        ? { name: 'Authorization', value: 'Bearer ' + secret }
        : {
            name: entity.authHeaderName ?? 'Authorization',
            value: secret,
          };
    return { config, authHeader };
  }

  private async findOneOrFail(orgId: string, id: string): Promise<DataSource> {
    const entity = await this.repo.findOne({
      where: { id, organizationId: orgId },
    });
    if (!entity) {
      throw new NotFoundException('Data source ' + id + ' not found in this organization');
    }
    return entity;
  }

  private assertAuthShape(
    authType: DataSourceAuthType,
    headerName: string | undefined,
    secret: string | undefined,
    isCreate: boolean,
  ): void {
    if (authType === DataSourceAuthType.HEADER) {
      if (!headerName || headerName.trim().length === 0) {
        throw new BadRequestException('authHeaderName is required when authType=header');
      }
    }
    if (
      isCreate &&
      authType !== DataSourceAuthType.NONE &&
      (secret === undefined || secret.length === 0)
    ) {
      throw new BadRequestException('A secret is required when authType is not "none"');
    }
    if (
      (secret !== undefined && secret.length > 0) &&
      !this.secretCipher.isConfigured()
    ) {
      throw new BadRequestException(
        'Data source secrets require STREAM_SECRET_ENC_KEY to be configured on the server',
      );
    }
  }

  private toSummary(entity: DataSource): SavedDataSourceSummary {
    return {
      id: entity.id,
      name: entity.name,
      kind: entity.kind,
      url: entity.url,
      rowsPath: entity.rowsPath,
      fields: entity.fields,
      hasHeader: entity.hasHeader,
      maxRows: entity.maxRows,
      authType: entity.authType,
      authHeaderName: entity.authHeaderName,
      hasSecret: Boolean(entity.secretCiphertext),
      secretHint: entity.secretHint,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }
}
