import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { OrgRole, type WidgetPluginDeliveryProfile } from '@vewport/shared-types';

/**
 * RTL coverage for the ADR 183 "Widget plugins" settings card: it lists the
 * org's installed plugins, uploads a bundle, and gates management to ADMIN+
 * (stricter than the fonts card's EDITOR+, matching the API RolesGuard).
 */

// --- auth store: mutable role fixture -----------------------------------
interface MockAuthOrg {
  id: string;
  role: OrgRole;
}
interface MockAuthState {
  activeOrgId: string | null;
  organizations: MockAuthOrg[];
}
const mockAuthState: MockAuthState = {
  activeOrgId: 'org-1',
  organizations: [{ id: 'org-1', role: OrgRole.OWNER }],
};
vi.mock('@/stores/authStore', () => ({
  useAuthStore: <T,>(selector: (s: MockAuthState) => T): T =>
    selector(mockAuthState),
}));

// --- widget-plugins data layer ------------------------------------------
interface MockPlugin {
  id: string;
  name: string;
  version: string;
  status: 'active' | 'disabled' | 'draft';
  mode: 'sandboxed' | 'declarative';
  deliveryProfile?: WidgetPluginDeliveryProfile;
}
const pluginsFixture: {
  data: MockPlugin[];
  isLoading: boolean;
  isError: boolean;
} = { data: [], isLoading: false, isError: false };
const uploadMutateAsync = vi.fn();
const updateMutateAsync = vi.fn();
const deleteMutateAsync = vi.fn();
vi.mock('@/hooks/useWidgetPlugins', () => ({
  useWidgetPlugins: () => pluginsFixture,
  useUploadWidgetPlugin: () => ({
    mutateAsync: uploadMutateAsync,
    isPending: false,
  }),
  useUpdateWidgetPlugin: () => ({
    mutateAsync: updateMutateAsync,
    isPending: false,
  }),
  useDeleteWidgetPlugin: () => ({
    mutateAsync: deleteMutateAsync,
    isPending: false,
  }),
}));

vi.mock('@/lib/widget-plugins-api', () => ({
  WIDGET_PLUGIN_ACCEPT: '.zip',
}));

// Confirm dialog: auto-approve so delete flows reach the mutation.
vi.mock('@/components/shared/confirm-dialog', () => ({
  useConfirm: () => ({
    confirm: () => Promise.resolve(true),
    confirmElement: null,
  }),
}));

vi.mock('@/lib/notify', () => ({ notify: { success: vi.fn(), error: vi.fn() } }));

// next-intl: echo `${ns}.${key}` with {var} interpolation.
vi.mock('next-intl', () => ({
  useTranslations:
    (ns: string) =>
    (key: string, vars?: Record<string, string | number>): string => {
      const template = `${ns}.${key}`;
      if (!vars) return template;
      return `${template} ${JSON.stringify(vars)}`;
    },
}));

// eslint-disable-next-line import/first
import { WidgetPluginsCard } from '../WidgetPluginsCard';

function setRole(role: OrgRole): void {
  mockAuthState.organizations = [{ id: 'org-1', role }];
}

describe('WidgetPluginsCard', () => {
  it('explains legacy reimport, opens the existing file picker and refuses enable-only recovery', () => {
    pluginsFixture.data = [{ id: 'legacy', name: 'Legacy', version: '1.0.0', status: 'disabled', mode: 'sandboxed', deliveryProfile: 'reinstall-required' }];
    const { getByTestId, getByText } = render(<WidgetPluginsCard />);
    expect(getByText('settings.widgetPlugins.reinstallRequired')).toBeTruthy();
    expect((getByTestId('widget-plugin-toggle-legacy') as HTMLButtonElement).disabled).toBe(true);
    const click = vi.spyOn(getByTestId('widget-plugin-file-input'), 'click');
    fireEvent.click(getByTestId('widget-plugin-reimport-legacy'));
    expect(click).toHaveBeenCalledTimes(1);
    expect(uploadMutateAsync).not.toHaveBeenCalled();
  });
  beforeEach(() => {
    mockAuthState.activeOrgId = 'org-1';
    setRole(OrgRole.OWNER);
    pluginsFixture.data = [];
    pluginsFixture.isLoading = false;
    pluginsFixture.isError = false;
    uploadMutateAsync.mockReset();
    uploadMutateAsync.mockResolvedValue({});
    updateMutateAsync.mockReset();
    updateMutateAsync.mockResolvedValue({});
    deleteMutateAsync.mockReset();
    deleteMutateAsync.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('lists installed plugins with version, status and mode badges', () => {
    pluginsFixture.data = [
      {
        id: 'p1',
        name: 'Live Scores',
        version: '1.2.0',
        status: 'active',
        mode: 'sandboxed',
      },
    ];
    const { getByTestId, getByText } = render(<WidgetPluginsCard />);
    expect(getByTestId('widget-plugin-list')).toBeTruthy();
    expect(getByText('Live Scores')).toBeTruthy();
    expect(getByTestId('widget-plugin-toggle-p1')).toBeTruthy();
    expect(getByTestId('widget-plugin-delete-p1')).toBeTruthy();
  });

  it('uploads a .zip bundle: picking a file then Install calls the mutation', async () => {
    const { getByTestId } = render(<WidgetPluginsCard />);
    const file = new File(['PK'], 'plugin.zip', { type: 'application/zip' });
    fireEvent.change(getByTestId('widget-plugin-file-input'), {
      target: { files: [file] },
    });
    fireEvent.click(getByTestId('widget-plugin-add-button'));
    await waitFor(() => {
      expect(uploadMutateAsync).toHaveBeenCalledTimes(1);
    });
    expect(uploadMutateAsync).toHaveBeenCalledWith(file);
  });

  it('toggles enable/disable via the status mutation', async () => {
    pluginsFixture.data = [
      {
        id: 'p1',
        name: 'Live Scores',
        version: '1.0.0',
        status: 'active',
        mode: 'sandboxed',
      },
    ];
    const { getByTestId } = render(<WidgetPluginsCard />);
    fireEvent.click(getByTestId('widget-plugin-toggle-p1'));
    await waitFor(() => {
      expect(updateMutateAsync).toHaveBeenCalledWith({
        id: 'p1',
        status: 'disabled',
      });
    });
  });

  it('gates the upload + management controls to ADMIN+ (EDITOR is read-only)', () => {
    setRole(OrgRole.EDITOR);
    pluginsFixture.data = [
      {
        id: 'p1',
        name: 'Live Scores',
        version: '1.0.0',
        status: 'active',
        mode: 'sandboxed',
      },
    ];
    const { queryByTestId, getByText } = render(<WidgetPluginsCard />);
    expect(queryByTestId('widget-plugin-add-button')).toBeNull();
    expect(queryByTestId('widget-plugin-dropzone')).toBeNull();
    expect(queryByTestId('widget-plugin-toggle-p1')).toBeNull();
    expect(getByText('settings.widgetPlugins.adminBadge')).toBeTruthy();
  });
});
