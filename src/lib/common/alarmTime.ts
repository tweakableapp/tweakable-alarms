// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmTime.ts - friendly, zone-correct formatting of an alarm's trigger
// instant, shared by the main window's lists and the separate alarm window. All
// wall-clock reading is in the app's zone (appTz())
// via @internationalized/date, so it is DST-safe - see tz.ts.
//==============================================================================

import { CalendarDate, fromDate, today } from '@internationalized/date';
import { type Lang, translate } from './i18n';
import { appTz } from './tz';

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Relative and human up to +/-7 calendar days ("Today at 17:00", "Tomorrow at
 * 08:30", "3 days ago at 14:00"), then a plain "2026-07-29 17:00". The day
 * difference is by CALENDAR day in appTz() (local midnights), not a 24h delta,
 * and rounding absorbs the 23h/25h DST-transition days.
 */
export function friendlyWhen(triggerAt: number, lang: Lang): string {
  const z = fromDate(new Date(triggerAt * 1000), appTz());
  const time = `${pad(z.hour)}:${pad(z.minute)}`;
  // Spanish: "a la" before one o'clock, "a las" before any other hour.
  const esAt = time.startsWith('01:') ? 'a la' : 'a las';
  const diff = dayDiffFromToday(new CalendarDate(z.year, z.month, z.day));
  if (diff === 0)
    return translate(
      lang,
      `Today at ${time}`,
      `Aujourd'hui à ${time}`,
      `Heute um ${time}`,
      `Hoy ${esAt} ${time}`,
      `今日の${time}`,
    );
  if (diff === 1)
    return translate(
      lang,
      `Tomorrow at ${time}`,
      `Demain à ${time}`,
      `Morgen um ${time}`,
      `Mañana ${esAt} ${time}`,
      `明日の${time}`,
    );
  if (diff === -1)
    return translate(
      lang,
      `Yesterday at ${time}`,
      `Hier à ${time}`,
      `Gestern um ${time}`,
      `Ayer ${esAt} ${time}`,
      `昨日の${time}`,
    );
  if (diff >= 2 && diff <= 7)
    return translate(
      lang,
      `In ${diff} days at ${time}`,
      `Dans ${diff} jours à ${time}`,
      `In ${diff} Tagen um ${time}`,
      `Dentro de ${diff} días ${esAt} ${time}`,
      `${diff}日後の${time}`,
    );
  if (diff <= -2 && diff >= -7) {
    return translate(
      lang,
      `${-diff} days ago at ${time}`,
      `Il y a ${-diff} jours à ${time}`,
      `Vor ${-diff} Tagen um ${time}`,
      `Hace ${-diff} días ${esAt} ${time}`,
      `${-diff}日前の${time}`,
    );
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
  lang: Lang,
): string | null {
  const diff = dayDiffFromToday(day);
  if (diff === 0) return translate(lang, 'Today', "Aujourd'hui", 'Heute', 'Hoy', '今日');
  if (diff === 1) return translate(lang, 'Tomorrow', 'Demain', 'Morgen', 'Mañana', '明日');
  if (diff === -1) return translate(lang, 'Yesterday', 'Hier', 'Gestern', 'Ayer', '昨日');
  return null;
}
