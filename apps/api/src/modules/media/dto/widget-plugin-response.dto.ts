import { ApiProperty } from '@nestjs/swagger';
import type {
  WidgetPlugin,
  WidgetPluginDataKind,
  WidgetPluginManifest,
  WidgetPluginMode,
  WidgetPluginStatus,
} from '@vewport/shared-types';

/**
 * Swagger shape of a {@link WidgetPlugin} returned by `/v1/widget-plugins`
 * (ADR 183). The service builds plain {@link WidgetPlugin} objects; this class
 * exists so the OpenAPI doc types the response.
 */
export class WidgetPluginResponseDto implements WidgetPlugin {
  @ApiProperty({ description: 'Plugin UUID.' })
  id!: string;

  @ApiProperty({ description: 'Owning organization UUID.' })
  organizationId!: string;

  @ApiProperty({ description: 'Display name.' })
  name!: string;

  @ApiProperty({ description: 'URL-safe slug derived from the manifest id.' })
  slug!: string;

  @ApiProperty({ description: 'Plugin version string.' })
  version!: string;

  @ApiProperty({ description: 'Lifecycle status.', enum: ['draft', 'active', 'disabled'] })
  status!: WidgetPluginStatus;

  @ApiProperty({ description: 'The validated manifest.', type: 'object', additionalProperties: true })
  manifest!: WidgetPluginManifest;

  @ApiProperty({
    description:
      'Entry HTML token-gateway URL (the iframe src). Empty for a bundle-less declarative plugin.',
  })
  bundleUrl!: string;

  @ApiProperty({ description: 'Natural pixel size.', type: 'object', additionalProperties: true })
  size!: { w: number; h: number };

  @ApiProperty({ description: 'Render mode.', enum: ['sandboxed', 'declarative'] })
  mode!: WidgetPluginMode;

  @ApiProperty({ description: 'Live-data kinds the host must proxy.', type: [String] })
  dataNeeds!: WidgetPluginDataKind[];

  @ApiProperty({ description: 'ISO creation timestamp.' })
  createdAt!: string;

  @ApiProperty({ description: 'ISO last-update timestamp.' })
  updatedAt!: string;
}
