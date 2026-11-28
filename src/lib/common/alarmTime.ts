// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmTime.ts - friendly, zone-correct formatting of an alarm's trigger
// instant, shared by the main window's lists and the separate alarm window. All
// wall-clock reading is in the app's zone (appTz())
// via @internationalized/date, so it is DST-safe - see tz.ts.
//==============================================================================

import { CalendarDate, fromDate, today } from '@internationalized/date';
import { appTz } from './tz';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Relative and human up to +/-7 calendar days ("Today at 17:00", "Tomorrow at
 * 08:30", "3 days ago at 14:00"), then a plain "2026-07-29 17:00". The day
 * difference is by CALENDAR day in appTz() (local midnights), not a 24h delta,
 * and rounding absorbs the 23h/25h DST-transition days.
 */
export function friendlyWhen(triggerAt: number, lang: 'en' | 'fr'): string {
  const t = (en: string, fr: string) => (lang === 'fr' ? fr : en);
  const z = fromDate(new Date(triggerAt * 1000), appTz());
  const time = `${pad(z.hour)}:${pad(z.minute)}`;
  const diff = dayDiffFromToday(new CalendarDate(z.year, z.month, z.day));
  if (diff === 0) return t(`Today at ${time}`, `Aujourd'hui à ${time}`);
  if (diff === 1) return t(`Tomorrow at ${time}`, `Demain à ${time}`);
  if (diff === -1) return t(`Yesterday at ${time}`, `Hier à ${time}`);
  if (diff >= 2 && diff <= 7)
    return t(`In ${diff} days at ${time}`, `Dans ${diff} jours à ${time}`);
  if (diff <= -2 && diff >= -7) {
    return t(`${-diff} days ago at ${time}`, `Il y a ${-diff} jours à ${time}`);
  }
  return `${z.year}-${pad(z.month)}-${pad(z.day)} ${time}`;
}

/**
 * Whole calendar days from today (appTz()) to `day`: 0 = today, 1 = tomorrow,
 * -1 = yesterday.
 */
export function dayDiffFromToday(day: { year: number; month: number; day: number }): number {
  const target = new CalendarDate(day.year, day.month, day.day).toDate(appTz()).getTime();
  const todayMid = today(appTz()).toDate(appTz()).getTime();
  return Math.round((target - todayMid) / 86_400_000);
}

/**
 * "Yesterday" / "Today" / "Tomorrow" for a day within one calendar day of today
 * (appTz()), else null.
 */
export function relativeDayWord(
  day: { year: number; month: number; day: number },
  lang: 'en' | 'fr',
): string | null {
  const t = (en: string, fr: string) => (lang === 'fr' ? fr : en);
  const diff = dayDiffFromToday(day);
  if (diff === 0) return t('Today', "Aujourd'hui");
  if (diff === 1) return t('Tomorrow', 'Demain');
  if (diff === -1) return t('Yesterday', 'Hier');
  return null;
}
