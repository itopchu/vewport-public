import { beforeEach, describe, expect, it } from 'vitest';
import type { EditorEntityUpdate } from '@vewport/shared-types';
import {
  editorEntityKey,
  useEditorPresenceStore,
} from '../editorPresenceStore';

function makeUpdate(overrides: Partial<EditorEntityUpdate> = {}): EditorEntityUpdate {
  return {
    kind: overrides.kind ?? 'design',
    id: overrides.id ?? 'design-1',
    actor: overrides.actor ?? { userId: 'user-1', name: 'Alice' },
    at: overrides.at ?? '2026-05-30T12:00:00.000Z',
  };
}

describe('editorPresenceStore', () => {
  beforeEach(() => {
    useEditorPresenceStore.getState().clearAll();
  });

  it('keys by kind:id', () => {
    expect(editorEntityKey('design', 'abc')).toBe('design:abc');
    expect(editorEntityKey('composition', 'xyz')).toBe('composition:xyz');
  });

  it('stores and reads the latest update', () => {
    const u = makeUpdate();
    useEditorPresenceStore.getState().applyUpdate(u);
    expect(useEditorPresenceStore.getState().getUpdate('design', 'design-1')).toEqual(u);
  });

  it('returns null for an unknown entity', () => {
    expect(useEditorPresenceStore.getState().getUpdate('media', 'nope')).toBeNull();
  });

  it('replaces with a strictly-newer update', () => {
    const store = useEditorPresenceStore.getState();
    const older = makeUpdate({ at: '2026-05-30T12:00:00.000Z' });
    const newer = makeUpdate({ at: '2026-05-30T12:00:05.000Z', actor: { userId: 'u2', name: 'Bob' } });
    store.applyUpdate(older);
    store.applyUpdate(newer);
    expect(useEditorPresenceStore.getState().getUpdate('design', 'design-1')).toEqual(newer);
  });

  it('ignores an older or equal-timestamp update (out-of-order / reconnect replay)', () => {
    const store = useEditorPresenceStore.getState();
    const newer = makeUpdate({ at: '2026-05-30T12:00:05.000Z' });
    const older = makeUpdate({ at: '2026-05-30T12:00:00.000Z', actor: { userId: 'u9', name: 'Late' } });
    const equal = makeUpdate({ at: '2026-05-30T12:00:05.000Z', actor: { userId: 'u9', name: 'Dup' } });
    store.applyUpdate(newer);
    store.applyUpdate(older);
    store.applyUpdate(equal);
    expect(useEditorPresenceStore.getState().getUpdate('design', 'design-1')).toEqual(newer);
  });

  it('tracks distinct entities independently', () => {
    const store = useEditorPresenceStore.getState();
    const a = makeUpdate({ kind: 'design', id: 'd1' });
    const b = makeUpdate({ kind: 'composition', id: 'c1' });
    store.applyUpdate(a);
    store.applyUpdate(b);
    expect(useEditorPresenceStore.getState().getUpdate('design', 'd1')).toEqual(a);
    expect(useEditorPresenceStore.getState().getUpdate('composition', 'c1')).toEqual(b);
  });

  it('clearAll wipes the map', () => {
    const store = useEditorPresenceStore.getState();
    store.applyUpdate(makeUpdate());
    store.clearAll();
    expect(useEditorPresenceStore.getState().getUpdate('design', 'design-1')).toBeNull();
  });
});
