import * as React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { MediaType } from '@vewport/shared-types';
import enMessages from '../../../../messages/en.json';
import { TypeTabBar } from '@/components/media/TypeTabBar';

// Small host that supplies the two translation namespaces TypeTabBar expects
// as props, mirroring how the media page wires it.
function Host(): React.ReactElement {
  const tTabs = useTranslations('media.tabs');
  const tToolbar = useTranslations('media.toolbar');
  return (
    <TypeTabBar
      widgetsTab={false}
      typeTab="all"
      onSelectType={() => undefined}
      onSelectWidgets={() => undefined}
      tagFilter="all"
      onTagFilter={() => undefined}
      allTags={[]}
      tTabs={tTabs}
      tToolbar={tToolbar}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('Media library — Audio tab', () => {
  it('renders an Audio type tab labelled from the i18n catalog', () => {
    const { getByTestId } = render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <Host />
      </NextIntlClientProvider>,
    );

    // The tab id is the MediaType enum value → data-testid `media-tab-audio`.
    const audioTab = getByTestId(`media-tab-${MediaType.AUDIO}`);
    expect(audioTab).not.toBeNull();
    expect(audioTab.textContent).toBe('Audio');
  });
});
