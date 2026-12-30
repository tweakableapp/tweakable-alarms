// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Unit tests for the friendly alarm times (alarmTime.ts) in each language: the
// relative day words, and each language's own logic inside a value (Spanish
// says "a la 01:00" but "a las 13:00").
//==============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAppTz } from './tz';
import { friendlyWhen, relativeDayWord } from './alarmTime';

/**
 * Unix seconds of a UTC wall-clock time.
 */
const utc = (y: number, mo: number, d: number, h: number, mi: number) =>
  Date.UTC(y, mo - 1, d, h, mi) / 1000;

describe('friendlyWhen', () => {
  beforeEach(() => {
    setAppTz('UTC');
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.UTC(2026, 6, 15, 10, 0)));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('says today / tomorrow in every language', () => {
    expect(friendlyWhen(utc(2026, 7, 15, 13, 0), 'en')).toBe('Today at 13:00');
    expect(friendlyWhen(utc(2026, 7, 16, 8, 30), 'de')).toContain('08:30');
    expect(friendlyWhen(utc(2026, 7, 15, 13, 0), 'ja')).toContain('13:00');
    expect(relativeDayWord({ year: 2026, month: 7, day: 16 }, 'es')).toBe('Mañana');
  });

  it('Spanish: "a la" at one o\'clock, "a las" otherwise', () => {
    expect(friendlyWhen(utc(2026, 7, 15, 13, 0), 'es')).toBe('Hoy a las 13:00');
    expect(friendlyWhen(utc(2026, 7, 16, 1, 15), 'es')).toBe('Mañana a la 01:15');
  });
});
