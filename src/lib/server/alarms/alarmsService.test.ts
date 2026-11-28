// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// Unit tests for the alarm rules (alarmsService), against a THROWAWAY SQLite
// database:
// TWEAKABLE_APP_DIR points at a temp folder, so the real data.db is never
// touched (db.ts reads it to place data.db). The clock is faked (Date only) so
// "now" is fixed and the tests are deterministic.
//
// These guard the NEVER-MISS guarantee: a fired alarm stays pending until it is
// acknowledged, deferred or deleted - across a restart too - and moving an
// alarm re-arms it.
//==============================================================================

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ContextServer } from '../context';
import { closeDb, getDbClient } from '../db';
import {
  RETENTION_DAYS,
  acknowledgeAlarmById,
  createAlarm,
  deferAlarm,
  listAlarmsInRange,
  listPendingAlarms,
  listRecurringAlarms,
  nowSecs,
  removeAlarm,
  updateAlarm,
} from './alarmsService';
import { purgeOldAlarms } from './alarmsRepository';
import { setAppTz } from '$lib/common/tz';
import { applyTimezone, getTimezoneState, saveTimezone } from '../settings/settingsService';

/**
 * 2026-07-15 12:00:00 Eastern (EDT, UTC-4) = 16:00:00 UTC.
 */
const NOW = Date.UTC(2026, 6, 15, 16, 0, 0);
const NOW_S = NOW / 1000;
const HOUR = 3600;
const DAY = 86_400;

let tmpDir: string;
const context = ContextServer.createBasic('en');

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'tweakable-alarms-unit-'));
  process.env.TWEAKABLE_APP_DIR = tmpDir;
});

afterAll(() => {
  closeDb(); // Windows cannot delete the folder while data.db is still open
  rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  // The times below are Eastern; the time zone tests change it and the next
  // test starts over.
  setAppTz('America/Toronto');
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  getDbClient(context).exec('DELETE FROM alarms');
});

afterEach(() => {
  vi.useRealTimers();
});

const oneShot = (title: string, triggerAt: number) => ({
  title,
  description: '',
  triggerAt,
  recurrence: '',
});

describe('alarms: create + validate', () => {
  it('trims and stores an alarm', async () => {
    const a = await createAlarm(context, {
      title: '  Dentist  ',
      description: ' bring the card ',
      triggerAt: NOW_S + HOUR,
      recurrence: '',
    });
    expect(a).toMatchObject({
      title: 'Dentist',
      description: 'bring the card',
      acknowledgedAt: null,
    });
    expect((await listAlarmsInRange(context, NOW_S, NOW_S + DAY)).map((x) => x.id)).toEqual([a.id]);
  });

  it('refuses a blank title, a bad instant and an unreadable repeat rule', async () => {
    await expect(createAlarm(context, oneShot('   ', NOW_S))).rejects.toThrow('title');
    await expect(createAlarm(context, oneShot('x', Number.NaN))).rejects.toThrow();
    await expect(
      createAlarm(context, { ...oneShot('x', NOW_S), recurrence: '{"type":"hourly"}' }),
    ).rejects.toThrow();
  });
});

