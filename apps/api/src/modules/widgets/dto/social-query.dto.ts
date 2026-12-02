import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUrl } from 'class-validator';

export class SocialQueryDto {
  @ApiProperty({
    description: 'Public URL to scrape for OpenGraph / Twitter Card tags',
    example: 'https://example.com/blog/welcome-post',
  })
  @IsString()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;
}
