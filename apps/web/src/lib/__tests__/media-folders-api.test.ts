import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaFolder } from '@vewport/shared-types';

// media-folders-api imports apiGet/apiPost/apiPatch/apiDelete from ./api-client.
// Mock the whole module so listFolders' envelope handling can be exercised
// without a network/auth stack.
vi.mock('../api-client', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
}));

import { apiGet } from '../api-client';
import {
  buildFolderTree,
  folderAncestry,
  listFolders,
} from '../media-folders-api';

const apiGetMock = apiGet as unknown as ReturnType<typeof vi.fn>;

function folder(id: string, name: string, parentId: string | null): MediaFolder {
  return {
    id,
    organizationId: 'org-1',
    parentId,
    name,
    createdAt: '2026-06-19T00:00:00.000Z',
    updatedAt: '2026-06-19T00:00:00.000Z',
  } as MediaFolder;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('listFolders envelope handling', () => {
  // Regression: the controller wraps the payload as { success, data: { data, tree } },
  // so apiGet unwraps to an OBJECT, not an array. Feeding that straight to
  // buildFolderTree threw "folders is not iterable" and white-screened the page.
  it('extracts the flat array from a { data, tree } payload', async () => {
    apiGetMock.mockResolvedValue({
      data: [folder('a', 'Alpha', null)],
      tree: [],
    });
    const result = await listFolders();
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(1);
    expect(result[0]!.name).toBe('Alpha');
  });

  it('accepts a bare flat array (post-#21 wire contract)', async () => {
    apiGetMock.mockResolvedValue([folder('a', 'Alpha', null)]);
    const result = await listFolders();
    expect(result).toHaveLength(1);
  });

  it('degrades to [] on an unexpected payload shape', async () => {
    apiGetMock.mockResolvedValue(null);
    expect(await listFolders()).toEqual([]);
    apiGetMock.mockResolvedValue({ unexpected: true });
    expect(await listFolders()).toEqual([]);
  });
});

describe('buildFolderTree', () => {
  it('nests children under parents and roots top-level folders', () => {
    const tree = buildFolderTree([
      folder('root', 'Zeta', null),
      folder('child', 'Child', 'root'),
      folder('root2', 'Alpha', null),
    ]);
    // Roots sorted case-insensitively by name: Alpha before Zeta.
    expect(tree.map((n) => n.name)).toEqual(['Alpha', 'Zeta']);
    const zeta = tree.find((n) => n.id === 'root')!;
    expect(zeta.children.map((c) => c.id)).toEqual(['child']);
  });

  it('treats a node with a missing parent as a root (never vanishes)', () => {
    const tree = buildFolderTree([folder('orphan', 'Orphan', 'ghost')]);
    expect(tree.map((n) => n.id)).toEqual(['orphan']);
  });

  it('does not throw on a non-array (contract drift → empty tree)', () => {
    // The exact failure mode that crashed the Media page.
    expect(buildFolderTree(undefined as unknown as MediaFolder[])).toEqual([]);
    expect(buildFolderTree({} as unknown as MediaFolder[])).toEqual([]);
  });
});

describe('folderAncestry', () => {
  const folders = [
    folder('a', 'A', null),
    folder('b', 'B', 'a'),
    folder('c', 'C', 'b'),
  ];

  it('returns the root → … → folder chain', () => {
    expect(folderAncestry(folders, 'c').map((f) => f.id)).toEqual(['a', 'b', 'c']);
  });

  it('returns [] for the root scope', () => {
    expect(folderAncestry(folders, null)).toEqual([]);
  });

  it('is cycle-safe and non-array-safe', () => {
    const cyclic = [folder('x', 'X', 'y'), folder('y', 'Y', 'x')];
    // Capped walk must terminate rather than loop forever.
    expect(folderAncestry(cyclic, 'x').length).toBeLessThanOrEqual(3);
    expect(folderAncestry(undefined as unknown as MediaFolder[], 'x')).toEqual([]);
  });
});
