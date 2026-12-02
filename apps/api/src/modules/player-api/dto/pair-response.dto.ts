import { ApiProperty } from '@nestjs/swagger';
import { PlayerConfigDto, ScreenResponseForPlayerDto } from './player-config.dto';

export class PairResponseDto {
  @ApiProperty({ type: ScreenResponseForPlayerDto })
  screen!: ScreenResponseForPlayerDto;

  @ApiProperty({
    description:
      'Opaque bearer token for the screen. Store on device; include as "Authorization: Bearer <token>" on subsequent player calls.',
  })
  token!: string;

  @ApiProperty({ type: PlayerConfigDto })
  config!: PlayerConfigDto;
}
