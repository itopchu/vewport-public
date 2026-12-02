import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { AdvancedFields } from '../AdvancedFields';

afterEach(cleanup);

describe('AdvancedFields', () => {
  it('is collapsed by default and hides its children', () => {
    const { queryByText, getByRole } = render(
      <AdvancedFields>
        <div>secret-field</div>
      </AdvancedFields>,
    );
    expect(queryByText('secret-field')).toBeNull();
    const btn = getByRole('button');
    expect(btn.textContent).toContain('Show more');
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });

  it('reveals children on toggle and collapses again', () => {
    const { queryByText, getByRole } = render(
      <AdvancedFields>
        <div>secret-field</div>
      </AdvancedFields>,
    );
    const btn = getByRole('button');

    fireEvent.click(btn);
    expect(queryByText('secret-field')).not.toBeNull();
    expect(btn.textContent).toContain('Show less');
    expect(btn.getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(btn);
    expect(queryByText('secret-field')).toBeNull();
    expect(btn.getAttribute('aria-expanded')).toBe('false');
  });
});
