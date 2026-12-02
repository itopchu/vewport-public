'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import { Input } from '@/components/shared/input';

interface ColorInputProps {
  value: string;
  onCommit: (value: string) => void;
  disabled?: boolean;
}

function isValidHex(value: string): boolean {
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value);
}

export function ColorInput({
  value,
  onCommit,
  disabled,
}: ColorInputProps): JSX.Element {
  const [text, setText] = useState(value);

  useEffect(() => {
    setText(value);
  }, [value]);

  const commitIfValid = (raw: string): void => {
    if (isValidHex(raw)) {
      if (raw !== value) onCommit(raw);
    } else {
      setText(value);
    }
  };

  const pickerValue = isValidHex(value) && value.length === 7 ? value : '#000000';

  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        value={pickerValue}
        disabled={disabled}
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          setText(e.target.value);
          onCommit(e.target.value);
        }}
        className="h-8 w-8 cursor-pointer rounded border border-border bg-transparent"
      />
      <Input
        type="text"
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commitIfValid(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
        }}
        className="h-8 flex-1 font-mono text-xs"
      />
    </div>
  );
}
