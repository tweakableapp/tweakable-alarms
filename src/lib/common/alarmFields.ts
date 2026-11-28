// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmFields.ts - the alarm editor's fields and the rules on them (pure: the
// editor's state lives in lib/client/alarmDraft.svelte.ts).
//
// All date math is in the zone the caller passes (the app's, appTz())
// through @internationalized/date: a date + time becomes an instant with
// `toZoned` (DST-aware), never with JS Date wall-clock setters.
//==============================================================================

import {
  type DateValue,
  CalendarDate,
  CalendarDateTime,
  fromDate,
  getDayOfWeek,
  toZoned,
} from '@internationalized/date';
import type { Alarm } from '$lib/common/alarms';
import {
  type MonthlyMode,
  type Recurrence,
  type RecurrenceType,
  dateToAnchor,
  parse as parseRecurrence,
  serialize as serializeRecurrence,
} from '$lib/common/recurrence';

/**
 * The editor's repeat choices: "none" (a one-shot) plus the four repeat types.
 */
export type RepeatChoice = 'none' | RecurrenceType;
export const REPEAT_CHOICES: RepeatChoice[] = ['none', 'daily', 'weekly', 'monthly', 'yearly'];

/**
 * What the editor edits. For a repeating alarm, date + hour + minute are the
 * series start.
 */
export interface AlarmFields {
  title: string;
  description: string;
  date: DateValue | undefined;
  hour: number;
  minute: number;
  repeat: RepeatChoice;
  /**
   * weekly (weeks) / monthly (months)
   */
  interval: number;
  /**
   * weekly only; 0 = Sunday .. 6 = Saturday, sorted
   */
  weekdays: number[];
  /**
   * monthly only; its fixed day is the date's day
   */
  monthlyMode: MonthlyMode;
}

/**
 * Why the fields cannot be saved, the first reason only; null = they can.
 */
export type DraftProblem = 'title' | 'weekdays' | 'past' | 'date' | null;

export function emptyFields(): AlarmFields {
  return {
    title: '',
    description: '',
    date: undefined,
    hour: 0,
    minute: 0,
    repeat: 'none',
    interval: 1,
    weekdays: [],
    monthlyMode: 'day',
  };
}

export function copyFields(f: AlarmFields): AlarmFields {
  return { ...f, weekdays: [...f.weekdays] };
}

export function sameDay(a: DateValue | undefined, b: DateValue | undefined): boolean {
  if (!a || !b) return a === b;
  return a.compare(b) === 0;
}

/**
 * The alarm changed elsewhere (deferred in the alarm window, edited by the
 * Assistant) while the editor had it open: the fields to show now. A field the
 * user has not touched (still equal to `saved`) takes the `fresh` value; a
 * field they changed keeps their value. `fresh` becomes the new `saved`
 * (AlarmDraft.rebase), so saving or reverting never brings the old values back.
 */
export function rebaseFields(
  fields: AlarmFields,
  saved: AlarmFields,
  fresh: AlarmFields,
): AlarmFields {
  const out = copyFields(fresh);
  const keep = <K extends keyof AlarmFields>(key: K) => {
    out[key] = fields[key];
  };
  for (const key of FIELD_KEYS) if (!sameField(key, fields, saved)) keep(key);
  return copyFields(out); // never an array shared with `fields`
}

/**
 * Every field equal, one by one (unlike AlarmDraft.changed, which compares the
 * recurrence JSON).
 */
export function sameFields(a: AlarmFields, b: AlarmFields): boolean {
  return FIELD_KEYS.every((key) => sameField(key, a, b));
}

const FIELD_KEYS: (keyof AlarmFields)[] = [
  'title',
  'description',
  'date',
  'hour',
  'minute',
  'repeat',
  'interval',
  'weekdays',
  'monthlyMode',
];

function sameField(key: keyof AlarmFields, a: AlarmFields, b: AlarmFields): boolean {
  if (key === 'date') return sameDay(a.date, b.date);
  if (key === 'weekdays') {
    return (
      a.weekdays.length === b.weekdays.length && a.weekdays.every((w, i) => w === b.weekdays[i])
    );
  }
  return a[key] === b[key];
}

/**
 * The weekday of a date: 0 = Sunday .. 6 = Saturday (the recurrence
 * convention).
 */
export function weekdayOf(day: DateValue): number {
  return getDayOfWeek(new CalendarDate(day.year, day.month, day.day), 'en-US');
}

/**
 * The calendar day an instant (unix seconds) falls on, in `tz`.
 */
