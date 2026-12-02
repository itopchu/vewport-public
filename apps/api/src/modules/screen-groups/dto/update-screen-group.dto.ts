import { PartialType } from '@nestjs/swagger';
import { CreateScreenGroupDto } from './create-screen-group.dto';

export class UpdateScreenGroupDto extends PartialType(CreateScreenGroupDto) {}
