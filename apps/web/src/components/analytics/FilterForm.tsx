'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/shared/button';
import { Input } from '@/components/shared/input';

export interface FilterValues {
  from: string;
  to: string;
  screenId: string;
  designId: string;
}

interface ScreenOption {
  id: string;
  name: string;
}

interface DesignOption {
  id: string;
  name: string;
}

interface FilterFormProps {
  initial: FilterValues;
  screens: ScreenOption[];
  designs: DesignOption[];
  onApply: (values: FilterValues) => void;
  onReset: () => void;
}

/**
 * Proof-of-play filter form. Date inputs are `type=date` so the browser
 * owns the pickers — we normalize to ISO-8601 at submit time.
 */
export function FilterForm({
  initial,
  screens,
  designs,
  onApply,
  onReset,
}: FilterFormProps): JSX.Element {
  const t = useTranslations('analytics.filter');
  const tCommon = useTranslations('common');

  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [screenId, setScreenId] = useState(initial.screenId);
  const [designId, setDesignId] = useState(initial.designId);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    onApply({ from, to, screenId, designId });
  }

  function handleReset(): void {
    setFrom('');
    setTo('');
    setScreenId('');
    setDesignId('');
    onReset();
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="grid grid-cols-1 gap-4 rounded-lg border border-border bg-bg-secondary p-4 md:grid-cols-5"
    >
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-text-secondary">{t('from')}</span>
        <Input
          type="date"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-text-secondary">{t('to')}</span>
        <Input
          type="date"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-text-secondary">{t('screen')}</span>
        <select
          value={screenId}
          onChange={(e) => setScreenId(e.target.value)}
          className="h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary focus:border-accent-primary focus:outline-none"
        >
          <option value="">{t('allScreens')}</option>
          {screens.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="mb-1 block font-medium text-text-secondary">{t('design')}</span>
        <select
          value={designId}
          onChange={(e) => setDesignId(e.target.value)}
          className="h-10 w-full rounded-md border border-border bg-bg-tertiary px-3 text-sm text-text-primary focus:border-accent-primary focus:outline-none"
        >
          <option value="">{t('allDesigns')}</option>
          {designs.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-end gap-2">
        <Button type="submit">{t('apply')}</Button>
        <Button type="button" variant="secondary" onClick={handleReset}>
          {tCommon('reset')}
        </Button>
      </div>
    </form>
  );
}