describe('alarms: the never-miss guarantee', () => {
  it('a fired alarm stays pending until acknowledged - even across a restart', async () => {
    const past = await createAlarm(context, oneShot('Missed while off', NOW_S - 3 * DAY));
    const future = await createAlarm(context, oneShot('Later', NOW_S + HOUR));
    expect((await listPendingAlarms(context)).map((a) => a.id)).toEqual([past.id]);

    closeDb(); // a "restart": the next query reopens data.db
    expect((await listPendingAlarms(context)).map((a) => a.id)).toEqual([past.id]);

    await acknowledgeAlarmById(context, past.id);
    expect(await listPendingAlarms(context)).toEqual([]);

    // Time passes: the other one fires.
    vi.setSystemTime(NOW + 2 * HOUR * 1000);
    expect((await listPendingAlarms(context)).map((a) => a.id)).toEqual([future.id]);
  });

  it('moving an alarm re-arms it; editing only its title keeps the acknowledgement', async () => {
    const a = await createAlarm(context, oneShot('Standup', NOW_S - HOUR));
    await acknowledgeAlarmById(context, a.id);
    await updateAlarm(context, a.id, oneShot('Daily standup', NOW_S - HOUR));
    expect(await listPendingAlarms(context)).toEqual([]);

    const moved = await updateAlarm(context, a.id, oneShot('Daily standup', NOW_S - 60));
    expect(moved.acknowledgedAt).toBeNull();
    expect((await listPendingAlarms(context)).map((x) => x.id)).toEqual([a.id]);
  });

  it('acknowledging a recurring alarm advances it to its next occurrence', async () => {
    // Daily at 09:00 Eastern since July 1st; its stored occurrence (today
    // 09:00) has fired.
    const rule = JSON.stringify({ type: 'daily', hour: 9, minute: 0, anchor: '2026-07-01' });
    const today9 = Date.UTC(2026, 6, 15, 13, 0, 0) / 1000; // 09:00 EDT
    const a = await createAlarm(context, { ...oneShot('Pills', today9), recurrence: rule });
    expect((await listPendingAlarms(context)).map((x) => x.id)).toEqual([a.id]);

    const advanced = await acknowledgeAlarmById(context, a.id);
    expect(advanced.triggerAt).toBe(today9 + DAY); // tomorrow 09:00
    expect(advanced.acknowledgedAt).toBeNull();
    expect(await listPendingAlarms(context)).toEqual([]);
    expect((await listRecurringAlarms(context)).map((x) => x.id)).toEqual([a.id]);
  });

  it('a deferred one-shot moves in place; a deferred series leaves one reminder', async () => {
    const one = await createAlarm(context, oneShot('Call back', NOW_S - 60));
    await deferAlarm(context, one.id, 10 * 60);
    expect(await listPendingAlarms(context)).toEqual([]);
    const moved = await listAlarmsInRange(context, NOW_S, NOW_S + DAY);
    expect(moved.map((x) => [x.id, x.triggerAt])).toEqual([[one.id, NOW_S + 10 * 60]]);

    const rule = JSON.stringify({ type: 'daily', hour: 11, minute: 0, anchor: '2026-07-01' });
    const today11 = Date.UTC(2026, 6, 15, 15, 0, 0) / 1000;
    const series = await createAlarm(context, { ...oneShot('Walk', today11), recurrence: rule });
    await deferAlarm(context, series.id, HOUR);
    expect(await listPendingAlarms(context)).toEqual([]);
    const all = await listAlarmsInRange(context, 0, NOW_S + 2 * DAY);
    expect(
      all.filter((x) => x.title === 'Walk').map((x) => [x.triggerAt, x.recurrence !== '']),
    ).toEqual([
      [NOW_S + HOUR, false], // the reminder
      [today11 + DAY, true], // the series, on schedule
    ]);
    await expect(deferAlarm(context, one.id, 0)).rejects.toThrow();
  });

  it('a deleted alarm is gone; deleting it again is harmless', async () => {
    const a = await createAlarm(context, oneShot('Temp', NOW_S - 60));
    await removeAlarm(context, a.id);
    await removeAlarm(context, a.id);
    expect(await listPendingAlarms(context)).toEqual([]);
    await expect(acknowledgeAlarmById(context, a.id)).rejects.toThrow('no longer exists');
  });

  it('only old ACKNOWLEDGED one-shots are purged, never a pending or a recurring one', async () => {
    const db = getDbClient(context);
    const old = NOW_S - (RETENTION_DAYS + 5) * DAY;
    const rule = JSON.stringify({ type: 'daily', hour: 9, minute: 0, anchor: '2020-01-01' });
    db.prepare(
      `INSERT INTO alarms (title, trigger_at, acknowledged_at, recurrence) VALUES
        ('old acked', ?, ?, ''), ('old pending', ?, NULL, ''), ('recent acked', ?, ?, ''),
        ('old series', ?, ?, ?)`,
    ).run(old, old + 60, old, NOW_S - DAY, NOW_S - DAY + 60, old, old + 60, rule);
    expect(await purgeOldAlarms(context, NOW_S - RETENTION_DAYS * DAY)).toBe(1);
    expect((await listAlarmsInRange(context, 0, NOW_S)).map((a) => a.title)).toEqual([
      'old pending',
      'old series',
      'recent acked',
    ]);
  });
});

describe('alarms: the server clock', () => {
  it('is whole unix seconds', () => {
    expect(nowSecs()).toBe(NOW_S);
  });
});

