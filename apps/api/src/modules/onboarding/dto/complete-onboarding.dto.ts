import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import {
  OnboardingGoal,
  OnboardingScreenScale,
  OnboardingUseCase,
  type OnboardingContentSource,
} from '@vewport/shared-types';

/** Allowed values for the optional content-source choice (final welcome step). */
const CONTENT_SOURCE_VALUES: readonly OnboardingContentSource[] = [
  'samples',
  'own_guided',
  'both',
  'none',
];

/** The welcome answers. */
export class OnboardingProfileDto {
  @ApiProperty({ description: 'What the org primarily runs', enum: OnboardingUseCase })
  @IsEnum(OnboardingUseCase)
  useCase!: OnboardingUseCase;

  @ApiProperty({
    description:
      'The primary job the screens do (the first goal picked on the multi-select step)',
    enum: OnboardingGoal,
  })
  @IsEnum(OnboardingGoal)
  goal!: OnboardingGoal;

  @ApiPropertyOptional({
    description:
      'Every job the owner picked on the multi-select goal step, in pick order. Optional + additive: absent means the single `goal` is the whole answer.',
    enum: OnboardingGoal,
    isArray: true,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsEnum(OnboardingGoal, { each: true })
  goals?: OnboardingGoal[];

  @ApiProperty({ description: 'Rough fleet size', enum: OnboardingScreenScale })
  @IsEnum(OnboardingScreenScale)
  screenScale!: OnboardingScreenScale;

  @ApiPropertyOptional({
    description:
      'The content-source path the owner chose on the final welcome step (seed samples, build with guidance, or both). Persisted on the jsonb profile for Growth segmentation.',
    enum: CONTENT_SOURCE_VALUES,
  })
  @IsOptional()
  @IsIn(CONTENT_SOURCE_VALUES)
  contentSource?: OnboardingContentSource;
}

/** Body for `POST /v1/onboarding/complete`. */
export class CompleteOnboardingDto {
  @ApiProperty({ description: 'The three welcome answers', type: OnboardingProfileDto })
  @ValidateNested()
  @Type(() => OnboardingProfileDto)
  profile!: OnboardingProfileDto;

  @ApiProperty({
    description:
      'When true, seed a tailored, plan-capped sample workspace (designs → playlist → screen). When false, just record the answers and finish.',
    example: true,
  })
  @IsBoolean()
  seedSamples!: boolean;
}
