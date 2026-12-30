// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Unit tests for the recurrence math (recurrence.ts): occurrences are computed
// in the app's zone (set to America/Toronto here, then Europe/Paris for one
// test), so a daily 09:00 stays 09:00 across a DST change, a monthly "day 31"
// or "last day" lands on the right day of short months, and a yearly Feb 29
// falls back to Feb 28.
//==============================================================================

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setAppTz } from './tz';
import {
  type Recurrence,
  clampInfo,
  describe as describeRule,
  intlLocale,
  nextOccurrenceAfter,
  nextOccurrences,
  occurrencesInRange,
  parse,
  serialize,
} from './recurrence';

/**
 * Unix seconds of a wall-clock time, given its UTC offset in hours (Toronto: -4
 * EDT, -5 EST).
 */
const at = (y: number, mo: number, d: number, h: number, mi: number, offset: number) =>
  Date.UTC(y, mo - 1, d, h - offset, mi) / 1000;

const rule = (r: Partial<Recurrence> & Pick<Recurrence, 'type' | 'anchor'>): Recurrence =>
  parse(
    serialize({
      hour: 9,
      minute: 0,
      interval: 1,
      weekdays: [],
      day: 1,
      monthlyMode: 'day',
      month: 1,
      yday: 1,
      ...r,
    }),
  )!;

describe('recurrence', () => {
  beforeEach(() => setAppTz('America/Toronto'));
  afterEach(() => setAppTz('America/Toronto'));

  it('round-trips a rule through its stored JSON, and rejects junk', () => {
    const r = rule({ type: 'weekly', anchor: '2026-03-02', weekdays: [3, 1] });
    expect(r.weekdays).toEqual([1, 3]);
    expect(parse('')).toBeNull();
    expect(parse('{"type":"hourly"}')).toBeNull();
    expect(parse('not json')).toBeNull();
  });

  it('keeps a daily alarm at the same wall-clock time across the DST change', () => {
    const r = rule({ type: 'daily', anchor: '2026-10-30' });
    // Daylight saving ends on Sunday 2026-11-01 in Toronto (EDT -4 -> EST -5).
    const occ = nextOccurrences(r, at(2026, 10, 30, 0, 0, -4), 4).map((o) => o.triggerAt);
    expect(occ).toEqual([
      at(2026, 10, 30, 9, 0, -4),
      at(2026, 10, 31, 9, 0, -4),
      at(2026, 11, 1, 9, 0, -5),
      at(2026, 11, 2, 9, 0, -5),
    ]);
  });

  it('a weekly rule honours its weekdays and its interval', () => {
    // Every 2 weeks on Monday + Wednesday, from Monday 2026-03-02.
    const r = rule({ type: 'weekly', anchor: '2026-03-02', interval: 2, weekdays: [1, 3] });
    const days = nextOccurrences(r, at(2026, 3, 1, 0, 0, -5), 4).map((o) =>
      new Date(o.triggerAt * 1000).toISOString().slice(0, 10),
    );
    expect(days).toEqual(['2026-03-02', '2026-03-04', '2026-03-16', '2026-03-18']);
  });

  it('a monthly "day 31" falls back to the last day of a short month, and says so', () => {
    const r = rule({ type: 'monthly', anchor: '2026-01-31', day: 31 });
    const feb = occurrencesInRange(r, at(2026, 2, 1, 0, 0, -5), at(2026, 3, 1, 0, 0, -5));
    expect(feb).toEqual([{ triggerAt: at(2026, 2, 28, 9, 0, -5), clamped: true }]);
    expect(clampInfo(r, feb[0].triggerAt)).toEqual({ clamped: true, intendedDay: 31 });
  });

  it('a monthly "last day" lands on the 30th / 31st / 29th without clamping', () => {
    const r = rule({ type: 'monthly', anchor: '2028-01-15', monthlyMode: 'last' });
    const days = nextOccurrences(r, at(2028, 1, 1, 0, 0, -5), 3).map((o) => [
      new Date(o.triggerAt * 1000).toISOString().slice(0, 10),
      o.clamped,
    ]);
    expect(days).toEqual([
      ['2028-01-31', false],
      ['2028-02-29', false],
      ['2028-03-31', false],
    ]);
  });

  it('a yearly Feb 29 rings on Feb 28 in a non-leap year', () => {
    const r = rule({ type: 'yearly', anchor: '2028-02-29', month: 2, yday: 29 });
    const next = nextOccurrenceAfter(r, at(2028, 3, 1, 0, 0, -5));
    expect(next).toEqual({ triggerAt: at(2029, 2, 28, 9, 0, -5), clamped: true });
  });

  it('acknowledging collapses missed occurrences into the next future one', () => {
    const r = rule({ type: 'daily', anchor: '2026-07-01' });
    // A week of missed dailies: the next one after "now" (July 15, 12:00) is
    // July 16, 09:00.
    expect(nextOccurrenceAfter(r, at(2026, 7, 15, 12, 0, -4)).triggerAt).toBe(
      at(2026, 7, 16, 9, 0, -4),
    );
  });

  it('follows the app zone: the same rule rings at 09:00 Paris time once the zone is Paris', () => {
    const r = rule({ type: 'daily', anchor: '2026-07-01' });
    setAppTz('Europe/Paris');
    // Paris is UTC+2 in July (CEST).
    expect(nextOccurrenceAfter(r, at(2026, 7, 15, 12, 0, 2)).triggerAt).toBe(
      at(2026, 7, 16, 9, 0, 2),
    );
  });

  it('describes a rule in English and in French', () => {
    const r = rule({ type: 'weekly', anchor: '2026-03-02', weekdays: [1, 3] });
    expect(describeRule(r, 'en')).toBe('Weekly on Mon, Wed');
    expect(describeRule(r, 'fr')).toMatch(/^Chaque semaine : lun\.?, mer\.?$/);
    expect(describeRule(rule({ type: 'daily', anchor: '2026-03-02' }), 'fr')).toBe(
      'Tous les jours',
    );
  });

  it('describes a rule in German, Spanish and Japanese, with their own date names', () => {
    const weekly = rule({ type: 'weekly', anchor: '2026-03-02', weekdays: [1, 3] });
    expect(describeRule(weekly, 'de')).toMatch(/^Wöchentlich am Mo\.?, Mi\.?$/);
    expect(describeRule(weekly, 'es')).toMatch(/^Cada semana: lun\.?, mié\.?$/);
    // Japanese lists with 「、」, not the English ", ".
    expect(describeRule(weekly, 'ja')).toMatch(/^毎週月(曜日)?、水(曜日)?$/);
    // A language the app does not have: English.
    expect(describeRule(weekly, 'it')).toBe('Weekly on Mon, Wed');
    expect(intlLocale('ja')).toBe('ja-JP');
    expect(intlLocale('it')).toBe('en-US');
  });
});
