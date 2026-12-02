'use client';

import type { DesignEngine } from '@vewport/design-engine';
import { ElementType } from '@vewport/shared-types';
import { SharedPropertiesSection } from './SharedPropertiesSection';
import { TextPropertiesSection } from './TextPropertiesSection';
import { ImagePropertiesSection } from './ImagePropertiesSection';
import { VideoPropertiesSection } from './VideoPropertiesSection';
import { ShapePropertiesSection } from './ShapePropertiesSection';
import {
  WidgetPropertiesSection,
  isWidgetElementType,
} from './WidgetPropertiesSection';
import { WidgetPluginPropertiesSection } from './WidgetPluginPropertiesSection';
import { readEngineData } from './element-data';

interface PropertiesFormProps {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

export function PropertiesForm({
  engine,
  id,
  fabricObject,
}: PropertiesFormProps): JSX.Element {
  const data = readEngineData(fabricObject);
  const type = data?.elementType;

  return (
    <div>
      <SharedPropertiesSection
        engine={engine}
        id={id}
        fabricObject={fabricObject}
      />
      {type === ElementType.TEXT && (
        <TextPropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
        />
      )}
      {type === ElementType.IMAGE && (
        <ImagePropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
        />
      )}
      {type === ElementType.VIDEO && (
        <VideoPropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
        />
      )}
      {type === ElementType.SHAPE && (
        <ShapePropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
        />
      )}
      {isWidgetElementType(type) && type && (
        <WidgetPropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
          elementType={type}
        />
      )}
      {type === ElementType.WIDGET_PLUGIN && (
        <WidgetPluginPropertiesSection
          engine={engine}
          id={id}
          fabricObject={fabricObject}
        />
      )}
    </div>
  );
}
