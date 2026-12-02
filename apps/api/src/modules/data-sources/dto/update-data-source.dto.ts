import { PartialType } from '@nestjs/swagger';
import { CreateDataSourceDto } from './create-data-source.dto';

/**
 * Body for `PATCH /v1/data-sources/:id`. All fields optional. Secret semantics:
 * omit ⇒ keep the stored secret, `''` ⇒ clear it, a non-empty value ⇒ replace.
 */
export class UpdateDataSourceDto extends PartialType(CreateDataSourceDto) {}
