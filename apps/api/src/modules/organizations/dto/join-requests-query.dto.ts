import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

/**
 * ADR 182 — query for `GET /v1/organizations/me/join-requests`. Only `pending`
 * is served today (the actionable review queue); the param exists so the web
 * can pin it explicitly and future statuses can extend the enum.
 */
export class JoinRequestsQueryDto {
  @ApiPropertyOptional({
    description: 'Status filter — only "pending" is served today.',
    enum: ['pending'],
    default: 'pending',
  })
  @IsOptional()
  @IsIn(['pending'])
  status?: 'pending';
}
