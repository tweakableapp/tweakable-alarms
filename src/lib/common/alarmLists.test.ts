// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Unit tests: the rows of the home page's two lists (alarmLists.ts) - pure, no
// database.
//==============================================================================

import { beforeEach, describe, expect, it } from 'vitest';
import type { Alarm } from './alarms';
import { nextAlarmItems, windowItems } from './alarmLists';
import { setAppTz } from './tz';

const DAY = 86_400;
/**
 * 2026-07-15 00:00 UTC.
 */
const T0 = Date.UTC(2026, 6, 15) / 1000;
const daily = (hour: number) =>
  JSON.stringify({ type: 'daily', hour, minute: 0, anchor: '2026-07-01' });

function alarm(id: number, title: string, triggerAt: number, recurrence = ''): Alarm {
  return { id, title, description: '', triggerAt, acknowledgedAt: null, recurrence };
}

describe('alarmLists', () => {
  // The rules below are read in the app's zone: UTC here, whatever this
  // computer's zone.
  beforeEach(() => setAppTz('UTC'));

  it('lists a window: its one-shots plus each occurrence of a repeating alarm, by time', () => {
    const once = alarm(1, 'Dentist', T0 + 14 * 3600);
    const pills = alarm(2, 'Pills', T0 + 9 * 3600, daily(9));
    const rows = windowItems([once], [pills], T0, T0 + 2 * DAY);
    expect(rows.map((r) => [r.id, r.triggerAt - T0, r.recurring])).toEqual([
      [2, 9 * 3600, true],
      [1, 14 * 3600, false],
      [2, DAY + 9 * 3600, true],
    ]);
    // One key per occurrence.
    expect(new Set(rows.map((r) => r.key)).size).toBe(3);
  });

  it('lists the next N occurrences from now, a daily alarm filling several rows', () => {
    const now = T0 + 10 * 3600;
    const later = alarm(1, 'Dentist', T0 + 3 * DAY);
    const pills = alarm(2, 'Pills', T0 + DAY + 9 * 3600, daily(9));
    const rows = nextAlarmItems([later], [pills], now, 4);
    expect(rows.map((r) => [r.id, r.triggerAt - T0])).toEqual([
      [2, DAY + 9 * 3600],
      [2, 2 * DAY + 9 * 3600],
      [1, 3 * DAY],
      [2, 3 * DAY + 9 * 3600],
    ]);
  });

  it('skips an unreadable rule', () => {
    expect(windowItems([], [alarm(3, 'Broken', T0, '{oops')], T0, T0 + DAY)).toEqual([]);
  });
});
