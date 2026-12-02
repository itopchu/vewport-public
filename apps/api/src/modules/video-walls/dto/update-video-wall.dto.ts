import { PartialType } from '@nestjs/swagger';
import type { UpdateVideoWallRequest } from '@vewport/shared-types';
import { CreateVideoWallDto } from './create-video-wall.dto';

/**
 * Request body for `PATCH /v1/video-walls/:id`.
 *
 * A `PartialType` of {@link CreateVideoWallDto}: every field is optional and
 * keeps its `class-validator` + Swagger metadata. Only the fields present
 * on the request are changed. The `zones` / `elements` arrays, when
 * supplied, replace the persisted collection wholesale — they are JSONB
 * columns written as a unit, not patched element-by-element.
 */
export class UpdateVideoWallDto
  extends PartialType(CreateVideoWallDto)
  implements UpdateVideoWallRequest {}
