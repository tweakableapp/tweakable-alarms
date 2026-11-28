// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmLists.ts - the rows of the home page's two alarm lists, built from the
// backend's alarms. A one-shot is one row; a repeating alarm (ONE database row)
// is expanded into a row per occurrence, so it shows on each of its days.
//==============================================================================

import type { Alarm } from './alarms';
import { nextOccurrences, occurrencesInRange, parse as parseRecurrence } from './recurrence';

/**
 * One row: a one-shot, or one occurrence of a repeating alarm. `id` is the
 * alarm (selecting any occurrence edits the series); `key` (id + instant) is
 * unique per occurrence.
 */
export interface ListItem {
  id: number;
  key: string;
  title: string;
  triggerAt: number;
  recurring: boolean;
}

function row(a: Alarm, triggerAt: number, recurring: boolean): ListItem {
  return { id: a.id, key: `${a.id}:${triggerAt}`, title: a.title, triggerAt, recurring };
}

const byTime = (x: ListItem, y: ListItem) => x.triggerAt - y.triggerAt;

/**
 * The next `count` occurrences from `now` (unix seconds), earliest first: the
 * upcoming one-shots merged with each repeating alarm's upcoming occurrences (a
 * daily alarm can fill several rows).
 */
export function nextAlarmItems(
  oneShots: Alarm[],
  recurring: Alarm[],
  now: number,
  count: number,
): ListItem[] {
  const items = oneShots.map((a) => row(a, a.triggerAt, false));
  for (const a of recurring) {
    const rule = parseRecurrence(a.recurrence);
    if (!rule) continue;
    for (const occ of nextOccurrences(rule, now, count)) items.push(row(a, occ.triggerAt, true));
  }
  return items.sort(byTime).slice(0, count);
}

/**
 * The rows of a [start, end) window (unix seconds), earliest first: its
 * one-shots plus every repeating alarm's occurrences in it.
 */
export function windowItems(
  oneShots: Alarm[],
  recurring: Alarm[],
  start: number,
  end: number,
): ListItem[] {
  const items = oneShots.map((a) => row(a, a.triggerAt, false));
  for (const a of recurring) {
    const rule = parseRecurrence(a.recurrence);
    if (!rule) continue;
    for (const occ of occurrencesInRange(rule, start, end)) items.push(row(a, occ.triggerAt, true));
  }
  return items.sort(byTime);
}
