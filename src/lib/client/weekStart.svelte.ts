// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license

/**
 * The calendar's first day of the week (Settings > General > Date and time),
 * shared by every calendar in the window: 0 = Sunday, 1 = Monday. Seeded by
 * +layout.svelte from the server (+layout.server.ts), switched live by the
 * Settings modal (which also saves it, /api/settings/week-start). Display only:
 * the weekly repeat rules keep their own Sunday-first week arithmetic
 * (recurrence.ts).
 */
export const weekStartPref = $state<{ value: 0 | 1 }>({ value: 0 });

/**
 * The weekday indices (0=Sun..6=Sat) in display order, starting on the chosen
 * first day.
 */
export function orderedWeekdays(): number[] {
  return Array.from({ length: 7 }, (_, i) => (i + weekStartPref.value) % 7);
}
