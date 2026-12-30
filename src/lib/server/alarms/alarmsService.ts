// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmsService.ts - business logic for alarms: validation, the server clock,
// and the rules that make up the NEVER-MISS GUARANTEE (the most important
// behaviour of this app - never regress it):
//
//   - An alarm is stored as an absolute instant (trigger_at, unix seconds UTC),
//     so a DST / clock / timezone change never moves it. All wall-clock math is
//     in the app's zone, appTz() (common/tz.ts).
//   - An alarm is PENDING (it rings and is shown) iff trigger_at <= now AND it
//     is not acknowledged, computed against this server's clock. That depends
//     only on persisted state and the current absolute time, so no alarm can be
//     missed - not by the app being closed at the trigger instant, a
//     sleep/suspend, a restart, or a time/zone/DST change.
//   - The ONLY things that clear a pending alarm are an ACKNOWLEDGE (or a
//     defer, which moves it to a new future instant) and a DELETE - all
//     persisted. An unacknowledged alarm reappears on the next launch, every
//     time.
//   - Rescheduling re-arms: moving an alarm to a new instant clears its
//     acknowledgement.
//   - A recurring alarm is ONE row whose trigger_at holds its next (or current
//     past-due) occurrence; acknowledging it ADVANCES it to the next occurrence
//     strictly after now (collapsing any missed ones into that single jump).
//
// The firing itself (sound + the alarm window + the tray) is done by the app's
// main process (electron/alarms.cjs), which polls listPendingAlarms() through
// GET /api/alarms/pending every second.
//==============================================================================

import { runInTransaction } from '../dbUtils';
import type { ContextServer } from '../context';
import type { Alarm, AlarmInput } from '$lib/common/alarms';
import { nextOccurrenceAfter, parse as parseRecurrence } from '$lib/common/recurrence';
import {
  acknowledgeAlarm,
  deleteAlarm,
  findAlarm,
  findAlarmsInRange,
  findPendingAlarms,
  findRecurringAlarms,
  insertAlarm,
  moveAlarm,
  purgeOldAlarms,
  updateAlarm as updateAlarmRow,
} from './alarmsRepository';

const DAY = 86_400;
/**
 * Finished one-shots (acknowledged) are kept this long past their instant, then
 * purged.
 */
export const RETENTION_DAYS = 30;
/**
 * The longest a defer may push an alarm (the alarm window offers up to 30
 * days).
 */
const MAX_DEFER_SECS = 366 * DAY;

/**
 * The authoritative clock for alarms: this server's, in whole unix seconds.
 */
export function nowSecs(): number {
  return Math.floor(Date.now() / 1000);
}

function toId(context: ContextServer, raw: unknown): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(
      context.t(
        'Invalid alarm id.',
        "Identifiant d'alarme invalide.",
        'Ungültige Wecker-ID.',
        'ID de alarma no válido.',
        '無効なアラームIDです。',
      ),
    );
  }
  return id;
}

async function mustFind(context: ContextServer, id: number): Promise<Alarm> {
  const alarm = await findAlarm(context, id);
  if (!alarm)
    throw new Error(
      context.t(
        'This alarm no longer exists.',
        "Cette alarme n'existe plus.",
        'Dieser Wecker existiert nicht mehr.',
        'Esta alarma ya no existe.',
        'このアラームはもう存在しません。',
      ),
    );
  return alarm;
}

/**
 * Validate + normalize what the editor sends.
 */
function cleanInput(context: ContextServer, body: any): AlarmInput {
  const title = typeof body?.title === 'string' ? body.title.trim() : '';
  if (!title) {
    throw new Error(
      context.t(
        'Enter a title for the alarm.',
        "Entrez un titre pour l'alarme.",
        'Gib einen Titel für den Wecker ein.',
        'Escribe un título para la alarma.',
        'アラームのタイトルを入力してください。',
      ),
    );
  }
  const triggerAt = Number(body?.triggerAt);
  if (!Number.isInteger(triggerAt) || triggerAt <= 0) {
    throw new Error(
      context.t(
        'Invalid date and time.',
        'Date et heure invalides.',
        'Ungültiges Datum oder ungültige Uhrzeit.',
        'Fecha y hora no válidas.',
        '無効な日時です。',
      ),
    );
  }
  const recurrence = typeof body?.recurrence === 'string' ? body.recurrence.trim() : '';
  if (recurrence && !parseRecurrence(recurrence)) {
    throw new Error(
      context.t(
        'Invalid repeat rule.',
        'Règle de répétition invalide.',
        'Ungültige Wiederholungsregel.',
        'Regla de repetición no válida.',
        '無効な繰り返しのルールです。',
      ),
    );
  }
  const description = typeof body?.description === 'string' ? body.description.trim() : '';
  return { title, description, triggerAt, recurrence };
}

/**
 * Alarms whose instant is in [start, end) (unix seconds).
 */
export async function listAlarmsInRange(
  context: ContextServer,
  start: unknown,
  end: unknown,
): Promise<Alarm[]> {
  const s = Number(start);
  const e = Number(end);
  if (!Number.isFinite(s) || !Number.isFinite(e)) {
    throw new Error(
      context.t(
        'Invalid date range.',
        'Période invalide.',
        'Ungültiger Datumsbereich.',
        'Intervalo de fechas no válido.',
        '無効な日付の範囲です。',
      ),
    );
  }
  return await findAlarmsInRange(context, Math.floor(s), Math.floor(e));
}

/**
 * Every recurring alarm (the UI expands each rule into the viewed day/month).
 */
