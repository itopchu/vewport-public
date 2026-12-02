import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PaginatedResult, Screen } from '@vewport/shared-types';

// Mock the network layer; we only exercise the paging-walk logic in
// `listAllScreens` (page 1, then the remaining pages in parallel, concatenated
// in order).
vi.mock('../api-client', () => ({
  apiGet: vi.fn(),
  apiGetPaginated: vi.fn(),
  apiDelete: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
  apiPostVoid: vi.fn(),
  apiPut: vi.fn(),
}));

import { apiGetPaginated } from '../api-client';
import { listAllScreens, getScreenStats } from '../screens-api';

const mockPaginated = vi.mocked(apiGetPaginated);

function makePage(
  ids: string[],
  page: number,
  totalPages: number,
  total: number,
): PaginatedResult<Screen> {
  return {
    data: ids.map((id) => ({ id, name: id }) as unknown as Screen),
    meta: { page, pageSize: 100, total, totalPages },
  };
}

describe('listAllScreens — paginated full-list walk', () => {
  beforeEach(() => {
    mockPaginated.mockReset();
  });

  it('returns the single page without extra requests when there is only one page', async () => {
    mockPaginated.mockResolvedValueOnce(makePage(['a', 'b'], 1, 1, 2));

    const result = await listAllScreens();

    expect(result.map((s) => s.id)).toEqual(['a', 'b']);
    expect(mockPaginated).toHaveBeenCalledTimes(1);
  });

  it('walks every page and concatenates rows in page order', async () => {
    // 3 pages of a 250-screen fleet (the silent-20-cap regression would have
    // returned only the first page).
    mockPaginated
      .mockResolvedValueOnce(makePage(['p1a', 'p1b'], 1, 3, 250))
      .mockResolvedValueOnce(makePage(['p2a', 'p2b'], 2, 3, 250))
      .mockResolvedValueOnce(makePage(['p3a'], 3, 3, 250));

    const result = await listAllScreens();

    expect(result.map((s) => s.id)).toEqual(['p1a', 'p1b', 'p2a', 'p2b', 'p3a']);
    expect(mockPaginated).toHaveBeenCalledTimes(3);
    // Page 1 first; pages 2..N requested with the right page params.
    expect(mockPaginated).toHaveBeenNthCalledWith(
      1,
      '/screens',
      { query: expect.objectContaining({ page: 1, pageSize: 100 }) },
    );
    expect(mockPaginated).toHaveBeenNthCalledWith(
      2,
      '/screens',
      { query: expect.objectContaining({ page: 2, pageSize: 100 }) },
    );
    expect(mockPaginated).toHaveBeenNthCalledWith(
      3,
      '/screens',
      { query: expect.objectContaining({ page: 3, pageSize: 100 }) },
    );
  });
});

describe('getScreenStats', () => {
  it('GETs the fleet-wide stats endpoint (no query — the tally is org-wide)', async () => {
    const apiClient = await import('../api-client');
    const mockGet = vi.mocked(apiClient.apiGet);
    mockGet.mockResolvedValueOnce({
      total: 5,
      online: 3,
      offline: 1,
      pairing: 1,
      error: 0,
      attention: 0,
    });

    await getScreenStats();

    expect(mockGet).toHaveBeenCalledWith('/screens/stats');
  });
});
