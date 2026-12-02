import { PartialType } from '@nestjs/swagger';
import { CreateSiteDto } from './create-site.dto';

/** All site fields are optional on update; at least one must be present
 *  (enforced in the controller). */
export class UpdateSiteDto extends PartialType(CreateSiteDto) {}