export async function listRecurringAlarms(context: ContextServer): Promise<Alarm[]> {
  return await findRecurringAlarms(context);
}

let cleanedUp = false;

/**
 * The fired-and-unacknowledged alarms, by the server clock. The first call of
 * the process also purges old finished one-shots (see purgeOldAlarms) so the
 * table cannot grow without bound.
 */
export async function listPendingAlarms(context: ContextServer): Promise<Alarm[]> {
  if (!cleanedUp) {
    cleanedUp = true;
    try {
      const n = await purgeOldAlarms(context, nowSecs() - RETENTION_DAYS * DAY);
      if (n > 0)
        console.log(`[alarms] purged ${n} old alarm(s) (older than ${RETENTION_DAYS} days)`);
    } catch (err) {
      console.error('[alarms] startup cleanup failed:', err instanceof Error ? err.message : err);
    }
  }
  return await findPendingAlarms(context, nowSecs());
}

export async function createAlarm(context: ContextServer, body: unknown): Promise<Alarm> {
  const input = cleanInput(context, body);
  return await runInTransaction(context, async (ctx) =>
    mustFind(ctx, await insertAlarm(ctx, input)),
  );
}

/**
 * Save an edit. Moving the alarm to a new instant re-arms it (see updateAlarm
 * in the repository).
 */
export async function updateAlarm(
  context: ContextServer,
  rawId: unknown,
  body: unknown,
): Promise<Alarm> {
  const id = toId(context, rawId);
  const input = cleanInput(context, body);
  return await runInTransaction(context, async (ctx) => {
    await mustFind(ctx, id);
    await updateAlarmRow(ctx, id, input);
    return await mustFind(ctx, id);
  });
}

export async function removeAlarm(context: ContextServer, rawId: unknown): Promise<void> {
  const id = toId(context, rawId);
  await runInTransaction(context, (ctx) => deleteAlarm(ctx, id));
}

/**
 * After a time zone change (settingsService.applyTimezone): move each recurring
 * alarm still to come to its next occurrence in the app's NEW zone, so a "daily
 * 08:00" stays 08:00 on the clock. A pending one (ringing now) is left alone -
 * it rings until answered, and its acknowledge advances it in the new zone.
 * One-shots keep their instant, like a calendar's events. Call it inside a
 * transaction. Returns how many alarms moved.
 */
export async function retimeRecurringAlarms(context: ContextServer, now: number): Promise<number> {
  let moved = 0;
  for (const alarm of await findRecurringAlarms(context)) {
    if (alarm.triggerAt <= now) continue;
    const rule = parseRecurrence(alarm.recurrence);
    if (!rule) continue;
    // At or after now: an occurrence due this very second is kept, not skipped.
    const next = nextOccurrenceAfter(rule, now - 1).triggerAt;
    if (next !== alarm.triggerAt) {
      await moveAlarm(context, alarm.id, next);
      moved++;
    }
  }
  return moved;
}

/**
 * Acknowledge = stop this alarm ringing. A ONE-SHOT gets its acknowledgement
 * stamped. A RECURRING alarm is ADVANCED instead: moved to its next occurrence
 * strictly after now (in appTz()), so the series keeps firing from its single
 * row. Atomic, so a fired occurrence is never lost between the acknowledgement
 * and the reschedule.
 */
export async function acknowledgeAlarmById(context: ContextServer, rawId: unknown): Promise<Alarm> {
  const id = toId(context, rawId);
  return await runInTransaction(context, async (ctx) => {
    const alarm = await mustFind(ctx, id);
    const rule = parseRecurrence(alarm.recurrence);
    if (rule) await moveAlarm(ctx, id, nextOccurrenceAfter(rule, nowSecs()).triggerAt);
    else await acknowledgeAlarm(ctx, id, nowSecs());
    return await mustFind(ctx, id);
  });
}

/**
 * Defer = ring again `seconds` from now (from the current whole minute). A
 * ONE-SHOT is re-armed IN PLACE (moved + its acknowledgement cleared), so
 * snoozing six times leaves one row, not six. A RECURRING series cannot be
 * shoved forward for a snooze: one one-shot reminder (same title and
 * description) is created at the new time and the series is advanced as on
 * acknowledge - so a recurring alarm snoozed N times leaves exactly ONE extra
 * row (deferring that reminder again hits the one-shot path).
 */
export async function deferAlarm(
  context: ContextServer,
  rawId: unknown,
  rawSeconds: unknown,
): Promise<void> {
  const id = toId(context, rawId);
  const seconds = Number(rawSeconds);
  if (!Number.isInteger(seconds) || seconds <= 0 || seconds > MAX_DEFER_SECS) {
    throw new Error(
      context.t(
        'Invalid defer time.',
        'Délai de report invalide.',
        'Ungültige Verschiebezeit.',
        'Tiempo de aplazamiento no válido.',
        '無効な延期時間です。',
      ),
    );
  }
  await runInTransaction(context, async (ctx) => {
    const alarm = await mustFind(ctx, id);
    const triggerAt = Math.floor(nowSecs() / 60) * 60 + seconds;
    const rule = parseRecurrence(alarm.recurrence);
    if (rule) {
      await insertAlarm(ctx, {
        title: alarm.title,
        description: alarm.description,
        triggerAt,
        recurrence: '',
      });
      await moveAlarm(ctx, id, nextOccurrenceAfter(rule, nowSecs()).triggerAt);
    } else {
      await moveAlarm(ctx, id, triggerAt);
    }
  });
}
