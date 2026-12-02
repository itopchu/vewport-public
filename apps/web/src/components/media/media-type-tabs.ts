import { MediaType } from '@vewport/shared-types';

export type TypeTab = 'all' | MediaType.IMAGE | MediaType.VIDEO | MediaType.AUDIO;

interface TypeTabSpec {
  readonly id: TypeTab;
  readonly labelKey: 'all' | 'image' | 'video' | 'audio';
}

export const TYPE_TABS: ReadonlyArray<TypeTabSpec> = [
  { id: 'all', labelKey: 'all' },
  { id: MediaType.IMAGE, labelKey: 'image' },
  { id: MediaType.VIDEO, labelKey: 'video' },
  { id: MediaType.AUDIO, labelKey: 'audio' },
];

