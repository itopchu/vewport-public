import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseBoolPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  type ApiSuccessResponse,
  OrgRole,
} from '@vewport/shared-types';
import { Org } from '../../common/decorators/org.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { RolesGuard } from '../../common/guards/roles.guard';
import { TenantGuard } from '../../common/guards/tenant.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { UsersService } from '../users/users.service';
import { resolveActorLabel } from '../../common/audit/actor-label';
import type { ApiKeyActor } from './api-keys.service';
import { ApiKeysService } from './api-keys.service';
import { ApiKeyResponseDto } from './dto/api-key-response.dto';
import { CreateApiKeyDto } from './dto/create-api-key.dto';
import { CreateApiKeyResponseDto } from './dto/create-api-key-response.dto';

export interface ListApiKeysEnvelope {
  apiKeys: ApiKeyResponseDto[];
}

@Controller('api-keys')
@ApiTags('API Keys')
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@ApiBearerAuth('bearer')
@ApiHeader({
  name: 'X-Org-Id',
  required: false,
  description:
    'Active organization id (UUID). Required when the authenticated user belongs to multiple organizations.',
})
export class ApiKeysController {
  constructor(
    private readonly apiKeys: ApiKeysService,
    private readonly users: UsersService,
  ) {}

  /**
   * Resolves the acting user into an {@link ApiKeyActor} carrying a
   * denormalised display label for the audit log. The user lookup is
   * a single indexed read; on the (unexpected) miss we fall back to
   * the JWT email so an audit entry is still meaningful.
   */
  private async resolveActor(user: AuthenticatedUser): Promise<ApiKeyActor> {
    try {
      const full = await this.users.findById(user.id);
      return {
        id: user.id,
        label: resolveActorLabel({
          firstName: full.firstName,
          lastName: full.lastName,
          email: full.email,
        }),
      };
    } catch {
      return { id: user.id, label: user.email };
    }
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Create a new API key. The full key is returned once and cannot be retrieved later.',
  })
  @ApiResponse({
    status: 201,
    description: 'API key created — full `key` included in the response body.',
    type: CreateApiKeyResponseDto,
  })
  @ApiResponse({ status: 403, description: 'Role not permitted — owner/admin only.' })
  async create(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateApiKeyDto,
  ): Promise<ApiSuccessResponse<CreateApiKeyResponseDto>> {
    const actor = await this.resolveActor(user);
    const result = await this.apiKeys.createKey(orgId, actor, dto);
    return {
      success: true,
      data: CreateApiKeyResponseDto.fromWithKey(result.entity, result.key),
    };
  }

  @Get()
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'List API keys for the active organization (newest first). Revoked keys are excluded unless `includeRevoked=true`.',
  })
  @ApiQuery({
    name: 'includeRevoked',
    required: false,
    type: Boolean,
    description: 'Include revoked keys in the result set.',
  })
  @ApiResponse({ status: 200, description: 'API keys returned.' })
  async list(
    @Org() orgId: string,
    @Query('includeRevoked', new ParseBoolPipe({ optional: true }))
    includeRevoked: boolean | undefined,
  ): Promise<ApiSuccessResponse<ListApiKeysEnvelope>> {
    const rows = await this.apiKeys.listKeys(orgId, includeRevoked === true);
    return {
      success: true,
      data: { apiKeys: rows.map((row) => ApiKeyResponseDto.from(row)) },
    };
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @Roles(OrgRole.OWNER, OrgRole.ADMIN)
  @ApiOperation({
    summary:
      'Revoke an API key. Revocation is immediate — subsequent requests using the key return 401 API_KEY_INVALID.',
  })
  @ApiResponse({ status: 200, description: 'API key revoked.' })
  @ApiResponse({
    status: 404,
    description: 'API key not found or already revoked.',
  })
  async revoke(
    @Org() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<{ ok: true }>> {
    const actor = await this.resolveActor(user);
    await this.apiKeys.revokeKey(orgId, id, actor);
    return { success: true, data: { ok: true } };
  }
}
