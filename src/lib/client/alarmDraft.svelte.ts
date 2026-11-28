// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// alarmDraft.svelte.ts - the alarm editor's state: the fields being edited
// (`fields`) beside the ones last loaded or saved (`saved`). The fields and
// their rules are in lib/common/alarmFields.ts.
//
// Dirty tracking is that pair: load() snapshots an alarm into both, edits move
// only `fields`, and `changed` is the difference. The home page loads an alarm
// ONLY on an explicit (guarded) selection - never from an effect on the
// selected alarm - so a background list refetch cannot clobber a half-typed
// edit.
//==============================================================================

import {
  type AlarmFields,
  type RepeatChoice,
  copyFields,
  emptyFields,
  rebaseFields,
  recurrenceJson,
  sameDay,
  sameFields,
  weekdayOf,
} from '$lib/common/alarmFields';

/**
 * The editor's state: `fields` (edited) beside `saved` (the last loaded / saved
 * values).
 */
export class AlarmDraft {
  fields = $state<AlarmFields>(emptyFields());
  saved = $state<AlarmFields>(emptyFields());
  readonly recurrence = $derived(recurrenceJson(this.fields));
  readonly savedRecurrence = $derived(recurrenceJson(this.saved));
  /**
   * The fields differ from the saved ones.
   */
  readonly changed = $derived(
    this.fields.title !== this.saved.title ||
      this.fields.description !== this.saved.description ||
      !sameDay(this.fields.date, this.saved.date) ||
      this.fields.hour !== this.saved.hour ||
      this.fields.minute !== this.saved.minute ||
      this.recurrence !== this.savedRecurrence,
  );

  /**
   * Start editing these values (both sides).
   */
  load(f: AlarmFields): void {
    this.saved = copyFields(f);
    this.fields = copyFields(f);
  }

  clear(): void {
    this.load(emptyFields());
  }

  /**
   * The open alarm changed elsewhere (e.g. deferred in the alarm window): the
   * untouched fields take its current values, the user's own edits stay, and
   * those values are the saved ones now (alarmFields.ts rebaseFields).
   */
  rebase(fresh: AlarmFields): void {
    // Unchanged (the usual refresh): leave the form alone, never re-render a
    // field being typed in.
    if (sameFields(fresh, this.saved)) return;
    this.fields = rebaseFields(this.fields, this.saved, fresh);
    this.saved = copyFields(fresh);
  }

  /**
   * Back to the saved values (Cancel).
   */
  revert(): void {
    this.fields = copyFields(this.saved);
  }

  /**
   * The edited values were stored: they are the saved ones now.
   */
  commit(): void {
    this.saved = copyFields(this.fields);
  }

  /**
   * Switch the repeat type. Turning on weekly with no weekday picks the date's,
   * so the rule is valid at once.
   */
  setRepeat(choice: RepeatChoice): void {
    this.fields.repeat = choice;
    if (choice === 'weekly' && this.fields.weekdays.length === 0 && this.fields.date) {
      this.fields.weekdays = [weekdayOf(this.fields.date)];
    }
  }

  /**
   * Toggle a weekday of the weekly rule (kept sorted, for a stable JSON).
   */
  toggleWeekday(w: number): void {
    const days = this.fields.weekdays;
    this.fields.weekdays = days.includes(w)
      ? days.filter((x) => x !== w)
      : [...days, w].sort((a, b) => a - b);
  }
}
