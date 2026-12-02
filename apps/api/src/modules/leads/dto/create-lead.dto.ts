import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Length,
  MaxLength,
} from 'class-validator';

/**
 * Allowed values for the contact-form `topic` selector. Kept narrow so the
 * Zoho `Lead_Source` we synthesise from it ("Website / sales", …) stays
 * predictable for CRM routing rules.
 */
export const LEAD_TOPICS = ['sales', 'support', 'security', 'other'] as const;
export type LeadTopic = (typeof LEAD_TOPICS)[number];

/**
 * Public contact-form payload for `POST /v1/leads`.
 *
 * Unauthenticated and throttled — anyone on the marketing site can submit it,
 * so every field is length-bounded to keep a hostile payload small.
 */
export class CreateLeadDto {
  @ApiProperty({
    description: 'Full name of the person making contact.',
    example: 'Ada Lovelace',
    minLength: 1,
    maxLength: 120,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 120)
  name: string;

  @ApiProperty({
    description: 'Reply-to email address.',
    example: 'ada@example.com',
    minLength: 3,
    maxLength: 160,
  })
  @IsEmail()
  @Length(3, 160)
  email: string;

  @ApiPropertyOptional({
    description: 'Company / organisation name, if provided.',
    example: 'Analytical Engines Ltd',
    maxLength: 160,
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  company?: string;

  @ApiPropertyOptional({
    description: 'Which team the enquiry is for; drives CRM routing.',
    enum: LEAD_TOPICS,
    example: 'sales',
  })
  @IsOptional()
  @IsIn(LEAD_TOPICS)
  topic?: LeadTopic;

  @ApiProperty({
    description: 'Free-text message body.',
    example: 'We run 40 screens across 6 stores and want a demo.',
    minLength: 1,
    maxLength: 2000,
  })
  @IsString()
  @IsNotEmpty()
  @Length(1, 2000)
  message: string;

  /**
   * Honeypot field. The marketing form renders this as a visually hidden input
   * that real users never see or fill in, so a non-empty value is almost
   * certainly a bot auto-filling every field. The service silently DROPS any
   * submission where this is non-empty (still returning 200).
   *
   * It is intentionally NOT rejected by validation: a 400 would tell the bot
   * exactly which field tripped the trap. We accept the request, validate it
   * like any other, and discard it server-side instead.
   */
  @ApiPropertyOptional({
    description:
      'Anti-spam honeypot. Must be left blank; real users never see this field. Submissions with a value are silently ignored.',
    example: '',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
