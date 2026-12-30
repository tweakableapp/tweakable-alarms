// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Recurrence: the rule for a repeating alarm and the occurrence math around it.
//
// A recurring alarm is ONE database row (see db.ts). The trick that keeps the
// firing loop simple: the row's `trigger_at` always holds the NEXT (or current
// past-due) occurrence, so it fires like any one-shot; "acknowledge" for a
// recurring alarm is an ADVANCE (move `trigger_at` to the next occurrence).
//
// This module owns all the DST-correct occurrence arithmetic, in the app's zone
// (appTz(): the computer's, or the one picked in Settings - see tz.ts). It is
// shared: the UI expands a rule into the viewed day/month (alarmLists.ts), and
// the backend computes the next occurrence when an alarm is acknowledged
// (alarmsService.ts). The stored rule JSON carries a fixed anchor (start) date,
// so PAST occurrences can be listed too, independent of where `trigger_at` has
// advanced to.
//
// Weekday convention: 0 = Sunday .. 6 = Saturday, matching @internationalized/
// date's getDayOfWeek(..., 'en-US'). The arithmetic always uses that fixed
// 'en-US' locale (a locale decides the first day of the week); only the display
// names follow the app's language.
//==============================================================================

import {
  CalendarDate,
  CalendarDateTime,
  DateFormatter,
  type DateValue,
  endOfMonth,
  fromDate,
  getDayOfWeek,
  maxDate,
  parseDate,
  startOfWeek,
  today,
  toZoned,
} from '@internationalized/date';
import { type Lang, translate } from './i18n';
import { appTz } from './tz';

export type RecurrenceType = 'daily' | 'weekly' | 'monthly' | 'yearly';

/**
 * How a monthly rule picks its day. 'day' = a fixed day-of-month (1-31, clamped
 * to the last valid day in short months). 'first' = always the 1st. 'last' =
 * always the final day of that month (28/29/30/31 - resolved per month/year, so
 * it lands on Feb 28 or 29, Apr 30, etc.). first/last ignore `day`.
 */
export type MonthlyMode = 'day' | 'first' | 'last';

export interface Recurrence {
  type: RecurrenceType;
  /**
   * 0-23, the wall-clock time every occurrence fires at (in appTz())
   */
  hour: number;
  /**
   * 0-59
   */
  minute: number;
  /**
   * 'YYYY-MM-DD' - the series start date; display lower-bound + interval
   * alignment
   */
  anchor: string;
  /**
   * weekly (weeks) / monthly (months); daily & yearly are always 1
   */
  interval: number;
  /**
   * weekly only; 0=Sun..6=Sat
   */
  weekdays: number[];
  /**
   * monthly 'day' mode only ("on day D", 1-31)
   */
  day: number;
  /**
   * monthly only: fixed day / first / last day of month
   */
  monthlyMode: MonthlyMode;
  /**
   * yearly only (1-12)
   */
  month: number;
  /**
   * yearly only (1-31, the target day; e.g. 29 for Feb 29)
   */
  yday: number;
}

