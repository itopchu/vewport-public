import * as React from 'react';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { OrgRole } from '@vewport/shared-types';

/**
 * RTL coverage for the ADR 179 "Brand fonts" settings card: it lists the org's
 * uploaded fonts (with a live preview line), uploads a new one, and gates the
 * management controls to EDITOR+.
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

// --- org-fonts data layer ------------------------------------------------
interface MockFont {
  id: string;
  family: string;
  url: string;
  format: string;
}
const fontsFixture: { data: MockFont[]; isLoading: boolean; isError: boolean } =
  { data: [], isLoading: false, isError: false };
const addMutateAsync = vi.fn();
const deleteMutateAsync = vi.fn();
vi.mock('@/hooks/useOrgFonts', () => ({
  useRegisterOrgFonts: () => fontsFixture,
  useAddOrgFont: () => ({ mutateAsync: addMutateAsync, isPending: false }),
  useDeleteOrgFont: () => ({ mutateAsync: deleteMutateAsync, isPending: false }),
}));

vi.mock('@/lib/fonts-api', () => ({
  ORG_FONT_ACCEPT: '.woff2,.woff,.ttf,.otf',
}));

vi.mock('@/lib/notify', () => ({
  notify: { success: vi.fn(), error: vi.fn() },
}));

// --- next-intl: echo `${ns}.${key}` with {var} interpolation -------------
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
import { BrandFontsCard } from '../BrandFontsCard';
// eslint-disable-next-line import/first
import { notify } from '@/lib/notify';

const toastSuccess = notify.success as unknown as Mock;

function setRole(role: OrgRole): void {
  mockAuthState.organizations = [{ id: 'org-1', role }];
}

describe('BrandFontsCard', () => {
  beforeEach(() => {
    mockAuthState.activeOrgId = 'org-1';
    setRole(OrgRole.OWNER);
    fontsFixture.data = [];
    fontsFixture.isLoading = false;
    fontsFixture.isError = false;
    addMutateAsync.mockReset();
    addMutateAsync.mockResolvedValue({});
    deleteMutateAsync.mockReset();
    deleteMutateAsync.mockResolvedValue(undefined);
    toastSuccess.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('lists uploaded fonts with a format badge and an in-font preview line', () => {
    fontsFixture.data = [
      { id: 'f1', family: 'Acme Display', url: 'https://cdn/x.woff2', format: 'woff2' },
    ];
    const { getByTestId, getByText } = render(<BrandFontsCard />);
    expect(getByTestId('brand-font-list')).toBeTruthy();
    expect(getByText('Acme Display')).toBeTruthy();
    // The preview line renders in the org face (its fontFamily stack names it).
    const preview = getByText('settings.fonts.previewText');
    expect(preview.getAttribute('style')).toContain('Acme Display');
  });

  it('uploads a font: family + file then Add calls the mutation', async () => {
    const { getByTestId } = render(<BrandFontsCard />);
    fireEvent.change(getByTestId('brand-font-family-input'), {
      target: { value: 'Acme Display' },
    });
    const file = new File(['x'], 'acme.woff2', { type: 'font/woff2' });
    fireEvent.change(getByTestId('brand-font-file-input'), {
      target: { files: [file] },
    });
    fireEvent.click(getByTestId('brand-font-add-button'));

    await waitFor(() => {
      expect(addMutateAsync).toHaveBeenCalledTimes(1);
    });
    expect(addMutateAsync).toHaveBeenCalledWith({
      file,
      family: 'Acme Display',
    });
    expect(toastSuccess).toHaveBeenCalled();
  });

  it('hides the upload controls + shows the editor badge for a VIEWER', () => {
    setRole(OrgRole.VIEWER);
    const { queryByTestId, getByText } = render(<BrandFontsCard />);
    expect(queryByTestId('brand-font-add-button')).toBeNull();
    expect(queryByTestId('brand-font-dropzone')).toBeNull();
    expect(getByText('settings.fonts.editorBadge')).toBeTruthy();
  });
});
