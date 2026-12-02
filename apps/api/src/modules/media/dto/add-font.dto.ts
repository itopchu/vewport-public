import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

/**
 * Body of `POST /v1/fonts` (multipart) — the `family` field that names the
 * uploaded brand font. The binary `file` part is handled by the
 * `FileInterceptor`, not this DTO. ADR 179.
 */
export class AddFontDto {
  @ApiProperty({
    description:
      'The CSS/display family name for this font (what a text element persists ' +
      'as its fontFamily and what the FontFace is registered under). 1–128 chars; ' +
      'no CSS-hostile characters so it is safe to interpolate into a font-family ' +
      'stack and a FontFace name.',
    example: 'Acme Brand Sans',
    minLength: 1,
    maxLength: 128,
  })
  @IsString()
  @Length(1, 128)
  // Disallow quotes / semicolons / braces / angle brackets so the value can be
  // interpolated into a CSS font-family stack and a FontFace() name without
  // injection. Letters, digits, spaces, and common name punctuation only.
  @Matches(/^[\p{L}\p{N} _.-]+$/u, {
    message:
      'family may contain only letters, numbers, spaces, and _ . - characters',
  })
  family!: string;
}
