// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarms.ts - the alarm shape shared by the backend (the database rows) and the
// UI.
//
// Times are unix SECONDS (UTC). See the alarms table in src/lib/server/db.ts
// and src/lib/server/alarms/alarmsService.ts for what each field means for the
// never-miss guarantee.
//==============================================================================

export interface Alarm {
  id: number;
  title: string;
  description: string;
  /**
   * The absolute instant it fires (for a recurring alarm: its next or current
   * past-due occurrence).
   */
  triggerAt: number;
  /**
   * When the user acknowledged it; null = not acknowledged (still pending once
   * triggerAt has passed).
   */
  acknowledgedAt: number | null;
  /**
   * The recurrence rule JSON (see recurrence.ts); '' = a one-shot.
   */
  recurrence: string;
}

/**
 * What the editor sends to create or update an alarm.
 */
export interface AlarmInput {
  title: string;
  description: string;
  triggerAt: number;
  recurrence: string;
}
