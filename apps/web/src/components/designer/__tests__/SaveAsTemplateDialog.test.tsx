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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { TemplateCategory } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';

/** Render under the en-locale i18n provider (the dialog uses useTranslations). */
function renderWithIntl(ui: React.ReactElement): ReturnType<typeof render> {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// Mock the API module BEFORE importing the component.
vi.mock('@/lib/templates-api', () => ({
  createTemplate: vi.fn(async () => ({
    id: 'tpl-new',
    name: 'stub',
    description: null,
    category: TemplateCategory.ANNOUNCEMENTS,
    thumbnailUrl: null,
    canvasData: {},
    width: 1920,
    height: 1080,
    isSystem: false,
    usageCount: 0,
    organizationId: 'org-1',
    createdByUserId: 'user-1',
    createdAt: '2026-04-24T00:00:00.000Z',
    updatedAt: '2026-04-24T00:00:00.000Z',
  })),
}));

// Mock sonner so toast calls don't blow up in jsdom.
vi.mock('@/lib/notify', () => ({
  notify: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { SaveAsTemplateDialog } from '../SaveAsTemplateDialog';
import * as templatesApi from '@/lib/templates-api';

const createTemplateMock = templatesApi.createTemplate as unknown as Mock;

beforeEach(() => {
  createTemplateMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe('SaveAsTemplateDialog', () => {
  it('renders the name, description, and category fields when open', () => {
    const { getByTestId } = renderWithIntl(
      <SaveAsTemplateDialog
        designId="design-1"
        open
        onOpenChange={() => undefined}
      />,
    );

    expect(getByTestId('save-as-template-name')).toBeDefined();
    expect(getByTestId('save-as-template-description')).toBeDefined();
    expect(getByTestId('save-as-template-category')).toBeDefined();
    expect(getByTestId('save-as-template-submit')).toBeDefined();
  });

  it('shows a validation error when the name is empty on submit', async () => {
    const onOpenChange = vi.fn();
    const { getByTestId, findByText } = renderWithIntl(
      <SaveAsTemplateDialog
        designId="design-1"
        open
        onOpenChange={onOpenChange}
      />,
    );

    // Submit with no name.
    await act(async () => {
      fireEvent.click(getByTestId('save-as-template-submit'));
    });

    const err = await findByText('Name is required');
    expect(err).toBeDefined();
    expect(createTemplateMock).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('calls createTemplate with the form payload on successful submit', async () => {
    const { getByTestId } = renderWithIntl(
      <SaveAsTemplateDialog
        designId="design-42"
        open
        onOpenChange={() => undefined}
      />,
    );

    const nameInput = getByTestId('save-as-template-name') as HTMLInputElement;
    const descInput = getByTestId(
      'save-as-template-description',
    ) as HTMLTextAreaElement;
    const catSelect = getByTestId(
      'save-as-template-category',
    ) as HTMLSelectElement;

    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'Spring promo' } });
      fireEvent.change(descInput, { target: { value: 'Our promo layout' } });
      fireEvent.change(catSelect, { target: { value: TemplateCategory.RETAIL } });
    });

    await act(async () => {
      fireEvent.click(getByTestId('save-as-template-submit'));
    });

    await waitFor(() => {
      expect(createTemplateMock).toHaveBeenCalledTimes(1);
    });
    expect(createTemplateMock).toHaveBeenCalledWith({
      name: 'Spring promo',
      description: 'Our promo layout',
      category: TemplateCategory.RETAIL,
      fromDesignId: 'design-42',
    });
  });

  it('closes the dialog via onOpenChange(false) after a successful submit', async () => {
    const onOpenChange = vi.fn();
    const { getByTestId } = renderWithIntl(
      <SaveAsTemplateDialog
        designId="design-1"
        open
        onOpenChange={onOpenChange}
      />,
    );

    const nameInput = getByTestId('save-as-template-name') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(nameInput, { target: { value: 'Valid name' } });
    });

    await act(async () => {
      fireEvent.click(getByTestId('save-as-template-submit'));
    });

    await waitFor(() => {
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });
});