describe('alarms: the time zone', () => {
  const forgetZone = () =>
    getDbClient(context).exec("DELETE FROM settings WHERE key IN ('timezone', 'tzApplied')");
  const savedTZ = process.env.TZ;

  beforeEach(forgetZone);
  afterEach(() => {
    if (savedTZ === undefined) delete process.env.TZ;
    else process.env.TZ = savedTZ;
  });

  // NOW = July 15, 12:00 Eastern = 18:00 Paris (UTC+2 in July).
  const daily = (hour: number) =>
    JSON.stringify({ type: 'daily', hour, minute: 0, anchor: '2026-07-01' });

  it('a change re-times the repeating alarms still to come; a ringing one and one-shots stay', async () => {
    await applyTimezone(context); // the zone the alarms below are timed in
    await saveTimezone(context, 'America/Toronto');
    const tomorrow8 = Date.UTC(2026, 6, 16, 12, 0, 0) / 1000; // 08:00 EDT
    const today9 = Date.UTC(2026, 6, 15, 13, 0, 0) / 1000; // 09:00 EDT, ringing
    const wake = await createAlarm(context, {
      ...oneShot('Wake', tomorrow8),
      recurrence: daily(8),
    });
    const pills = await createAlarm(context, { ...oneShot('Pills', today9), recurrence: daily(9) });
    const once = await createAlarm(context, oneShot('Dentist', NOW_S + HOUR));

    const state = await saveTimezone(context, 'Europe/Paris');
    expect(state).toMatchObject({ setting: 'Europe/Paris', effective: 'Europe/Paris' });

    const at = async (id: number) =>
      (await listAlarmsInRange(context, 0, NOW_S + 3 * DAY)).find((a) => a.id === id);
    // 08:00 Paris
    expect((await at(wake.id))?.triggerAt).toBe(Date.UTC(2026, 6, 16, 6, 0, 0) / 1000);
    expect((await at(pills.id))?.triggerAt).toBe(today9); // still ringing
    expect((await at(once.id))?.triggerAt).toBe(NOW_S + HOUR); // its moment
    expect((await listPendingAlarms(context)).map((a) => a.id)).toEqual([pills.id]);

    // Acknowledging the ringing one advances it in the new zone: tomorrow 09:00
    // Paris.
    const advanced = await acknowledgeAlarmById(context, pills.id);
    expect(advanced.triggerAt).toBe(Date.UTC(2026, 6, 16, 7, 0, 0) / 1000);
  });

  it("follows this computer's zone when none is picked, and re-times once when it moves", async () => {
    process.env.TZ = 'America/Toronto';
    await applyTimezone(context);
    expect(await getTimezoneState(context)).toMatchObject({
      setting: '',
      effective: 'America/Toronto',
    });
    const tomorrow8 = Date.UTC(2026, 6, 16, 12, 0, 0) / 1000;
    const wake = await createAlarm(context, {
      ...oneShot('Wake', tomorrow8),
      recurrence: daily(8),
    });

    // The computer moved to Paris between two launches.
    process.env.TZ = 'Europe/Paris';
    expect(await applyTimezone(context)).toBe('Europe/Paris');
    const paris8 = Date.UTC(2026, 6, 16, 6, 0, 0) / 1000;
    expect((await listRecurringAlarms(context)).find((a) => a.id === wake.id)?.triggerAt).toBe(
      paris8,
    );
    // A second launch in the same zone changes nothing.
    await applyTimezone(context);
    expect((await listRecurringAlarms(context)).find((a) => a.id === wake.id)?.triggerAt).toBe(
      paris8,
    );
  });

  it('a new database only records the zone: nothing is re-timed', async () => {
    process.env.TZ = 'Europe/Paris';
    const paris8 = Date.UTC(2026, 6, 16, 6, 0, 0) / 1000;
    const wake = await createAlarm(context, { ...oneShot('Wake', paris8), recurrence: daily(8) });
    expect(await applyTimezone(context)).toBe('Europe/Paris'); // no tzApplied yet
    expect((await listRecurringAlarms(context)).find((a) => a.id === wake.id)?.triggerAt).toBe(
      paris8,
    );
  });

  it('refuses an unknown zone', async () => {
    await expect(saveTimezone(context, 'Mars/Olympus_Mons')).rejects.toThrow('time zone');
  });
});
