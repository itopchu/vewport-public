import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { WidgetPlugin } from '@vewport/shared-types';

const fixture = vi.hoisted(() => ({ state: { activeOrgId: 'org-1', accessToken: 'fixture-1' }, plugins: [] as WidgetPlugin[] }));
vi.mock('@/stores/authStore', () => ({
  useAuthStore: Object.assign((selector: (state: typeof fixture.state) => unknown) => selector(fixture.state), { getState: () => fixture.state }),
}));
vi.mock('@/hooks/useWidgetPlugins', () => ({ useActiveWidgetPlugins: () => ({ data: fixture.plugins }) }));
vi.mock('@/lib/env', () => ({ env: { apiBaseUrl: 'https://api.fixture.invalid/v1' } }));
import { usePreviewWidgetOptions } from '../usePreviewWidgetOptions';

function plugin(orgId: string, status: WidgetPlugin['status'] = 'active'): WidgetPlugin {
  return { id: 'plugin-' + orgId, organizationId: orgId, name: 'Fixture', slug: 'fixture', version: '1.0.0', status,
    manifest: { apiVersion: 1, id: 'fixture', name: 'Fixture', version: '1.0.0', entry: 'index.html', mode: 'sandboxed', size: { w: 300, h: 200 }, configSchema: [] },
    bundleUrl: 'https://cdn.fixture.invalid/' + orgId, size: { w: 300, h: 200 }, mode: 'sandboxed', dataNeeds: [], createdAt: '2026-11-01', updatedAt: '2026-11-01' };
}
afterEach(() => { fixture.state = { activeOrgId: 'org-1', accessToken: 'fixture-1' }; fixture.plugins = []; });
describe('usePreviewWidgetOptions', () => {
  it('projects only active current-workspace plugins with an explicit catalogue', () => {
    fixture.plugins = [plugin('org-1'), plugin('org-2'), { ...plugin('org-1', 'disabled'), id: 'disabled' }];
    const { result } = renderHook(() => usePreviewWidgetOptions());
    expect(result.current.orgWidgetPlugins).toEqual([{ id: 'plugin-org-1', slug: 'fixture', version: '1.0.0', entryUrl: 'https://cdn.fixture.invalid/org-1', mode: 'sandboxed', size: { w: 300, h: 200 }, dataNeeds: [], deliveryProfile: undefined }]);
    expect(result.current.getAuthHeaders?.()).toEqual({ Authorization: 'Bearer fixture-1', 'X-Org-Id': 'org-1' });
  });
  it('uses refreshed auth for the same workspace and refuses authority after a switch before rerender', () => {
    fixture.plugins = [plugin('org-1')];
    const { result, rerender } = renderHook(() => usePreviewWidgetOptions());
    const previous = result.current;
    fixture.state.accessToken = 'fixture-refreshed';
    expect(previous.getAuthHeaders?.().Authorization).toBe('Bearer fixture-refreshed');
    fixture.state = { activeOrgId: 'org-2', accessToken: 'fixture-other' };
    expect(previous.getAuthHeaders?.()).toEqual({});
    rerender();
    expect(result.current.orgWidgetPlugins).toEqual([]);
    fixture.plugins = [plugin('org-2')]; rerender();
    expect(result.current.orgWidgetPlugins?.[0]?.id).toBe('plugin-org-2');
  });
});
