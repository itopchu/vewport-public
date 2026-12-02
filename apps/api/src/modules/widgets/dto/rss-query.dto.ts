import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsUrl } from 'class-validator';

export class RssQueryDto {
  @ApiProperty({
    description: 'Public RSS / Atom feed URL to proxy',
    example: 'https://hnrss.org/frontpage',
  })
  @IsString()
  @IsUrl({ require_protocol: true, protocols: ['http', 'https'] })
  url!: string;
}