export function dayOf(triggerAt: number, tz: string): CalendarDate {
  const z = fromDate(new Date(triggerAt * 1000), tz);
  return new CalendarDate(z.year, z.month, z.day);
}

/**
 * A 'YYYY-MM-DD' series anchor as a date (null when malformed).
 */
export function anchorAsDate(anchor: string): CalendarDate | null {
  const [y, m, d] = anchor.split('-').map((n) => parseInt(n, 10));
  return Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)
    ? new CalendarDate(y, m, d)
    : null;
}

/**
 * The stored recurrence JSON for these fields ('' = a one-shot).
 */
export function recurrenceJson(f: AlarmFields): string {
  if (f.repeat === 'none' || !f.date) return '';
  const rule: Recurrence = {
    type: f.repeat,
    hour: f.hour,
    minute: f.minute,
    anchor: dateToAnchor(f.date),
    interval: Number.isFinite(f.interval) ? Math.max(1, Math.floor(f.interval)) : 1,
    weekdays: f.repeat === 'weekly' ? [...f.weekdays].sort((a, b) => a - b) : [],
    // Monthly's fixed-day value is the date's day; first/last ignore it.
    day: f.repeat === 'monthly' ? f.date.day : 1,
    monthlyMode: f.repeat === 'monthly' ? f.monthlyMode : 'day',
    month: f.repeat === 'yearly' ? f.date.month : 1,
    yday: f.repeat === 'yearly' ? f.date.day : 1,
  };
  return serializeRecurrence(rule);
}

/**
 * The date + time as an instant (unix seconds), read in `tz`. Needs a date.
 */
export function zonedInstant(f: AlarmFields, tz: string): number {
  const d = f.date!;
  const dt = new CalendarDateTime(d.year, d.month, d.day, f.hour, f.minute);
  return Math.floor(toZoned(dt, tz).toDate().getTime() / 1000);
}

/**
 * An alarm as editor fields. A repeating alarm shows its series start (not its
 * stored trigger, which has advanced to the next occurrence); a one-shot its
 * own date + time.
 */
export function fieldsFromAlarm(a: Alarm, tz: string, today: CalendarDate): AlarmFields {
  const rule = parseRecurrence(a.recurrence);
  if (rule) {
    return {
      title: a.title,
      description: a.description,
      date: anchorAsDate(rule.anchor) ?? today,
      hour: rule.hour,
      minute: rule.minute,
      repeat: rule.type,
      interval: rule.interval,
      weekdays: [...rule.weekdays],
      monthlyMode: rule.monthlyMode,
    };
  }
  const z = fromDate(new Date(a.triggerAt * 1000), tz);
  const date = new CalendarDate(z.year, z.month, z.day);
  return {
    title: a.title,
    description: a.description,
    date,
    hour: z.hour,
    minute: z.minute,
    repeat: 'none',
    interval: 1,
    weekdays: [weekdayOf(date)],
    monthlyMode: 'day',
  };
}

/**
 * A new alarm's starting fields: `day` at the current wall-clock time (`now`,
 * unix seconds) in `tz` - a valid starting point - and, should the user switch
 * to weekly, that day's weekday.
 */
export function newAlarmFields(day: DateValue, now: number, tz: string): AlarmFields {
  const z = fromDate(new Date(now * 1000), tz);
  return {
    ...emptyFields(),
    date: day,
    hour: z.hour,
    minute: z.minute,
    weekdays: [weekdayOf(day)],
  };
}

/**
 * The first reason the fields cannot be saved (null = they can). The title must
 * be non-blank; a weekly rule needs a weekday; a one-shot cannot be set in the
 * past - compared at minute granularity, so the current minute is allowed - but
 * only when its schedule is set (a new alarm) or changed: an already-fired
 * alarm's title / description stay editable without moving it. A repeating
 * alarm is exempt (its first occurrence is always computed forward from now).
 */
export function draftProblem(
  fields: AlarmFields,
  saved: AlarmFields,
  creating: boolean,
  now: number,
  tz: string,
): DraftProblem {
  if (!fields.title.trim()) return 'title';
  if (fields.repeat === 'weekly' && fields.weekdays.length === 0) return 'weekdays';
  if (!fields.date) return 'date';
  if (fields.repeat === 'none' && (creating || scheduleChanged(fields, saved))) {
    if (zonedInstant(fields, tz) < Math.floor(now / 60) * 60) return 'past';
  }
  return null;
}

function scheduleChanged(a: AlarmFields, b: AlarmFields): boolean {
  return (
    !sameDay(a.date, b.date) || a.hour !== b.hour || a.minute !== b.minute || a.repeat !== b.repeat
  );
}
