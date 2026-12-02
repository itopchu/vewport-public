import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OtpInput } from '../OtpInput';

afterEach(cleanup);

/**
 * OtpInput is fully controlled, so the test harness owns the state the way
 * a real call site would (2fa-verify, TwoFactorSettingsCard, …).
 */
function Harness({
  length = 6,
  onComplete,
}: {
  length?: number;
  onComplete?: (value: string) => void;
}): JSX.Element {
  const [value, setValue] = useState('');
  return (
    <OtpInput
      length={length}
      value={value}
      onChange={setValue}
      onComplete={onComplete}
      groupLabel="Authentication code"
      testId="otp"
    />
  );
}

function cell(index: number): HTMLInputElement {
  return screen.getByTestId(`otp-${index}`) as HTMLInputElement;
}

describe('OtpInput — typing and auto-advance', () => {
  it('types a digit into the focused cell and advances focus to the next cell', async () => {
    render(<Harness />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    expect(cell(0).value).toBe('1');
    await waitFor(() => expect(document.activeElement).toBe(cell(1)));
  });

  it('fills cells left to right as each digit is typed', () => {
    render(<Harness />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    fireEvent.change(cell(1), { target: { value: '2' } });
    fireEvent.change(cell(2), { target: { value: '3' } });
    expect(cell(0).value).toBe('1');
    expect(cell(1).value).toBe('2');
    expect(cell(2).value).toBe('3');
    expect(cell(3).value).toBe('');
  });
});

describe('OtpInput — backspace', () => {
  it('clears a filled cell in place when backspace is pressed on it', () => {
    render(<Harness />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    fireEvent.change(cell(1), { target: { value: '2' } });
    // Native backspace on a filled input fires a change event with ''.
    fireEvent.change(cell(1), { target: { value: '' } });
    expect(cell(0).value).toBe('1');
    expect(cell(1).value).toBe('');
  });

  it('on an EMPTY cell, backspace moves focus back and clears the previous cell', async () => {
    render(<Harness />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    fireEvent.change(cell(1), { target: { value: '2' } });
    // Focus sits on cell 2 (empty) after auto-advance; backspace there must
    // reach back and clear cell 1, not no-op.
    fireEvent.keyDown(cell(2), { key: 'Backspace' });
    expect(cell(0).value).toBe('1');
    expect(cell(1).value).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(cell(1)));
  });

  it('does nothing on backspace at the very first cell when already empty', () => {
    render(<Harness />);
    fireEvent.keyDown(cell(0), { key: 'Backspace' });
    expect(cell(0).value).toBe('');
  });
});

describe('OtpInput — paste', () => {
  it('splits a pasted code across cells, stripping dashes and whitespace', () => {
    render(<Harness />);
    fireEvent.paste(cell(0), {
      clipboardData: { getData: () => '123 456' },
    });
    expect(cell(0).value).toBe('1');
    expect(cell(1).value).toBe('2');
    expect(cell(2).value).toBe('3');
    expect(cell(3).value).toBe('4');
    expect(cell(4).value).toBe('5');
    expect(cell(5).value).toBe('6');
  });

  it('strips separators (dashes) from a pasted recovery-style clipboard string', () => {
    render(<Harness />);
    fireEvent.paste(cell(0), {
      clipboardData: { getData: () => '12-34-56' },
    });
    expect(cell(0).value + cell(1).value + cell(2).value + cell(3).value + cell(4).value + cell(5).value).toBe(
      '123456',
    );
  });

  it('pastes starting mid-code at the focused cell, not always cell 0', () => {
    render(<Harness />);
    fireEvent.change(cell(0), { target: { value: '9' } });
    fireEvent.paste(cell(1), { clipboardData: { getData: () => '234' } });
    expect(cell(0).value).toBe('9');
    expect(cell(1).value).toBe('2');
    expect(cell(2).value).toBe('3');
    expect(cell(3).value).toBe('4');
  });
});

describe('OtpInput — auto-submit', () => {
  it('calls onComplete exactly once, with the full code, the instant the last digit lands', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    fireEvent.change(cell(1), { target: { value: '2' } });
    fireEvent.change(cell(2), { target: { value: '3' } });
    fireEvent.change(cell(3), { target: { value: '4' } });
    fireEvent.change(cell(4), { target: { value: '5' } });
    expect(onComplete).not.toHaveBeenCalled();
    fireEvent.change(cell(5), { target: { value: '6' } });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('123456');
  });

  it('calls onComplete when a paste alone completes the code', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);
    fireEvent.paste(cell(0), { clipboardData: { getData: () => '123456' } });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('123456');
  });

  it('does not call onComplete while the code is incomplete', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);
    fireEvent.change(cell(0), { target: { value: '1' } });
    fireEvent.paste(cell(1), { clipboardData: { getData: () => '234' } });
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('OtpInput — accessibility', () => {
  it('exposes a single group label and a per-digit aria-label', () => {
    render(<Harness />);
    expect(screen.getByRole('group', { name: 'Authentication code' })).toBeTruthy();
    expect(cell(0).getAttribute('aria-label')).toBe('Digit 1 of 6');
    expect(cell(5).getAttribute('aria-label')).toBe('Digit 6 of 6');
  });

  it('uses a numeric inputMode and one-time-code autocomplete', () => {
    render(<Harness />);
    expect(cell(0).getAttribute('inputmode')).toBe('numeric');
    expect(cell(0).getAttribute('autocomplete')).toBe('one-time-code');
  });
});
