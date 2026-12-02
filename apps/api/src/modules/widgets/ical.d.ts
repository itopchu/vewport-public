/**
 * Minimal ambient declaration for ical.js 1.x. The library ships no
 * TypeScript types; these signatures cover only the surface we use in
 * WidgetsService.getCalendarFeed (parse → Component → Event) and in
 * ScheduleIcalService (import/export of VCALENDAR + RRULE). Keep in
 * sync with https://github.com/kewisch/ical.js/blob/main/lib/ical.
 */
declare module 'ical.js' {
  export type Jcal = unknown[];

  export interface TimeJcalData {
    year?: number;
    month?: number;
    day?: number;
    hour?: number;
    minute?: number;
    second?: number;
    isDate?: boolean;
  }

  export class Time {
    constructor(data?: TimeJcalData);
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    isDate: boolean;
    toJSDate(): Date;
    toString(): string;
    static fromJSDate(date: Date, useUTC?: boolean): Time;
    static fromDateString(str: string): Time;
    static fromData(data: TimeJcalData): Time;
  }

  export interface RecurData {
    freq?: string;
    interval?: number;
    count?: number;
    until?: Time;
    wkst?: number;
    byday?: string[];
    bymonthday?: number[];
    bymonth?: number[];
    bysetpos?: number[];
  }

  export class Recur {
    constructor(data?: RecurData);
    freq: string;
    interval: number;
    parts: Record<string, number[] | string[] | undefined>;
    toString(): string;
    static fromString(str: string): Recur;
    static fromData(data: RecurData): Recur;
  }

  export class Property {
    constructor(jCal: unknown[] | string, parent?: Component);
    name: string;
    getFirstValue(): unknown;
    getValues(): unknown[];
    setValue(value: unknown): void;
    setParameter(name: string, value: string | string[]): void;
  }

  export class Component {
    constructor(jCal: Jcal | string);
    name: string;
    getFirstSubcomponent(name: string): Component | null;
    getAllSubcomponents(name: string): Component[];
    getFirstProperty(name: string): Property | null;
    getAllProperties(name?: string): Property[];
    getFirstPropertyValue(name: string): unknown;
    addProperty(property: Property): void;
    addPropertyWithValue(name: string, value: unknown): Property;
    addSubcomponent(component: Component): void;
    toString(): string;
    toJSON(): Jcal;
  }

  export class Event {
    constructor(component: Component);
    readonly uid: string;
    readonly summary: string;
    readonly description: string;
    readonly location: string;
    readonly startDate: Time | null;
    readonly endDate: Time | null;
  }

  export function parse(input: string): Jcal;
  export function stringify(jCal: Jcal): string;

  const ICAL: {
    parse: typeof parse;
    stringify: typeof stringify;
    Component: typeof Component;
    Event: typeof Event;
    Time: typeof Time;
    Property: typeof Property;
    Recur: typeof Recur;
  };
  export default ICAL;
}
