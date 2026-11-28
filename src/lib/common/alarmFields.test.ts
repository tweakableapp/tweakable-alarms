// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Unit tests: the alarm editor's fields and rules (alarmFields.ts) - pure, no
// database.
//==============================================================================

import { describe, expect, it } from 'vitest';
import { CalendarDate } from '@internationalized/date';
import type { Alarm } from './alarms';
import {
  type AlarmFields,
  draftProblem,
  emptyFields,
  fieldsFromAlarm,
  newAlarmFields,
  rebaseFields,
  recurrenceJson,
  sameFields,
  zonedInstant,
} from './alarmFields';
import { parse } from './recurrence';

const TZ = 'America/New_York';
const TODAY = new CalendarDate(2026, 7, 15);
/**
 * 2026-07-15 12:00 EDT (UTC-4).
 */
const NOW = Date.UTC(2026, 6, 15, 16, 0, 0) / 1000;

function fields(over: Partial<AlarmFields>): AlarmFields {
  return { ...emptyFields(), title: 'Wake', date: TODAY, hour: 13, minute: 0, ...over };
}

function alarm(over: Partial<Alarm>): Alarm {
  return {
    id: 1,
    title: 'Wake',
    description: '',
    triggerAt: NOW,
    acknowledgedAt: null,
    recurrence: '',
    ...over,
  };
}

describe('alarmFields', () => {
  it('reads the date + time in the app zone, DST included', () => {
    // 2026-03-08 03:30 in New York is after the spring-forward jump (EDT,
    // UTC-4).
    const f = fields({ date: new CalendarDate(2026, 3, 8), hour: 3, minute: 30 });
    expect(zonedInstant(f, TZ)).toBe(Date.UTC(2026, 2, 8, 7, 30, 0) / 1000);
  });

  it('builds the recurrence JSON, empty for a one-shot', () => {
    expect(recurrenceJson(fields({}))).toBe('');
    const weekly = parse(
      recurrenceJson(fields({ repeat: 'weekly', weekdays: [5, 1], interval: 2 })),
    );
    expect(weekly).toMatchObject({
      type: 'weekly',
      hour: 13,
      anchor: '2026-07-15',
      interval: 2,
      weekdays: [1, 5],
    });
    const onDay = parse(recurrenceJson(fields({ repeat: 'monthly' })));
    expect(onDay).toMatchObject({ type: 'monthly', day: 15, monthlyMode: 'day' });
    const last = parse(recurrenceJson(fields({ repeat: 'monthly', monthlyMode: 'last' })));
    expect(last).toMatchObject({ type: 'monthly', monthlyMode: 'last' });
  });

  it('loads a repeating alarm as its series start, a one-shot as its own time', () => {
    const rule = JSON.stringify({
      type: 'daily',
      hour: 8,
      minute: 30,
      anchor: '2026-07-01',
      interval: 1,
      weekdays: [],
      day: 1,
      monthlyMode: 'day',
      month: 1,
      yday: 1,
    });
    const series = fieldsFromAlarm(alarm({ recurrence: rule }), TZ, TODAY);
    expect(series).toMatchObject({ repeat: 'daily', hour: 8, minute: 30 });
    expect(series.date?.toString()).toBe('2026-07-01');

    const once = fieldsFromAlarm(alarm({}), TZ, TODAY);
    expect(once).toMatchObject({ repeat: 'none', hour: 12, minute: 0, weekdays: [3] });
    expect(once.date?.toString()).toBe('2026-07-15');
  });

  it('starts a new alarm at the current wall-clock time, its weekday ready', () => {
    const f = newAlarmFields(new CalendarDate(2026, 7, 20), NOW, TZ);
    expect(f).toMatchObject({ title: '', hour: 12, minute: 0, repeat: 'none', weekdays: [1] });
  });

  it('names the first reason an alarm cannot be saved', () => {
    const saved = fields({});
    expect(draftProblem(fields({ title: '  ' }), saved, false, NOW, TZ)).toBe('title');
    expect(draftProblem(fields({ repeat: 'weekly' }), saved, false, NOW, TZ)).toBe('weekdays');
    expect(draftProblem(fields({ date: undefined }), saved, false, NOW, TZ)).toBe('date');
    expect(draftProblem(fields({}), saved, true, NOW, TZ)).toBeNull();
  });

  it('refuses a one-shot in the past only when its schedule is set or changed', () => {
    const past = fields({ hour: 11 });
    // A new alarm, or a moved one: refused.
    expect(draftProblem(past, fields({}), true, NOW, TZ)).toBe('past');
    expect(draftProblem(past, fields({}), false, NOW, TZ)).toBe('past');
    // An already-fired alarm whose title alone changes: allowed.
    expect(draftProblem({ ...past, title: 'Renamed' }, past, false, NOW, TZ)).toBeNull();
    // The current minute is still allowed; a repeating alarm is never "in the
    // past".
    expect(draftProblem(fields({ hour: 12 }), fields({}), true, NOW + 30, TZ)).toBeNull();
    expect(
      draftProblem(fields({ hour: 11, repeat: 'daily' }), fields({}), true, NOW, TZ),
    ).toBeNull();
  });

  it('rebases the open form on an alarm changed elsewhere: untouched fields follow, edits stay', () => {
    // Open at 18:10 on the 15th, the title edited; then deferred to 05:12 on
    // the 16th.
    const saved = fields({ hour: 18, minute: 10 });
    const edited = { ...saved, title: 'Renamed' };
    const fresh = fields({ date: new CalendarDate(2026, 7, 16), hour: 5, minute: 12 });
    const out = rebaseFields(edited, saved, fresh);
    expect(out).toMatchObject({ title: 'Renamed', hour: 5, minute: 12 });
    expect(out.date?.toString()).toBe('2026-07-16');
    // A time the user changed themselves wins over the new one.
    const ownTime = rebaseFields({ ...saved, hour: 9 }, saved, fresh);
    expect(ownTime).toMatchObject({ hour: 9, minute: 12 });
    // Weekdays compared by value; the result never shares an array with its
    // inputs.
    const weekly = fields({ repeat: 'weekly', weekdays: [1, 3] });
    const kept = rebaseFields({ ...weekly, weekdays: [1, 3] }, weekly, {
      ...weekly,
      weekdays: [2],
    });
    expect(kept.weekdays).toEqual([2]);
    const mine = rebaseFields({ ...weekly, weekdays: [5] }, weekly, { ...weekly, weekdays: [2] });
    expect(mine.weekdays).toEqual([5]);
    expect(kept.weekdays).not.toBe(weekly.weekdays);
  });

  it('compares the fields one by one', () => {
    expect(sameFields(fields({}), fields({}))).toBe(true);
    expect(sameFields(fields({}), fields({ date: new CalendarDate(2026, 7, 15) }))).toBe(true);
    expect(sameFields(fields({}), fields({ minute: 1 }))).toBe(false);
    expect(sameFields(fields({ weekdays: [1] }), fields({ weekdays: [1, 2] }))).toBe(false);
  });
});
