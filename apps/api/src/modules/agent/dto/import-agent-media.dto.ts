import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUrl, Length, MaxLength } from 'class-validator';
import { AGENT_MEDIA_INPUT_LIMITS } from '@vewport/shared-types';
import { IsPublicUrl } from '../../../common/validators/is-public-url.validator';

export class ImportAgentMediaDto {
  @ApiProperty({ description: 'Public PNG/JPEG/WebP image URL without embedded credentials; source fragments are ignored.', format: 'uri', maxLength: AGENT_MEDIA_INPUT_LIMITS.urlLength })
  @IsString() @MaxLength(AGENT_MEDIA_INPUT_LIMITS.urlLength)
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true }) @IsPublicUrl()
  url!: string;

  @ApiPropertyOptional({ description: 'Name of the new library entry. Defaults to Imported media.', maxLength: AGENT_MEDIA_INPUT_LIMITS.nameLength })
  @IsOptional() @IsString() @Length(1, AGENT_MEDIA_INPUT_LIMITS.nameLength)
  name?: string;
}
