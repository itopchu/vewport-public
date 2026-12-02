import type {
  MediaAsset,
  MediaFolder,
  MediaFolderListResponse,
  MediaFolderTreeNode,
} from '@vewport/shared-types';
import { apiDelete, apiGet, apiPatch, apiPost } from './api-client';

/**
 * Media-folders client (RFC §9 / §10). Thin typed wrappers over the Phase-2
 * folders API, alongside the existing media client (`media-api.ts`). All
 * return the `{ success, data }` envelope, which {@link apiGet} / {@link apiPost}
 * / {@link apiPatch} unwrap to `data`.
 *
 * `GET /v1/media/folders` returns both the flat `data` array AND an assembled
 * `tree` sibling. The shared {@link apiGet} unwrapper normalises every response
 * down to `data`, so the `tree` sibling is dropped on the wire — but the flat
 * list is authoritative (RFC §5: "a consumer that prefers to assemble
 * client-side still can"), so we fetch the flat array and assemble the forest
 * with {@link buildFolderTree}. This keeps a single, well-tested fetch path.
 */

/** Body for `POST /v1/media/folders`. */
export interface CreateFolderInput {
  name: string;
  /** Parent folder id, or `null`/omitted to create at the org root. */
  parentId?: string | null;
}

/** Body for `PATCH /v1/media/folders/:id` (rename and/or reparent). */
export interface UpdateFolderInput {
  name?: string;
  /** New parent; `null` reparents to the org root. Omit to leave unchanged. */
  parentId?: string | null;
}

/**
 * List every folder in the active org (flat).
 *
 * `GET /v1/media/folders` returns `{ data: MediaFolder[], tree }` as its
 * envelope payload; the shared {@link apiGet} unwraps the outer
 * `{ success, data }` to that inner object, so the authoritative flat list is at
 * `.data`. We assemble the tree client-side ({@link buildFolderTree}), so we
 * only need the flat array. Tolerate a bare array too, in case the API contract
 * is ever flattened — a shape surprise must not crash the whole Media page.
 */
export async function listFolders(): Promise<MediaFolder[]> {
  const payload = await apiGet<MediaFolderListResponse | MediaFolder[]>(
    '/media/folders',
  );
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload?.data) ? payload.data : [];
}

/** Create a folder. 409 on a sibling-name clash; surfaced via {@link ApiError}. */
export async function createFolder(input: CreateFolderInput): Promise<MediaFolder> {
  return apiPost<MediaFolder>('/media/folders', input);
}

/**
 * Rename and/or reparent a folder. 409 on a sibling-name clash at the
 * destination; 400 when the reparent would create a cycle — both surface as an
 * {@link ApiError} the caller inspects via `.status`.
 */
export async function updateFolder(
  id: string,
  input: UpdateFolderInput,
): Promise<MediaFolder> {
  return apiPatch<MediaFolder>(`/media/folders/${id}`, input);
}

/**
 * Delete a folder. Content is never deleted — child file-entries are orphaned
 * to the org root and any child folders are reparented (server policy). 409 on
 * a child-folder name clash when reparenting.
 */
export async function deleteFolder(id: string): Promise<void> {
  await apiDelete(`/media/folders/${id}`);
}

/**
 * Move a file-entry into a folder (`folderId: null` ⇒ org root). On a name
 * collision at the destination the server auto-suffixes (`logo.png` →
 * `logo (2).png`); read `fileName` off the returned asset to surface the
 * applied name.
 */
export async function moveMedia(
  id: string,
  folderId: string | null,
): Promise<MediaAsset> {
  return apiPatch<MediaAsset>(`/media/${id}/move`, { folderId });
}

/**
 * Assemble a flat folder list into the nested forest the sidebar renders.
 * Roots are folders whose `parentId === null` (or whose parent is missing —
 * a defensively-orphaned node still appears at root rather than vanishing).
 * Siblings are ordered by name (locale-aware, case-insensitive) so the tree
 * is stable across renders regardless of server order.
 */
export function buildFolderTree(folders: MediaFolder[]): MediaFolderTreeNode[] {
  // Defensive: a non-array payload (contract drift) must degrade to an empty
  // tree, never throw "folders is not iterable" and white-screen the page.
  const list = Array.isArray(folders) ? folders : [];
  const byId = new Map<string, MediaFolderTreeNode>();
  for (const folder of list) {
    byId.set(folder.id, { ...folder, children: [] });
  }

  const roots: MediaFolderTreeNode[] = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (nodes: MediaFolderTreeNode[]): void => {
    nodes.sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    for (const n of nodes) sortNodes(n.children);
  };
  sortNodes(roots);

  return roots;
}

/**
 * Resolve the root → … → folder chain for `folderId` from the flat list, so the
 * breadcrumb can render ancestors. Returns `[]` for the root scope (no folder).
 * Guards against a malformed cycle by capping the walk at the folder count.
 */
export function folderAncestry(
  folders: MediaFolder[],
  folderId: string | null,
): MediaFolder[] {
  if (!folderId) return [];
  const list = Array.isArray(folders) ? folders : [];
  const byId = new Map(list.map((f) => [f.id, f]));
  const chain: MediaFolder[] = [];
  let current = byId.get(folderId);
  let guard = list.length + 1;
  while (current && guard-- > 0) {
    chain.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}
