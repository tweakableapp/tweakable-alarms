// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmsRepository.ts - db access for alarms. SQL only (context first, as
// always); the rules (validation, the server clock, what "acknowledge" means
// for a recurring alarm) live in alarmsService.ts.
//==============================================================================

import { execute, getRow, getRows } from '../dbUtils';
import type { ContextServer } from '../context';
import type { Alarm } from '$lib/common/alarms';

const COLS =
  'id, title, description, trigger_at AS triggerAt, acknowledged_at AS acknowledgedAt, recurrence';

interface AlarmRow {
  id: number;
  title: string;
  description: string | null;
  triggerAt: number;
  acknowledgedAt: number | null;
  recurrence: string | null;
}

function toAlarm(row: AlarmRow): Alarm {
  return {
    id: Number(row.id),
    title: String(row.title),
    description: String(row.description ?? ''),
    triggerAt: Number(row.triggerAt),
    acknowledgedAt: row.acknowledgedAt == null ? null : Number(row.acknowledgedAt),
    recurrence: String(row.recurrence ?? ''),
  };
}

export async function findAlarm(context: ContextServer, id: number): Promise<Alarm | null> {
  const row = await getRow<AlarmRow>(context, `SELECT ${COLS} FROM alarms WHERE id = ?`, [id]);
  return row ? toAlarm(row) : null;
}

/**
 * Alarms whose trigger_at falls in the half-open window [start, end) (unix
 * seconds), earliest first.
 */
export async function findAlarmsInRange(
  context: ContextServer,
  start: number,
  end: number,
): Promise<Alarm[]> {
  const rows = await getRows<AlarmRow>(
    context,
    `SELECT ${COLS} FROM alarms WHERE trigger_at >= ? AND trigger_at < ? ORDER BY trigger_at ASC, id ASC`,
    [start, end],
  );
  return rows.map(toAlarm);
}

/**
 * The alarms that must be shown NOW: their instant has passed and they are not
 * acknowledged.
 */
export async function findPendingAlarms(context: ContextServer, now: number): Promise<Alarm[]> {
  const rows = await getRows<AlarmRow>(
    context,
    `SELECT ${COLS} FROM alarms WHERE trigger_at <= ? AND acknowledged_at IS NULL ORDER BY trigger_at ASC, id ASC`,
    [now],
  );
  return rows.map(toAlarm);
}

/**
 * Every recurring alarm (non-empty rule), earliest next occurrence first.
 */
export async function findRecurringAlarms(context: ContextServer): Promise<Alarm[]> {
  const rows = await getRows<AlarmRow>(
    context,
    `SELECT ${COLS} FROM alarms WHERE recurrence <> '' ORDER BY trigger_at ASC, id ASC`,
  );
  return rows.map(toAlarm);
}

/**
 * Insert an alarm (not acknowledged); returns its id.
 */
export async function insertAlarm(
  context: ContextServer,
  a: {
    title: string;
    description: string;
    triggerAt: number;
    recurrence: string;
  },
): Promise<number> {
  const row = await getRow<{ id: number }>(
    context,
    'INSERT INTO alarms (title, description, trigger_at, recurrence) VALUES (?, ?, ?, ?) RETURNING id',
    [a.title, a.description, a.triggerAt, a.recurrence],
  );
  return Number(row!.id);
}

/**
 * Update an alarm. Rescheduling RE-ARMS it: when trigger_at changes,
 * acknowledged_at is cleared (the CASE reads the OLD trigger_at - SQLite
 * evaluates every SET against the pre-update row), so editing only the title or
 * description keeps an existing acknowledgement.
 */
export async function updateAlarm(
  context: ContextServer,
  id: number,
  a: { title: string; description: string; triggerAt: number; recurrence: string },
): Promise<void> {
  await execute(
    context,
    `UPDATE alarms
       SET title = ?,
           description = ?,
           acknowledged_at = CASE WHEN trigger_at <> ? THEN NULL ELSE acknowledged_at END,
           trigger_at = ?,
           recurrence = ?
     WHERE id = ?`,
    [a.title, a.description, a.triggerAt, a.triggerAt, a.recurrence, id],
  );
}

/**
 * Move an alarm to a new instant and clear its acknowledgement (re-arm it), in
 * one statement.
 */
export async function moveAlarm(
  context: ContextServer,
  id: number,
  triggerAt: number,
): Promise<void> {
  await execute(context, 'UPDATE alarms SET trigger_at = ?, acknowledged_at = NULL WHERE id = ?', [
    triggerAt,
    id,
  ]);
}

/**
 * Stamp the acknowledgement (only if not already acknowledged, so the first ack
 * time is kept).
 */
export async function acknowledgeAlarm(
  context: ContextServer,
  id: number,
  now: number,
): Promise<void> {
  await execute(
    context,
    'UPDATE alarms SET acknowledged_at = ? WHERE id = ? AND acknowledged_at IS NULL',
    [now, id],
  );
}

export async function deleteAlarm(context: ContextServer, id: number): Promise<void> {
  await execute(context, 'DELETE FROM alarms WHERE id = ?', [id]);
}

/**
 * Purge finished one-shots: acknowledged AND older than `cutoff`. Never a
 * pending (still ringing) alarm, never a recurring one. Returns how many rows
 * went.
 */
export async function purgeOldAlarms(context: ContextServer, cutoff: number): Promise<number> {
  const gone = await getRows(
    context,
    `DELETE FROM alarms WHERE recurrence = '' AND acknowledged_at IS NOT NULL AND trigger_at < ? RETURNING id`,
    [cutoff],
  );
  return gone.length;
}
