import { Controller, Get, Header, Logger, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { ApiSuccessResponse } from '@vewport/shared-types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedUser } from '../auth/types/authenticated-user';
import { PreviewTokenService, type IceConfig } from './preview-token.service';

/**
 * Issues per-session ICE configuration (STUN + time-limited TURN
 * credentials) for the live-preview WebRTC negotiation.
 *
 * The endpoint is authenticated — the userId baked into the TURN
 * username binds the credential to the requesting user, which lets
 * Coturn-side logs trace any abuse back to a real account. Anonymous
 * requests have no userId for the HMAC and are rejected with 401 by
 * the JwtAuthGuard.
 *
 * The response is browser-cached for 60 seconds; any longer would
 * leak a credential past its useful lifetime once the
 * `TURN_TTL_SECONDS` window starts ticking, and any shorter would
 * thrash the api on rapid "Send to screen" clicks.
 */
@Controller('preview')
@ApiTags('Live Preview')
@ApiBearerAuth('bearer')
@UseGuards(JwtAuthGuard)
export class PreviewTokenController {
  private readonly logger = new Logger(PreviewTokenController.name);

  constructor(private readonly tokens: PreviewTokenService) {}

  @Get('ice-servers')
  @Header('Cache-Control', 'private, max-age=60')
  @ApiOperation({
    summary:
      'Issue ICE configuration (STUN + time-limited TURN credentials) for the authenticated user',
    description:
      'Returns the merged WEBRTC_ICE_SERVERS list with a freshly minted TURN entry when TURN_AUTH_SECRET is configured. ' +
      'TURN credentials follow the Coturn `--static-auth-secret` HMAC-SHA1 recipe and expire after TURN_TTL_SECONDS.',
  })
  @ApiResponse({ status: 200, description: 'ICE configuration ready for RTCPeerConnection' })
  @ApiResponse({ status: 401, description: 'Missing or invalid bearer token' })
  getIceServers(@CurrentUser() user: AuthenticatedUser): ApiSuccessResponse<IceConfig> {
    const config = this.tokens.getEffectiveIceServers(user.id);
    this.logger.log(
      'Issued ICE config for user ' +
        user.id +
        ' (' +
        config.iceServers.length +
        ' server(s), turnExpiresAt=' +
        (config.turnExpiresAt ?? 'none') +
        ')',
    );
    return { success: true, data: config };
  }
}