export interface Occurrence {
  /**
   * unix seconds (UTC)
   */
  triggerAt: number;
  /**
   * true when the target day did not exist and fell back to the last valid day
   */
  clamped: boolean;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function clampInt(v: unknown, lo: number, hi: number, dflt: number): number {
  const n = typeof v === 'number' ? Math.floor(v) : NaN;
  if (!Number.isFinite(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

// --- parse / serialize -----------------------------------------------------

/**
 * Parse the stored rule JSON. `''`/invalid -> null (a one-shot).
 */
export function parse(json: string): Recurrence | null {
  if (!json) return null;
  try {
    const o = JSON.parse(json) as Record<string, unknown>;
    const type = o?.type;
    if (type !== 'daily' && type !== 'weekly' && type !== 'monthly' && type !== 'yearly') {
      return null;
    }
    return {
      type,
      hour: clampInt(o.hour, 0, 23, 0),
      minute: clampInt(o.minute, 0, 59, 0),
      anchor: typeof o.anchor === 'string' ? o.anchor : '',
      interval: clampInt(o.interval, 1, 999, 1),
      weekdays: Array.isArray(o.weekdays)
        ? [
            ...new Set(
              o.weekdays.filter((w): w is number => Number.isInteger(w) && w >= 0 && w <= 6),
            ),
          ]
        : [],
      day: clampInt(o.day, 1, 31, 1),
      monthlyMode: o.monthlyMode === 'first' || o.monthlyMode === 'last' ? o.monthlyMode : 'day',
      month: clampInt(o.month, 1, 12, 1),
      yday: clampInt(o.yday, 1, 31, 1),
    };
  } catch {
    return null;
  }
}

/**
 * Serialize a rule to the compact JSON stored in the `recurrence` column,
 * keeping only the fields the type uses (so equality checks stay clean).
 */
export function serialize(r: Recurrence): string {
  const base: Record<string, unknown> = {
    type: r.type,
    hour: r.hour,
    minute: r.minute,
    anchor: r.anchor,
  };
  if (r.type === 'weekly') {
    base.interval = r.interval;
    base.weekdays = [...r.weekdays].sort((a, b) => a - b);
  } else if (r.type === 'monthly') {
    base.interval = r.interval;
    base.monthlyMode = r.monthlyMode;
    // `day` is only meaningful for the fixed-day mode; omit it for first/last
    // so the JSON (and equality checks) stay clean.
    if (r.monthlyMode === 'day') base.day = r.day;
  } else if (r.type === 'yearly') {
    base.month = r.month;
    base.yday = r.yday;
  }
  return JSON.stringify(base);
}

/**
 * 'YYYY-MM-DD' for a picked calendar date (the value stored as the anchor).
 */
export function dateToAnchor(date: DateValue): string {
  return `${date.year}-${pad2(date.month)}-${pad2(date.day)}`;
}

// --- low-level date helpers (all in appTz()) --------------------------------

function anchorDate(r: Recurrence): CalendarDate {
  try {
    const d = parseDate(r.anchor);
    return new CalendarDate(d.year, d.month, d.day);
  } catch {
    const t = today(appTz());
    return new CalendarDate(t.year, t.month, t.day);
  }
}

/**
 * Absolute unix seconds for a wall-clock date+time in appTz() (DST-aware).
 */
function toSecs(date: CalendarDate, hour: number, minute: number): number {
  const dt = new CalendarDateTime(date.year, date.month, date.day, hour, minute);
  return Math.floor(toZoned(dt, appTz()).toDate().getTime() / 1000);
}

/**
 * The calendar date (in appTz()) an instant falls on.
 */
function calDateOf(secs: number): CalendarDate {
  const z = fromDate(new Date(secs * 1000), appTz());
  return new CalendarDate(z.year, z.month, z.day);
}

/**
 * Whole-day difference between two dates (round absorbs 23h/25h DST days).
 */
function daysBetween(a: CalendarDate, b: CalendarDate): number {
  return Math.round((b.toDate(appTz()).getTime() - a.toDate(appTz()).getTime()) / 86_400_000);
}

function daysInMonth(year: number, month: number): number {
  return endOfMonth(new CalendarDate(year, month, 1)).day;
}

/**
 * Is `d` an on-pattern weekly occurrence for the rule?
 */
function weeklyMatches(r: Recurrence, anchor: CalendarDate, d: CalendarDate): boolean {
  if (!r.weekdays.includes(getDayOfWeek(d, 'en-US'))) return false;
  const weeks = Math.round(daysBetween(startOfWeek(anchor, 'en-US'), startOfWeek(d, 'en-US')) / 7);
  return weeks >= 0 && weeks % r.interval === 0;
}

/**
 * The occurrence date (with clamping) for monthly/yearly period index k >= 0.
 */
function periodDate(
  r: Recurrence,
  anchor: CalendarDate,
  k: number,
): Occurrence & { date: CalendarDate } {
  if (r.type === 'monthly') {
    const idx = anchor.year * 12 + (anchor.month - 1) + k * r.interval;
    const year = Math.floor(idx / 12);
    const month = (idx % 12) + 1;
    const dim = daysInMonth(year, month);
    // first/last resolve to a real day of THIS month (dim already accounts for
    // the month length + leap years), so they never clamp. Fixed-day mode
    // clamps a too-large day down to the last valid one.
    const day =
      r.monthlyMode === 'first' ? 1 : r.monthlyMode === 'last' ? dim : Math.min(r.day, dim);
    const clamped = r.monthlyMode === 'day' && r.day > dim;
    return { date: new CalendarDate(year, month, day), clamped, triggerAt: 0 };
  }
  // yearly
  const year = anchor.year + k;
  const dim = daysInMonth(year, r.month);
  const day = Math.min(r.yday, dim);
  return { date: new CalendarDate(year, r.month, day), clamped: r.yday > dim, triggerAt: 0 };
}

// --- public occurrence queries ---------------------------------------------

/**
 * Every occurrence whose instant is in the half-open window `[startSec,
 * endSec)`, ascending. Bounded below by the anchor so days before the series
 * started never appear. Expands a recurring alarm onto each of its days in the
 * day/month list.
 */
export function occurrencesInRange(r: Recurrence, startSec: number, endSec: number): Occurrence[] {
  const anchor = anchorDate(r);
  const anchorSecs = toSecs(anchor, r.hour, r.minute);
  const lo = Math.max(startSec, anchorSecs);
  const out: Occurrence[] = [];
  if (endSec <= lo) return out;

  if (r.type === 'daily' || r.type === 'weekly') {
    // Day-by-day scan. Start a day before the range (or the anchor, whichever
    // is later) and let the `>= lo` filter trim the edge; a day/month window is
    // at most ~32 iterations.
    let d = maxDate(anchor, calDateOf(startSec).subtract({ days: 1 })) as CalendarDate;
    for (let i = 0; i < 400; i++) {
      const secs = toSecs(d, r.hour, r.minute);
      if (secs >= endSec) break;
      if (secs >= lo && (r.type === 'daily' || weeklyMatches(r, anchor, d))) {
        out.push({ triggerAt: secs, clamped: false });
      }
      d = d.add({ days: 1 });
    }
    return out;
  }

  // monthly / yearly: sparse, so step whole periods (with a fast-forward).
  let k = Math.max(0, startPeriod(r, anchor, startSec) - 1);
  for (let i = 0; i < 64; i++, k++) {
    const occ = periodDate(r, anchor, k);
    const secs = toSecs(occ.date, r.hour, r.minute);
    if (secs >= endSec) break;
    if (secs >= lo) out.push({ triggerAt: secs, clamped: occ.clamped });
  }
  return out;
}

/**
 * A period index near a target instant, so period scans don't start at k=0 for
 * a years-old anchor.
 */
function startPeriod(r: Recurrence, anchor: CalendarDate, secs: number): number {
  const rs = calDateOf(secs);
  if (r.type === 'monthly') {
    const anchorIdx = anchor.year * 12 + (anchor.month - 1);
    const startIdx = rs.year * 12 + (rs.month - 1);
    return Math.floor((startIdx - anchorIdx) / r.interval);
  }
  return rs.year - anchor.year; // yearly
}

/**
 * Shared engine for firstOccurrence / nextOccurrenceAfter: the earliest
 * on-pattern occurrence at/after `threshold` (>= anchor). `strict` makes it
 * strictly after.
 */
function nextFrom(r: Recurrence, threshold: number, strict: boolean): Occurrence {
  const anchor = anchorDate(r);
  const anchorSecs = toSecs(anchor, r.hour, r.minute);
  const lo = Math.max(strict ? threshold + 1 : threshold, anchorSecs);

  if (r.type === 'daily' || r.type === 'weekly') {
    let d = maxDate(anchor, calDateOf(lo).subtract({ days: 1 })) as CalendarDate;
    for (let i = 0; i < 800; i++) {
      const secs = toSecs(d, r.hour, r.minute);
      if (secs >= lo && (r.type === 'daily' || weeklyMatches(r, anchor, d))) {
        return { triggerAt: secs, clamped: false };
      }
      d = d.add({ days: 1 });
    }
    return { triggerAt: anchorSecs, clamped: false }; // unreachable in practice
  }

  let k = Math.max(0, startPeriod(r, anchor, lo) - 1);
  for (let i = 0; i < 600; i++, k++) {
    const occ = periodDate(r, anchor, k);
    const secs = toSecs(occ.date, r.hour, r.minute);
    if (secs >= lo) return { triggerAt: secs, clamped: occ.clamped };
  }
  return { triggerAt: anchorSecs, clamped: false }; // unreachable in practice
}

/**
 * The first occurrence to store as a new/edited recurring alarm's `trigger_at`:
 * the earliest on-pattern occurrence at or after the current minute. So a
 * "daily 09:00" created at 15:00 starts tomorrow, and a recurring alarm is
 * never born in the past (it auto-satisfies the not-in-the-past rule).
 */
export function firstOccurrence(r: Recurrence): number {
  const nowFloor = Math.floor(Date.now() / 1000 / 60) * 60;
  return nextFrom(r, nowFloor, false).triggerAt;
}

/**
 * The occurrence to advance to on acknowledge: the next one strictly after
 * `nowSecs`. This COLLAPSES any missed occurrences - a week of missed dailies
 * becomes a single jump to the next future day (on purpose: one ring, not
 * seven).
 */
export function nextOccurrenceAfter(r: Recurrence, nowSecs: number): Occurrence {
  return nextFrom(r, nowSecs, true);
}

/**
 * The next `count` occurrences at or after `fromSec` (never before the anchor),
 * ascending. The "Next alarms" list uses it to expand a recurring alarm into
 * its upcoming occurrences from now, independent of any day/month window. Scans
 * are bounded so a sparse rule (yearly) or a long weekly interval still
 * terminates.
 */
export function nextOccurrences(r: Recurrence, fromSec: number, count: number): Occurrence[] {
  const out: Occurrence[] = [];
  if (count <= 0) return out;
  const anchor = anchorDate(r);
  const anchorSecs = toSecs(anchor, r.hour, r.minute);
  const lo = Math.max(fromSec, anchorSecs);

  if (r.type === 'daily' || r.type === 'weekly') {
    // Day-by-day scan from just before `lo`. A weekly rule with a large
    // interval can skip many days between hits, so the cap is generous (~11
    // years of days) yet always terminates.
    let d = maxDate(anchor, calDateOf(lo).subtract({ days: 1 })) as CalendarDate;
    for (let i = 0; i < 4000 && out.length < count; i++) {
      const secs = toSecs(d, r.hour, r.minute);
      if (secs >= lo && (r.type === 'daily' || weeklyMatches(r, anchor, d))) {
        out.push({ triggerAt: secs, clamped: false });
      }
      d = d.add({ days: 1 });
    }
    return out;
  }

  // monthly / yearly: step whole periods (with a fast-forward to near `lo`).
  let k = Math.max(0, startPeriod(r, anchor, lo) - 1);
  for (let i = 0; i < 2000 && out.length < count; i++, k++) {
    const occ = periodDate(r, anchor, k);
    const secs = toSecs(occ.date, r.hour, r.minute);
    if (secs >= lo) out.push({ triggerAt: secs, clamped: occ.clamped });
  }
  return out;
}

/**
 * Whether the given stored occurrence fell back to the last valid day because
 * the target date did not exist that period (yearly Feb 29 in a non-leap year;
 * monthly "day 31" in a short month), plus the intended day-of-month, so the UI
 * can explain it when the alarm fires.
 */
export function clampInfo(
  r: Recurrence,
  triggerAt: number,
): { clamped: boolean; intendedDay: number } {
  if (r.type === 'monthly') {
    // first/last always land on a day that exists, so they never clamp.
    if (r.monthlyMode !== 'day') return { clamped: false, intendedDay: 0 };
    const z = calDateOf(triggerAt);
    return { clamped: r.day > daysInMonth(z.year, z.month), intendedDay: r.day };
  }
  if (r.type === 'yearly') {
    const z = calDateOf(triggerAt);
    return { clamped: r.yday > daysInMonth(z.year, r.month), intendedDay: r.yday };
  }
  return { clamped: false, intendedDay: 0 };
}

// --- display name helpers (Intl, like the calendar's own weekday/month names)
//     --

/**
 * The Intl locale for the app's language (English for one it does not know).
 * fr-CA (not fr-FR) so French keeps the Sunday-first week of en-US. The month
 * calendar's first weekday is the user's own pick (Settings > General > Date
 * and time, passed as `weekStartsOn`), not this locale's.
 */
export function intlLocale(lang: Lang): string {
  return (
    ({ fr: 'fr-CA', de: 'de-DE', es: 'es-ES', ja: 'ja-JP' } as Record<string, string>)[lang] ??
    'en-US'
  );
}

/**
 * a known Sunday
 */
const REF_SUNDAY = new CalendarDate(2024, 1, 7);

/**
 * Display name for weekday index 0=Sun..6=Sat.
 */
export function weekdayName(index: number, lang: Lang, style: 'short' | 'long' = 'short'): string {
  const d = REF_SUNDAY.add({ days: index });
  return new DateFormatter(intlLocale(lang), { weekday: style, timeZone: appTz() }).format(
    d.toDate(appTz()),
  );
}

/**
 * Display name for month 1=Jan..12=Dec.
 */
function monthName(month: number, lang: Lang): string {
  return new DateFormatter(intlLocale(lang), { month: 'long', timeZone: appTz() }).format(
    new CalendarDate(2024, month, 1).toDate(appTz()),
  );
}

/**
 * A short human summary of the rule ("Repeats daily", "Weekly on Mon, Wed").
 */
export function describe(r: Recurrence, lang: Lang): string {
  switch (r.type) {
    case 'daily':
      return translate(
        lang,
        'Repeats daily',
        'Tous les jours',
        'Täglich',
        'Se repite cada día',
        '毎日繰り返し',
      );
    case 'weekly': {
      // The weekdays as each language lists them (Japanese with 、).
      const names = [...r.weekdays].sort((a, b) => a - b).map((w) => weekdayName(w, lang));
      const days = { comma: names.join(', '), ja: names.join('、') };
      return r.interval === 1
        ? translate(
            lang,
            `Weekly on ${days.comma}`,
            `Chaque semaine : ${days.comma}`,
            `Wöchentlich am ${days.comma}`,
            `Cada semana: ${days.comma}`,
            `毎週${days.ja}`,
          )
        : translate(
            lang,
            `Every ${r.interval} weeks on ${days.comma}`,
            `Toutes les ${r.interval} semaines : ${days.comma}`,
            `Alle ${r.interval} Wochen am ${days.comma}`,
            `Cada ${r.interval} semanas: ${days.comma}`,
            `${r.interval}週ごとの${days.ja}`,
          );
    }
    case 'monthly': {
      if (r.monthlyMode === 'first') {
        return r.interval === 1
          ? translate(
              lang,
              'Monthly on the first day',
              'Chaque mois, le premier jour',
              'Monatlich am ersten Tag',
              'Cada mes, el primer día',
              '毎月1日',
            )
          : translate(
              lang,
              `Every ${r.interval} months on the first day`,
              `Tous les ${r.interval} mois, le premier jour`,
              `Alle ${r.interval} Monate am ersten Tag`,
              `Cada ${r.interval} meses, el primer día`,
              `${r.interval}か月ごとの1日`,
            );
      }
      if (r.monthlyMode === 'last') {
        return r.interval === 1
          ? translate(
              lang,
              'Monthly on the last day',
              'Chaque mois, le dernier jour',
              'Monatlich am letzten Tag',
              'Cada mes, el último día',
              '毎月末日',
            )
          : translate(
              lang,
              `Every ${r.interval} months on the last day`,
              `Tous les ${r.interval} mois, le dernier jour`,
              `Alle ${r.interval} Monate am letzten Tag`,
              `Cada ${r.interval} meses, el último día`,
              `${r.interval}か月ごとの末日`,
            );
      }
      return r.interval === 1
        ? translate(
            lang,
            `Monthly on day ${r.day}`,
            `Chaque mois, le ${r.day}`,
            `Monatlich am ${r.day}.`,
            `Cada mes, el día ${r.day}`,
            `毎月${r.day}日`,
          )
        : translate(
            lang,
            `Every ${r.interval} months on day ${r.day}`,
            `Tous les ${r.interval} mois, le ${r.day}`,
            `Alle ${r.interval} Monate am ${r.day}.`,
            `Cada ${r.interval} meses, el día ${r.day}`,
            `${r.interval}か月ごとの${r.day}日`,
          );
    }
    case 'yearly': {
      const month = monthName(r.month, lang);
      return translate(
        lang,
        `Yearly on ${month} ${r.yday}`,
        `Chaque année, le ${r.yday} ${month}`,
        `Jährlich am ${r.yday}. ${month}`,
        `Cada año, el ${r.yday} de ${month}`,
        `毎年${month}${r.yday}日`,
      );
    }
  }
}
