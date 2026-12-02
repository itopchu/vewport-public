import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsEmail, IsString } from 'class-validator';
import type { EmailNotificationChannel } from '@vewport/shared-types';

/**
 * A single delivery channel for a notification rule.
 *
 * EMAIL-only in this subset — `type` is fixed to `'email'` and
 * validated as such so a malformed `{ type: 'webhook' }` is rejected
 * with a clear 400 rather than silently ignored. The class is shaped as
 * a discriminated member so a webhook variant can be added later.
 */
export class NotificationChannelDto implements EmailNotificationChannel {
  @ApiProperty({
    description:
      'Channel type. Email is the only supported type in this release.',
    enum: ['email'],
    example: 'email',
  })
  @Equals('email', {
    message: 'Only the "email" channel type is supported',
  })
  type!: 'email';

  @ApiProperty({
    description: 'Destination email address the alert is sent to.',
    example: 'ops@example.com',
    format: 'email',
  })
  @IsString()
  @IsEmail({}, { message: 'channels.address must be a valid email address' })
  address!: string;
}
