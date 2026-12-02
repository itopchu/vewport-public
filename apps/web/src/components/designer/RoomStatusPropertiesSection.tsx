'use client';

import { useEffect, useState, type ChangeEvent } from 'react';
import type { DesignEngine } from '@vewport/design-engine';
import type { RoomStatusWidgetConfig } from '@vewport/shared-types';
import { Textarea } from '@/components/shared/textarea';
import { ColorInput } from './ColorInput';
import { FieldRow, PropertySection } from './PropertySection';
import { readWidgetConfig, updateWidgetConfig } from './widget-utils';

interface Props {
  engine: DesignEngine;
  id: string;
  fabricObject: unknown;
}

const BOOKINGS_PLACEHOLDER = 'Start,End,Title\n09:00,09:30,Standup\n13:00,14:00,Review';

const textFieldClass =
  'h-7 w-full rounded-md border border-border bg-bg-tertiary px-2 text-xs text-text-primary';
const checkboxClass =
  'h-4 w-4 rounded border border-border bg-bg-tertiary accent-accent-primary';

/**
 * Room-status door-panel property editor. A live iCal URL takes precedence;
 * with it empty, the inline bookings list drives the panel. Mirrors the
 * queue/menu draft-on-blur pattern for the multi-line field.
 */
export function RoomStatusPropertiesSection({
  engine,
  id,
  fabricObject,
}: Props): JSX.Element {
  const config = readWidgetConfig<RoomStatusWidgetConfig>(fabricObject);
  const update = (patch: Partial<RoomStatusWidgetConfig>): void =>
    updateWidgetConfig(engine, id, fabricObject, patch);

  const [bookingsDraft, setBookingsDraft] = useState<string>(
    config.bookings ?? '',
  );
  useEffect(() => {
    setBookingsDraft(config.bookings ?? '');
  }, [config.bookings]);
  const commitBookings = (): void => {
    if (bookingsDraft !== (config.bookings ?? '')) {
      update({ bookings: bookingsDraft });
    }
  };

  const live = Boolean(config.icalUrl && config.icalUrl.trim());
  const hasHeader = config.hasHeader ?? true;

  return (
    <PropertySection title="Room status" persistKey="room">
      <div data-testid="room-properties-section" className="space-y-2">
        <FieldRow label="Room name">
          <input
            type="text"
            value={config.roomName ?? ''}
            onChange={(e) => update({ roomName: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <div className="space-y-1">
          <label htmlFor={`room-ical-${id}`} className="text-xs text-text-secondary">
            Live calendar URL (iCal .ics)
          </label>
          <input
            id={`room-ical-${id}`}
            type="url"
            value={config.icalUrl ?? ''}
            onChange={(e) => update({ icalUrl: e.target.value })}
            placeholder="https://…/basic.ics — leave empty to use the list below"
            className={textFieldClass}
          />
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`room-bookings-${id}`}
            className="text-xs text-text-secondary"
          >
            {live ? 'Inline bookings (used when no calendar URL)' : "Today's bookings"}
          </label>
          <Textarea
            id={`room-bookings-${id}`}
            data-testid="room-bookings-input"
            value={bookingsDraft}
            onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
              setBookingsDraft(e.target.value)
            }
            onBlur={commitBookings}
            placeholder={BOOKINGS_PLACEHOLDER}
            rows={live ? 3 : 5}
            spellCheck={false}
            className="font-mono text-xs"
            disabled={live}
          />
          <p className="text-3xs text-text-tertiary">
            One booking per line: start, end, title. Times are HH:MM (today) or
            full ISO timestamps.
          </p>
        </div>

        <FieldRow label="Header row">
          <input
            type="checkbox"
            checked={hasHeader}
            onChange={(e) => update({ hasHeader: e.target.checked })}
            className={checkboxClass}
            disabled={live}
          />
        </FieldRow>

        <FieldRow label="Free label">
          <input
            type="text"
            value={config.freeLabel ?? 'Available'}
            onChange={(e) => update({ freeLabel: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <FieldRow label="Busy label">
          <input
            type="text"
            value={config.busyLabel ?? 'In use'}
            onChange={(e) => update({ busyLabel: e.target.value })}
            className={textFieldClass}
          />
        </FieldRow>

        <FieldRow label="Free color">
          <ColorInput
            value={config.freeColor ?? '#22c55e'}
            onCommit={(v) => update({ freeColor: v })}
          />
        </FieldRow>

        <FieldRow label="Busy color">
          <ColorInput
            value={config.busyColor ?? '#ef4444'}
            onCommit={(v) => update({ busyColor: v })}
          />
        </FieldRow>

        <FieldRow label="Text color">
          <ColorInput
            value={config.textColor ?? '#f8fafc'}
            onCommit={(v) => update({ textColor: v })}
          />
        </FieldRow>
      </div>
    </PropertySection>
  );
}
