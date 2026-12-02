import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { ApiSuccessResponse } from '@vewport/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { AcceptInvitationResponseDto } from './dto/accept-invitation-response.dto';
import { MyInvitationListItemDto } from './dto/my-invitation-list-item.dto';
import { InvitationsService } from './invitations.service';

/**
 * ADR 182 (GitHub-model membership) — the AUTHENTICATED cross-org invitation
 * inbox. NOT tenant-scoped (no `TenantGuard`): these routes list and act on
 * invitations across EVERY org the caller has been invited to, so they are
 * keyed on the caller's identity + the invitation's email, never on an active
 * org header. Every mutation asserts `invitation.email === caller.email` — that
 * ownership check IS the access control here (SECURITY.md I-34 addendum).
 */
@Controller('invitations')
@ApiTags('Invitations')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth('bearer')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get('me')
  @ApiOperation({
    summary: 'List the caller\'s pending invitations across all organizations',
  })
  @ApiResponse({ status: 200, type: [MyInvitationListItemDto] })
  async listMine(
    @CurrentUser() current: AuthenticatedUser,
  ): Promise<ApiSuccessResponse<MyInvitationListItemDto[]>> {
    const data = await this.invitations.listMine(current.email);
    return { success: true, data };
  }

  @Post(':id/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Accept an invitation addressed to the caller',
    description:
      'Mints (or reactivates) an active membership in the invitation\'s org. ' +
      'Re-checks email ownership, pending status, expiry, and the org domain access policy.',
  })
  @ApiResponse({ status: 200, type: AcceptInvitationResponseDto })
  @ApiResponse({ status: 403, description: 'Invitation not addressed to the caller, or refused by the domain access policy' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  @ApiResponse({ status: 409, description: 'Invitation no longer pending, or already a member' })
  @ApiResponse({ status: 410, description: 'Invitation has expired' })
  async accept(
    @CurrentUser() current: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApiSuccessResponse<AcceptInvitationResponseDto>> {
    const result = await this.invitations.accept(
      { id: current.id, email: current.email },
      id,
    );
    return { success: true, data: result };
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Decline an invitation addressed to the caller',
    description: 'Idempotent — declining an already-declined invitation succeeds quietly.',
  })
  @ApiResponse({ status: 204, description: 'Invitation declined' })
  @ApiResponse({ status: 403, description: 'Invitation not addressed to the caller' })
  @ApiResponse({ status: 404, description: 'Invitation not found' })
  @ApiResponse({ status: 409, description: 'Invitation is in a state that cannot be declined' })
  async decline(
    @CurrentUser() current: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.invitations.decline(
      { id: current.id, email: current.email },
      id,
    );
  }
}
