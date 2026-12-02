import { PartialType } from '@nestjs/swagger';
import { CreateKioskAppDto } from './create-kiosk-app.dto';

/**
 * Body for `PATCH /v1/kiosk/apps/:id`. Every field of {@link CreateKioskAppDto}
 * is optional; only the provided fields are updated. Source-specific shape
 * requirements are re-validated server-side against the merged result.
 */
export class UpdateKioskAppDto extends PartialType(CreateKioskAppDto) {}
