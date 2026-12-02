import { BadRequestException } from '@nestjs/common';
import { SortOrder } from '@vewport/shared-types';

export type KeysetValue = string | number;

export interface KeysetCursor<TSortBy extends string> {
  sortBy: TSortBy;
  sortOrder: SortOrder;
  value: KeysetValue;
  id: string;
}

/** Encode a cursor without exposing database column names or SQL fragments. */
export function encodeKeysetCursor<TSortBy extends string>(
  cursor: KeysetCursor<TSortBy>,
): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

/**
 * Decode a cursor and accept the old createdAt/id shape as the default sort.
 * A cursor is client input: malformed values must become 400s before they
 * reach a query builder or a database driver.
 */
export function decodeKeysetCursor<TSortBy extends string>(
  raw: string,
  fields: readonly TSortBy[],
  defaultSortBy: TSortBy,
  defaultSortOrder: SortOrder,
): KeysetCursor<TSortBy> {
  try {
    const json = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as unknown;
    if (typeof parsed !== 'object' || parsed === null) {
      throw new Error('cursor is not an object');
    }
    const value = parsed as Record<string, unknown>;
    const id = value.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error('cursor id is missing');
    }

    // Cursors issued before server-side sorting only carried createdAt + id.
    if (value.sortBy === undefined && typeof value.createdAt === 'string') {
      if (Number.isNaN(Date.parse(value.createdAt))) {
        throw new Error('legacy cursor date is invalid');
      }
      return {
        sortBy: defaultSortBy,
        sortOrder: defaultSortOrder,
        value: value.createdAt,
        id,
      };
    }

    const sortBy = value.sortBy;
    const sortOrder = value.sortOrder;
    const cursorValue = value.value;
    if (
      typeof sortBy !== 'string' ||
      !fields.includes(sortBy as TSortBy) ||
      (sortOrder !== SortOrder.ASC && sortOrder !== SortOrder.DESC) ||
      (typeof cursorValue !== 'string' && typeof cursorValue !== 'number') ||
      (typeof cursorValue === 'number' && !Number.isFinite(cursorValue))
    ) {
      throw new Error('cursor fields are invalid');
    }
    return {
      sortBy: sortBy as TSortBy,
      sortOrder,
      value: cursorValue,
      id,
    };
  } catch {
    throw new BadRequestException('Invalid pagination cursor');
  }
}
