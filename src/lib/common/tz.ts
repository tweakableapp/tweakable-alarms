// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// tz.ts - the app's ONE timezone (shared by the backend and the UI).
//
// The app operates entirely in this zone: the computer's own timezone by
// default, or the one picked in Settings > General > Time zone
// (settingsService.ts resolves it). Each process sets it once at startup - the
// backend in hooks.server.ts (init), the pages in +layout.svelte from the
// layout data - and again when the setting changes, so everything (the UI, the
// recurrence math, the backend's acknowledge / defer) reads the SAME zone
// through appTz().
//
// Alarms are stored as absolute unix instants, and every wall-clock <-> instant
// conversion goes through this zone via @internationalized/date (DST-aware):
// `toZoned(new CalendarDateTime(...), appTz()).toDate()` to build an instant,
// `fromDate(date, appTz())` to read one back, and every DateFormatter gets
// `timeZone: appTz()`. So a stored alarm never shifts when daylight saving
// starts or ends. NEVER call getLocalTimeZone() and never use JS Date
// wall-clock methods (getHours / setHours / getFullYear / ...) for alarm times:
// those read the zone of whatever process runs them, not the app's zone.
//==============================================================================

let current: string | null = null;

/**
 * True when `zone` is an IANA time zone name this runtime knows.
 */
export function isValidTz(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * This computer's time zone (the process's own), or UTC when it cannot be told.
 */
export function systemTz(): string {
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return isValidTz(zone) ? zone : 'UTC';
}

/**
 * The app's zone: the one set with setAppTz(), else this computer's.
 */
export function appTz(): string {
  return current ?? systemTz();
}

/**
 * Set the app's zone for this process (an invalid zone falls back to this
 * computer's).
 */
export function setAppTz(zone: string): void {
  current = isValidTz(zone) ? zone : systemTz();
}

/**
 * Every IANA zone this runtime knows, for the Settings picker (empty when it
 * cannot list them).
 */
export function allTimeZones(): string[] {
  try {
    return (Intl as any).supportedValuesOf('timeZone') as string[];
  } catch {
    return [];
  }
}
