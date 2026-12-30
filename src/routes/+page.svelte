<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--============================================================================
The home page: a LEFT column (the month calendar + the "Next alarms" list) and a
RIGHT column - the alarms of the selected day / month on top and, while an alarm
is selected, its editor below (the "Options" pane, with its own zoom). "+ New
alarm" opens the same form in a dialog instead. The left width, the top height
and the editor zoom are drag-resized / zoomed and persist in the app's database.

This page holds the state, the loading and the unsaved-edits guards; the pieces
live beside it: the lists in NextAlarms.svelte / AlarmList.svelte (their rows
built in $lib/common/alarmLists.ts), the form in AlarmForm.svelte, the editor's
state in AlarmDraft ($lib/client/alarmDraft.svelte.ts, its rules in
$lib/common/alarmFields.ts), the confirmations in ConfirmDialog.svelte.

Firing is NOT rendered here: a ringing alarm shows in its own small
always-on-top window (src/routes/alarm-window/+page.svelte), opened by the main
process (electron/alarms.cjs), so the user can keep working and acknowledge when
ready. This page only refreshes its lists when the pending set changes. All
alarm date math is in the app's zone (appTz(), $lib/common/tz.ts)
through @internationalized/date - never the machine's local zone.
=============================================================================-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fade } from 'svelte/transition';
  import { type DateValue, CalendarDate, DateFormatter, today } from '@internationalized/date';
  import { getAppContext } from '$lib/common/context.svelte';
  import { appTz } from '$lib/common/tz';
  import type { Alarm } from '$lib/common/alarms';
  import { relativeDayWord } from '$lib/common/alarmTime';
  import { type ListItem, nextAlarmItems, windowItems } from '$lib/common/alarmLists';
  import {
    parse as parseRecurrence,
    firstOccurrence,
    describe as describeRecurrence,
    intlLocale,
  } from '$lib/common/recurrence';
  import {
    dayOf,
    draftProblem,
    fieldsFromAlarm,
    newAlarmFields,
    sameDay,
    zonedInstant,
  } from '$lib/common/alarmFields';
  import { AlarmDraft } from '$lib/client/alarmDraft.svelte';
  import { alarmsApi } from '$lib/client/alarmsApi';
  import { tip } from '$lib/client/tooltip';
  import { appearancePrefs, followAppearancePrefs } from '$lib/client/appearancePrefs.svelte';
  import MonthCalendar from '$lib/client/MonthCalendar.svelte';
  import ContextMenu from '$lib/client/ContextMenu.svelte';
  import AlarmForm from '$lib/client/AlarmForm.svelte';
  import ConfirmDialog from '$lib/client/ConfirmDialog.svelte';
  import NextAlarms from '$lib/client/NextAlarms.svelte';
  import AlarmList from '$lib/client/AlarmList.svelte';
  import StartAtLoginNotice from '$lib/client/StartAtLoginNotice.svelte';
  import type { PageProps } from './$types';

  const { data }: PageProps = $props();
  const context = getAppContext();
  const lang = $derived(context.getCurrentLang());
  const tw = () => (typeof window !== 'undefined' ? window.tweakable : undefined);

  /**
   * --- Failed backend calls: a red pill at the bottom (dismissible) ---
   */
  let errorMsg = $state('');

  function fail(err: unknown) {
    errorMsg = err instanceof Error ? err.message : String(err);
  }

  // The alarm list in the top section (AlarmList.svelte). It lists the alarms
  // of the day selected in the calendar, or - when no day is selected - of the
  // whole month on screen.
  //
  //   selectedDay  - the calendar's selected day (undefined = "whole month").
  //   visibleMonth - the month the calendar is showing (drives the month view).
  /**
   * The app's zone, read once: a time zone change reloads the page (Settings >
   * General).
   */
  const TZ = appTz();
  let selectedDay = $state<DateValue | undefined>(today(TZ));
  let visibleMonth = $state<DateValue>(today(TZ));

  /**
   * One-shot alarms in the current window, plus (fetched whole) every recurring
   * alarm - the recurring ones are expanded into the window client-side (see
   * displayItems), so a repeating alarm shows on each of its matching days from
   * its single row.
   */
  let alarms = $state<Alarm[]>([]);
  let recurringAlarms = $state<Alarm[]>([]);

  /**
   * The "Next alarms" list (left pane, under the calendar - NextAlarms.svelte):
   * the next N upcoming alarm occurrences from NOW, always - independent of the
   * day/month selected on the calendar. It merges every upcoming one-shot with
   * each recurring alarm's upcoming occurrences, so a daily alarm can fill
   * several of the slots.
   */
  const NEXT_ALARMS_COUNT = 10;
  let upcomingOneShots = $state<Alarm[]>([]);

  let selectedNextKey = $state<string | null>(null);

  /**
   * The upcoming one-shots, over an effectively-unbounded forward horizon so
   * even a years-out one-shot is included.
   */
  async function loadUpcoming() {
    const nowSec = Math.floor(Date.now() / 1000);
    const far = nowSec + 100 * 365 * 86_400;
    try {
      upcomingOneShots = (await alarmsApi.inRange(lang, nowSec, far)).filter((a) => !a.recurrence);
    } catch (err) {
      fail(err);
    }
  }

  /**
   * The next N occurrences from now (alarmLists.ts).
   */
  const nextAlarms = $derived(
    nextAlarmItems(
      upcomingOneShots,
      recurringAlarms,
      Math.floor(Date.now() / 1000),
      NEXT_ALARMS_COUNT,
    ),
  );

  /**
   * The alarm picked in the list (the editor in the bottom section edits this
   * one).
   */
  let selectedAlarmId = $state<number | null>(null);

  /**
   * The day the list actually shows: the selected day only while it is in the
   * month on screen, otherwise none (= whole-month view). Paging to another
   * month therefore lists that whole month without disturbing the selection, so
   * paging back brings the day (and its highlight) straight back. Derived,
   * never written: the selection lives in Bits UI, and writing it from here
   * would fight the calendar's own value<->placeholder sync (paging would jump
   * back to today).
   */
  const activeDay = $derived(
    selectedDay &&
      selectedDay.year === visibleMonth.year &&
      selectedDay.month === visibleMonth.month
      ? selectedDay
      : undefined,
  );

  /**
   * The [start, end) unix-second window to list: the selected day, else the
   * visible month. `toDate(TZ)` gives that calendar date's midnight in the
   * app's zone.
   */
  const range = $derived.by(() => {
    const day = activeDay;
    if (day) {
      const start = Math.floor(day.toDate(TZ).getTime() / 1000);
      const end = Math.floor(day.add({ days: 1 }).toDate(TZ).getTime() / 1000);
      return { start, end };
    }
    const first = new CalendarDate(visibleMonth.year, visibleMonth.month, 1);
    const start = Math.floor(first.toDate(TZ).getTime() / 1000);
    const end = Math.floor(first.add({ months: 1 }).toDate(TZ).getTime() / 1000);
    return { start, end };
  });

  /**
   * Fetch the alarms of the current window. One-shots come from the range query
   * (recurring rows in the window are dropped - they are expanded from the
   * separate recurring fetch instead, so they show on every matching day, not
   * only where their stored next occurrence happens to land).
   */
  async function loadAlarms(start = range.start, end = range.end) {
    try {
      const [rows, rec] = await Promise.all([
        alarmsApi.inRange(lang, start, end),
        alarmsApi.recurring(lang),
      ]);
      alarms = rows.filter((a) => !a.recurrence);
      recurringAlarms = rec;
    } catch (err) {
      fail(err);
    }
  }

  /**
   * The list actually rendered: the window's one-shots plus every repeating
   * alarm's occurrences in it (alarmLists.ts).
   */
  const displayItems = $derived(windowItems(alarms, recurringAlarms, range.start, range.end));

  // Refetch whenever the window changes (a day picked/cleared, or the month
  // paged while in month view). Once the new day's list has loaded, run the
  // day-pick auto-select (maybeAutoSelect).
  $effect(() => {
    const { start, end } = range;
    void loadAlarms(start, end).then(maybeAutoSelect);
  });

  /**
   * Formatters for the list header's scope chip, in the app's language. Both
   * carry `timeZone: TZ` so they read the instants built with `toDate(TZ)` back
   * in the SAME zone - otherwise the machine's local zone could shift a date
   * label by a day.
   */
  const dayFmt = $derived(
    new DateFormatter(intlLocale(lang), {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      timeZone: TZ,
    }),
  );
  const monthFmt = $derived(
    new DateFormatter(intlLocale(lang), { month: 'long', year: 'numeric', timeZone: TZ }),
  );
  /**
   * The scope chip's parts, kept separate so the chip can style the relative
   * word as its own accent badge next to the plain date. `rel` is null in month
   * view and for days outside +/-1.
   */
  const scopeParts = $derived.by<{ rel: string | null; date: string }>(() => {
    const day = activeDay;
    if (!day) {
      return {
        rel: null,
        date: monthFmt.format(
          new CalendarDate(visibleMonth.year, visibleMonth.month, 1).toDate(TZ),
        ),
      };
    }
    return { rel: relativeDayWord(day, lang), date: dayFmt.format(day.toDate(TZ)) };
  });

  /**
   * Human summary of a recurring alarm's rule ("Weekly on Mon, Wed"), for the
   * repeat glyph tooltip.
   */
  function recurrenceSummary(id: number): string {
    const a = recurringAlarms.find((x) => x.id === id);
    const rule = a ? parseRecurrence(a.recurrence) : null;
    return rule ? describeRecurrence(rule, lang) : '';
  }

  /**
   * The ALARM EDITOR: the form (AlarmForm.svelte) bound to ONE AlarmDraft
   * (alarmDraft.svelte.ts: the edited fields beside the saved ones; its rules
   * in alarmFields.ts). It shows in the bottom-right "Options" pane for the
   * selected alarm, or in the New alarm dialog while creating. The pane's
   * actions bar: Delete, Cancel (revert the edits, keep the alarm) and Save
   * (enabled only while there are unsaved, valid changes); the dialog's: Cancel
   * and Create.
   */
  const selectedAlarm = $derived(
    [...alarms, ...recurringAlarms, ...upcomingOneShots].find((a) => a.id === selectedAlarmId) ??
      null,
  );
  const editor = new AlarmDraft();
  /**
   * The rendered form (the pane's or the New alarm dialog's): "+ New alarm"
   * focuses its title.
   */
  let form = $state<AlarmForm | null>(null);

  /**
   * True while composing a brand-new, not-yet-saved alarm ("+ New alarm") - in
   * the New alarm dialog; the bottom pane only ever edits an existing alarm.
   */
  let creating = $state(false);
  /**
   * The selection the New alarm dialog replaced, given back when it is
   * cancelled.
   */
  let beforeCreate: { id: number | null; nextKey: string | null } | null = null;
  const editing = $derived(creating || selectedAlarm != null);

  // Tell the Assistant where the user is (the core adds it to each request they
  // send), so "this alarm" or "this day" is understood. Ids and dates only -
  // never an alarm's title or text: the sentence goes to the AI provider with
  // every request.
  $effect(() => {
    const month = visibleMonth.toString().slice(0, 7);
    const day = selectedDay ? `day ${selectedDay.toString()} selected` : 'the whole month listed';
    const editor = creating
      ? 'the New alarm dialog is open'
      : selectedAlarm
        ? `the editor shows alarm id ${selectedAlarm.id} (${
            selectedAlarm.recurrence ? 'recurring' : 'one-shot'
          })${dirty ? ', with unsaved edits' : ''}`
        : 'no alarm is selected';
    window.tweakable?.assistant?.setContext?.(
      `The user is on the alarms screen: the calendar shows ${month} with ${day}; ${editor}.`,
    );
  });
  /**
   * The bottom "Options" pane (the editor) only exists while an existing alarm
   * is selected; otherwise the alarm list fills the whole right column.
   */
  const showEditor = $derived(editing && !creating);

  const dirty = $derived(editing && editor.changed);

  /**
   * Validation (draftProblem): the first reason the alarm cannot be saved,
   * shown inline under the form (no message for a missing date: the form always
   * has one).
   */
  const problem = $derived(
    draftProblem(editor.fields, editor.saved, creating, Math.floor(Date.now() / 1000), TZ),
  );
  const canSave = $derived(problem === null);
  const validationMsg = $derived(
    problem === 'title'
      ? context.t(
          'Enter a title for the alarm.',
          "Entrez un titre pour l'alarme.",
          'Gib einen Titel für den Wecker ein.',
          'Escribe un título para la alarma.',
          'アラームのタイトルを入力してください。',
        )
      : problem === 'weekdays'
        ? context.t(
            'Pick at least one weekday.',
            'Choisissez au moins un jour de la semaine.',
            'Wähle mindestens einen Wochentag.',
            'Elige al menos un día de la semana.',
            '曜日を1つ以上選んでください。',
          )
        : problem === 'past'
          ? context.t(
              'The date and time cannot be in the past.',
              "La date et l'heure ne peuvent pas être dans le passé.",
              'Datum und Uhrzeit dürfen nicht in der Vergangenheit liegen.',
              'La fecha y la hora no pueden estar en el pasado.',
              '過去の日時は指定できません。',
            )
          : null,
  );

  function loadDraftFrom(a: Alarm) {
    editor.load(fieldsFromAlarm(a, TZ, today(TZ)));
  }

  function clearEditor() {
    selectedAlarmId = null;
    selectedNextKey = null;
    creating = false;
    editor.clear();
  }

  /**
   * "+ New alarm": start an empty draft in the New alarm dialog. Guarded like a
   * selection change, so unsaved edits in the pane are not dropped silently
   * (the pane and the dialog share one draft). `day` is the starting date (from
   * the calendar's right-click menu on a day); when omitted it falls back to
   * the day selected on the calendar, else today - all at the current
   * wall-clock time (a valid, not-in-the-past starting point).
   */
  function requestNewAlarm(day?: DateValue) {
    const start = () => startNewAlarm(day);
    if (dirty) {
      pendingNav = start;
      discardOpen = true;
    } else {
      start();
    }
  }

  function startNewAlarm(day?: DateValue) {
    beforeCreate = { id: selectedAlarmId, nextKey: selectedNextKey };
    selectedAlarmId = null;
    selectedNextKey = null;
    creating = true;
    const startDay = day ?? selectedDay ?? today(TZ);
    editor.load(newAlarmFields(startDay, Math.floor(Date.now() / 1000), TZ));
    // Focus the title once the dialog has rendered (creating = true just
    // mounted it).
    void tick().then(() => form?.focusTitle());
  }

  /**
   * Calendar right-click menu: "+ New alarm". If the click landed on a specific
   * day cell, that day (Bits UI's `data-value` on the `.cal-day` button) seeds
   * the new alarm's date; otherwise it falls back to the selected day (see
   * startNewAlarm). The menu itself is the app's shared ContextMenu.
   */
  let calMenu = $state<{ x: number; y: number; day: DateValue | undefined } | null>(null);

  function onCalendarContextMenu(e: MouseEvent) {
    e.preventDefault();
    const iso = (e.target as HTMLElement | null)?.closest('.cal-day')?.getAttribute('data-value');
    let day: DateValue | undefined;
    if (iso) {
      const [y, m, d] = iso.split('-').map((n) => parseInt(n, 10));
      if (Number.isFinite(y) && Number.isFinite(m) && Number.isFinite(d)) {
        day = new CalendarDate(y, m, d);
      }
    }
    calMenu = { x: e.clientX, y: e.clientY, day };
  }

  /**
   * The menu's items. `day` is captured here as a plain value: ContextMenu
   * closes itself (which nulls calMenu) BEFORE running the picked item, so the
   * item must not read calMenu back.
   */
  function calMenuItems(day: DateValue | undefined) {
    return [
      {
        label: context.t(
          '+ New alarm',
          '+ Nouvelle alarme',
          '+ Neuer Wecker',
          '+ Nueva alarma',
          '+ 新しいアラーム',
        ),
        onSelect: () => requestNewAlarm(day),
      },
    ];
  }

  /**
   * Guarded navigation. Switching to another alarm OR another day/month (or
   * starting / leaving a new alarm) while there are unsaved edits first asks to
   * discard them (`discardOpen`). A pending navigation is captured as a thunk
   * and replayed on confirm.
   */
  let discardOpen = $state(false);
  let deleteConfirmOpen = $state(false);
  let pendingNav: (() => void) | null = null;

  /**
   * Picking a row in the top list. Guarded when dirty.
   */
  function requestSelectAlarm(id: number) {
    if (id === selectedAlarmId) return;
    const apply = () => {
      creating = false;
      // Picking from the top list clears the Next-alarms list's own highlight.
      selectedNextKey = null;
      selectedAlarmId = id;
      // Search BOTH sets: `alarms` holds only one-shots (recurring alarms are
      // kept separately).
      const a = [...alarms, ...recurringAlarms].find((x) => x.id === id);
      if (a) loadDraftFrom(a);
    };
    if (dirty) {
      pendingNav = apply;
      discardOpen = true;
    } else {
      apply();
    }
  }

  /**
   * Picking a row in the Next-alarms list (left pane). Selects the occurrence's
   * day on the calendar AND the underlying alarm in the top list + editor.
   * Guarded when dirty.
   */
  function requestSelectNext(item: ListItem) {
    const day = dayOf(item.triggerAt, TZ);
    const apply = () => {
      creating = false;
      selectedNextKey = item.key;
      // Commit BEFORE writing so the day-change guard no-ops (dirty is already
      // false here).
      committedDay = day;
      committedMonth = day;
      selectedDay = day;
      visibleMonth = day;
      selectedAlarmId = item.id;
      const a = [...upcomingOneShots, ...recurringAlarms, ...alarms].find((x) => x.id === item.id);
      if (a) loadDraftFrom(a);
    };
    if (dirty) {
      pendingNav = apply;
      discardOpen = true;
    } else {
      apply();
    }
  }

  /**
   * The calendar writes `selectedDay`/`visibleMonth` directly (Bits UI
   * `bind:`), so a day/month change is caught AFTER the fact:
   * `committedDay`/`committedMonth` are the last position we accepted. On a
   * change while dirty we roll the calendar back to committed and queue the
   * re-apply on confirm. Plain (non-$state) vars: reading them in the effect
   * must not create a dependency.
   */
  let committedDay: DateValue | undefined = today(TZ);
  let committedMonth: DateValue = today(TZ);

  /**
   * Armed by the day-change guard when the user picks a NEW day, consumed by
   * `maybeAutoSelect` after that day's list has loaded.
   */
  let autoSelectDay: DateValue | undefined = undefined;

  $effect(() => {
    const day = selectedDay;
    const month = visibleMonth;
    if (sameDay(day, committedDay) && sameDay(month, committedMonth)) return;
    // A change of the selected DAY (not merely paging the month) arms the
    // day-pick auto-select.
    const dayChanged = !sameDay(day, committedDay);
    if (!dirty) {
      committedDay = day;
      committedMonth = month;
      if (dayChanged && day) autoSelectDay = day;
      return;
    }
    // Dirty: revert to committed (the effect re-runs, then no-ops), prompt, and
    // remember the attempted move to replay if the user discards.
    const target = { day, month };
    const targetDayChanged = !sameDay(target.day, committedDay);
    selectedDay = committedDay;
    visibleMonth = committedMonth;
    pendingNav = () => {
      committedDay = target.day;
      committedMonth = target.month;
      if (targetDayChanged && target.day) autoSelectDay = target.day;
      selectedDay = target.day;
      visibleMonth = target.month;
      clearEditor();
    };
    discardOpen = true;
  });

  /**
   * After the user picks a day on the calendar, land the selection on that
   * day's first still-to-ring alarm, so the editor opens on the next alarm that
   * will ring. If the day holds no future alarm, the selection is cleared.
   */
  function maybeAutoSelect() {
    const day = autoSelectDay;
    autoSelectDay = undefined;
    if (!day || dirty) return;
    const now = Date.now();
    const next = displayItems.find((it) => it.triggerAt * 1000 >= now) ?? null;
    if (next) {
      selectedNextKey = null;
      selectedAlarmId = next.id;
      const a = [...alarms, ...recurringAlarms].find((x) => x.id === next.id);
      if (a) loadDraftFrom(a);
    } else {
      clearEditor();
    }
  }

  /**
   * Snap the calendar back to today when it has drifted. The app runs in the
   * background (the close button can keep it running hidden) and can be shown
   * again days later, so a stale "selected day" from an earlier visit shouldn't
   * linger. Skipped while a draft is dirty. Commits the new position first so
   * the navigation guard does not pop the discard prompt on an automatic reset.
   */
  function resetCalendarToToday() {
    if (dirty) return;
    const now = today(TZ);
    if (sameDay(selectedDay, now) && sameDay(visibleMonth, now)) return;
    committedDay = now;
    committedMonth = now;
    selectedDay = now;
    visibleMonth = now;
  }

  function confirmDiscard() {
    discardOpen = false;
    const nav = pendingNav;
    pendingNav = null;
    nav?.();
  }

  function cancelDiscard() {
    // The calendar was already rolled back when the prompt opened; the row case
    // never applied anything. So there is nothing to undo - just dismiss.
    discardOpen = false;
    pendingNav = null;
  }

  /**
   * Cancel (the pane): revert the fields but keep the alarm selected.
   */
  function cancelEdit() {
    if (creating) {
      requestCancelCreate();
      return;
    }
    editor.revert();
  }

  /**
   * Leaving the New alarm dialog without creating (Cancel, its close button,
   * Esc): asks first when something was typed, then gives back the alarm that
   * was selected before.
   */
  function requestCancelCreate() {
    if (dirty) {
      pendingNav = cancelCreate;
      discardOpen = true;
    } else {
      cancelCreate();
    }
  }

  function cancelCreate() {
    const prev = beforeCreate;
    beforeCreate = null;
    clearEditor();
    if (prev?.id == null) return;
    const a = [...alarms, ...recurringAlarms, ...upcomingOneShots].find((x) => x.id === prev.id);
    if (!a) return;
    selectedAlarmId = prev.id;
    selectedNextKey = prev.nextKey;
    loadDraftFrom(a);
  }

  /**
   * A quick green confirmation ("Alarm created" / "Changes saved" / "Alarm
   * deleted") in the editor actions bar, auto-clearing after a moment.
   */
  let flash = $state('');
  let flashTimer: ReturnType<typeof setTimeout> | undefined;

  function showFlash(msg: string) {
    flash = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => (flash = ''), 2500);
  }

  /**
   * The main process re-checks the pending alarms right away (a saved alarm may
   * already be due).
   */
  function refreshEngine() {
    void tw()?.alarms?.refresh();
  }

  async function save() {
    if (!canSave) return;
    const wasCreating = creating;
    const title = editor.fields.title.trim();
    const description = editor.fields.description.trim(); // the backend trims too
    const recurrence = editor.recurrence;

    // The instant to store as `trigger_at`. One-shot: the picked date+time.
    // Recurring: the first occurrence forward from now - EXCEPT when editing
    // and the schedule is unchanged, where we keep the stored trigger so
    // editing only the title/description never re-arms or dismisses a
    // currently-ringing occurrence (an update clears the acknowledgement only
    // when the instant changes).
    let triggerAt: number;
    if (!recurrence) {
      triggerAt = zonedInstant(editor.fields, TZ);
    } else if (!creating && selectedAlarm && recurrence === editor.savedRecurrence) {
      triggerAt = selectedAlarm.triggerAt;
    } else {
      triggerAt = firstOccurrence(parseRecurrence(recurrence)!);
    }

    let targetId: number | null = selectedAlarmId;
    // An edit that keeps the stored instant (a title / description change, or a
    // repeating alarm with the same schedule) leaves the calendar, the selected
    // day and the picked occurrence as they are.
    const instantKept = !creating && selectedAlarm?.triggerAt === triggerAt;
    try {
      if (creating) {
        const created = await alarmsApi.create(lang, { title, description, triggerAt, recurrence });
        targetId = created.id;
      } else if (selectedAlarm) {
        await alarmsApi.update(lang, selectedAlarm.id, {
          title,
          description,
          triggerAt,
          recurrence,
        });
      } else {
        return;
      }
    } catch (err) {
      fail(err);
      return;
    }
    // What was stored is now the baseline (dirty -> false); normalise the
    // fields to the trimmed values that were actually saved.
    editor.fields.title = title;
    editor.fields.description = description;
    editor.commit();
    // Unless the instant was kept (instantKept), move the calendar to the day
    // the alarm rings next (`triggerAt`: a one-shot's own day, a repeating
    // alarm's next occurrence - never its series start, which can be months
    // back), so the saved alarm is visible & selected there. Commit before
    // moving so the discard guard no-ops (dirty is already false).
    if (!instantKept) {
      const showDay = dayOf(triggerAt, TZ);
      committedDay = showDay;
      committedMonth = showDay;
      selectedDay = showDay;
      visibleMonth = showDay;
      // A pick from the Next alarms list follows the alarm to its new instant.
      if (selectedNextKey != null) selectedNextKey = `${targetId}:${triggerAt}`;
    }
    await loadAlarms();
    void loadUpcoming();
    // Select the saved alarm and leave create mode only now (after the list
    // holds it), so the editor never flickers to the empty state in between.
    selectedAlarmId = targetId;
    creating = false;
    beforeCreate = null;
    void tick().then(() =>
      document.querySelector('.alarm-row.selected')?.scrollIntoView({ block: 'nearest' }),
    );
    showFlash(
      wasCreating
        ? context.t(
            'Alarm created',
            'Alarme créée',
            'Wecker erstellt',
            'Alarma creada',
            'アラームを作成しました',
          )
        : context.t(
            'Changes saved',
            'Modifications enregistrées',
            'Änderungen gespeichert',
            'Cambios guardados',
            '変更を保存しました',
          ),
    );
    refreshEngine();
  }

  function requestDelete() {
    if (selectedAlarm) deleteConfirmOpen = true;
  }

  async function confirmDelete() {
    const a = selectedAlarm;
    deleteConfirmOpen = false;
    if (!a) return;
    try {
      await alarmsApi.remove(lang, a.id);
    } catch (err) {
      fail(err);
      return;
    }
    clearEditor();
    await loadAlarms();
    void loadUpcoming();
    showFlash(
      context.t(
        'Alarm deleted',
        'Alarme supprimée',
        'Wecker gelöscht',
        'Alarma eliminada',
        'アラームを削除しました',
      ),
    );
    refreshEngine();
  }

  /**
   * Pane sizes + the editor zoom. The left column's width and the top section's
   * height are drag-resized, clamped to LIMITS (shared by the drag clamp and
   * the restore, so a size saved before a limit changed can't push a pane
   * off-screen), and persisted with the editor zoom in the app's database
   * (/api/settings/layout). Seeded from the server-loaded layout, so the very
   * first render already has the right sizes (no flash).
   */
  const LIMITS = {
    leftW: [160, 640] as const,
    topH: [100, 900] as const,
    sectionZoom: [0.5, 3] as const,
  };
  const clamp = (v: number, [min, max]: readonly [number, number]) =>
    Math.min(max, Math.max(min, v));
  // svelte-ignore state_referenced_locally
  const savedLayout = data?.layout ?? null;
  let leftW = $state(clamp(savedLayout?.leftW ?? 280, LIMITS.leftW));
  let topH = $state(clamp(savedLayout?.topH ?? 240, LIMITS.topH));
  let sectionZoom = $state(clamp(savedLayout?.sectionZoom ?? 1, LIMITS.sectionZoom));

  /**
   * A pane divider drag: `axis` 'x' (drag right grows the left column) or 'y'
   * (drag down grows the top section). Pointer capture keeps the drag alive
   * even if the pointer outruns the 8px band.
   */
  function dragResize(e: PointerEvent, axis: 'x' | 'y') {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    const startVal = axis === 'x' ? leftW : topH;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = (axis === 'x' ? ev.clientX : ev.clientY) - start;
      if (axis === 'x') leftW = clamp(startVal + delta, LIMITS.leftW);
      else topH = clamp(startVal + delta, LIMITS.topH);
    };
    const up = () => {
      el.releasePointerCapture(e.pointerId);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  }

  /**
   * Persist the sizes + zoom. Debounced: a resize drag changes them on every
   * move. The first run (the restored values) is skipped so restoring doesn't
   * write straight back.
   */
  let layoutTimer: ReturnType<typeof setTimeout> | undefined;
  let layoutPrimed = false;
  $effect(() => {
    const snapshot = { leftW, topH, sectionZoom };
    if (!layoutPrimed) {
      layoutPrimed = true;
      return;
    }
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => {
      void fetch(`/api/settings/layout?lang=${lang}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(snapshot),
      }).catch(() => {
        /* backend unreachable - the next change retries */
      });
    }, 250);
  });

  // Whether zoom controls are shown (Settings > Appearance, kept by the main
  // process), followed live: they hide the section's - / % / + cluster too.
  followAppearancePrefs();

  /**
   * The editor section's own zoom, separate from the titlebar's window zoom:
   * its - / % / + cluster (shown with the zoom controls), and Ctrl/Cmd + wheel
   * over it (always).
   */
  const SECTION_STEP = 0.1;
  /**
   * The section's scroll container - Ctrl/Cmd + wheel over it zooms the
   * section.
   */
  let sectionBodyEl = $state<HTMLElement | null>(null);

  function setSectionZoom(v: number) {
    sectionZoom = clamp(Math.round(v * 10) / 10, LIMITS.sectionZoom);
  }
  const sectionZoomIn = () => setSectionZoom(sectionZoom + SECTION_STEP);
  const sectionZoomOut = () => setSectionZoom(sectionZoom - SECTION_STEP);
  const sectionZoomReset = () => setSectionZoom(1);

  /**
   * Ctrl/Cmd + wheel over the section = the section zoom. Bound on window in
   * the CAPTURE phase so it runs before +layout's own bubble-phase handler (the
   * window zoom), which it must pre-empt; non-passive so preventDefault can
   * suppress Chromium's own Ctrl-wheel page zoom.
   */
  function onSectionWheel(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    const target = e.target as Node | null;
    if (sectionBodyEl && target && sectionBodyEl.contains(target)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY < 0) sectionZoomIn();
      else if (e.deltaY > 0) sectionZoomOut();
    }
  }

  /**
   * --- The first-launch start-at-login notice ---
   */
  // svelte-ignore state_referenced_locally
  let showWelcome = $state(!data?.welcomeSeen);

  function closeWelcome() {
    showWelcome = false;
    void fetch('/api/settings/welcome', { method: 'PUT' }).catch(() => {
      /* backend unreachable - the notice simply shows again next launch */
    });
  }

  /**
   * The pending set changed (an alarm rang, or was acknowledged / deferred in
   * the alarm window): refresh both lists so they show the alarms as they are
   * now - and the open Options form: a deferred alarm has a new time, and a
   * save from a form still on the old one would put it back.
   * The fields the user has not touched take the alarm's current values, their
   * own edits stay (AlarmDraft.rebase). The alarm stays selected, even when it
   * moved off the day on screen.
   */
  async function refreshLists() {
    await Promise.all([loadAlarms(), loadUpcoming()]);
    if (!creating && selectedAlarm) editor.rebase(fieldsFromAlarm(selectedAlarm, TZ, today(TZ)));
  }

  onMount(() => {
    window.addEventListener('wheel', onSectionWheel, { passive: false, capture: true });

    // The "Next alarms" list (the calendar-driven list loads through the
    // `range` effect).
    void loadUpcoming();

    // The main process pushes the pending set whenever it changes.
    const offPending = tw()?.alarms?.onPending(() => void refreshLists());

    // Coming back to the window (shown again, or focused): refresh - an alarm
    // may have rung or been acknowledged while it was away. The calendar keeps
    // the user's place: switching to another app and back must not move it.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshLists();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    // Only a real re-open (tray, notification, Dock, a second launch - the main
    // process signals it) lands the calendar back on today.
    const offReopened = tw()?.win?.onReopened?.(() => resetCalendarToToday());

    return () => {
      window.removeEventListener('wheel', onSectionWheel, {
        capture: true,
      } as EventListenerOptions);
      clearTimeout(layoutTimer);
      clearTimeout(flashTimer);
      offPending?.();
      offReopened?.();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  });
</script>

<div class="layout">
  <!-- LEFT column (resizable width): the month calendar + the next alarms -->
  <section class="left" style="width: {leftW}px">
    <div class="pane-head">
      <h2>{context.t('Calendar', 'Calendrier', 'Kalender', 'Calendario', 'カレンダー')}</h2>
    </div>
    <div class="pane-body">
      <!-- svelte-ignore a11y_no_static_element_interactions (right-click opens the "+ New alarm" menu; keyboard users have the header button) -->
      <div class="left-calendar" oncontextmenu={onCalendarContextMenu}>
        <MonthCalendar bind:value={selectedDay} bind:placeholder={visibleMonth} />
      </div>

      <NextAlarms
        items={nextAlarms}
        selectedKey={selectedNextKey}
        onSelect={requestSelectNext}
        repeatSummary={recurrenceSummary}
      />
    </div>
    <div
      class="resize-x"
      onpointerdown={(e) => dragResize(e, 'x')}
      use:tip={context.t(
        'Drag to resize',
        'Glisser pour redimensionner',
        'Ziehen, um die Größe zu ändern',
        'Arrastra para cambiar el tamaño',
        'ドラッグしてサイズを変更',
      )}
      role="separator"
      aria-orientation="vertical"
    ></div>
  </section>

  <!-- RIGHT column: the top section (resizable height) + the bottom zoomable
       editor -->
  <section class="right">
    <div class="pane-top" class:fill={!showEditor} style={showEditor ? `height: ${topH}px` : ''}>
      <div class="pane-head">
        <div class="alarm-head">
          <h2>{context.t('Alarms', 'Alarmes', 'Wecker', 'Alarmas', 'アラーム')}</h2>
          <span class="alarm-scope-chip">
            {#if scopeParts.rel}
              <span class="scope-rel">{scopeParts.rel}</span>
            {/if}
            <span class="scope-date">{scopeParts.date}</span>
          </span>
        </div>
        <button
          type="button"
          class="button btn-primary new-alarm-btn"
          onclick={() => requestNewAlarm()}
        >
          {context.t(
            '+ New alarm',
            '+ Nouvelle alarme',
            '+ Neuer Wecker',
            '+ Nueva alarma',
            '+ 新しいアラーム',
          )}
        </button>
      </div>
      <div class="pane-body">
        <AlarmList
          items={displayItems}
          selectedId={selectedAlarmId}
          onSelect={requestSelectAlarm}
          repeatSummary={recurrenceSummary}
        />
      </div>
      {#if showEditor}
        <div
          class="resize-y"
          onpointerdown={(e) => dragResize(e, 'y')}
          use:tip={context.t(
            'Drag to resize',
            'Glisser pour redimensionner',
            'Ziehen, um die Größe zu ändern',
            'Arrastra para cambiar el tamaño',
            'ドラッグしてサイズを変更',
          )}
          role="separator"
          aria-orientation="horizontal"
        ></div>
      {/if}
    </div>

    {#if showEditor}
      <div class="pane-bottom">
        <div class="pane-head">
          <h2>
            {context.t('Options', 'Options', 'Optionen', 'Opciones', 'オプション')}
          </h2>
          {#if appearancePrefs.zoomControl}
            <div class="section-zoom">
              <button
                type="button"
                onclick={sectionZoomOut}
                disabled={sectionZoom <= LIMITS.sectionZoom[0]}
                aria-label={context.t(
                  'Zoom section out',
                  'Zoom arrière sur la section',
                  'Abschnitt verkleinern',
                  'Alejar la sección',
                  'セクションを縮小',
                )}>-</button
              >
              <button
                type="button"
                class="pct"
                onclick={sectionZoomReset}
                aria-label={context.t(
                  'Reset section zoom',
                  'Réinitialiser le zoom de la section',
                  'Zoom des Abschnitts zurücksetzen',
                  'Restablecer el zoom de la sección',
                  'セクションのズームをリセット',
                )}>{Math.round(sectionZoom * 100)}%</button
              >
              <button
                type="button"
                onclick={sectionZoomIn}
                disabled={sectionZoom >= LIMITS.sectionZoom[1]}
                aria-label={context.t(
                  'Zoom section in',
                  'Zoom avant sur la section',
                  'Abschnitt vergrößern',
                  'Acercar la sección',
                  'セクションを拡大',
                )}>+</button
              >
            </div>
          {/if}
        </div>
        <div class="section-body" bind:this={sectionBodyEl}>
          <div class="section-content" style="--z: {sectionZoom}">
            <AlarmForm bind:this={form} {editor} {validationMsg} />
          </div>
        </div>
        <!-- Actions bar: kept OUTSIDE the zoomable body so it stays put and
             full size while the form content zooms. Delete on the left,
             Cancel + Save on the right. -->
        <div class="editor-actions">
          <button type="button" class="button btn-danger" onclick={requestDelete}
            >{context.t('Delete', 'Supprimer', 'Löschen', 'Eliminar', '削除')}</button
          >
          <div class="editor-flash" role="status" aria-live="polite">
            {#if flash}
              <span transition:fade={{ duration: 150 }}>{flash}</span>
            {/if}
          </div>
          <div class="editor-actions-right">
            <button
              type="button"
              class="button btn-secondary"
              disabled={!dirty}
              onclick={cancelEdit}
              >{context.t('Cancel', 'Annuler', 'Abbrechen', 'Cancelar', 'キャンセル')}</button
            >
            <button
              type="button"
              class="button btn-primary"
              disabled={!dirty || !canSave}
              onclick={() => void save()}
              >{context.t('Save', 'Enregistrer', 'Speichern', 'Guardar', '保存')}</button
            >
          </div>
        </div>
      </div>
    {:else}
      <!-- With no alarm selected there is no editor pane (and no actions bar),
           so its confirmation ("Alarm deleted") floats at the bottom of the
           column instead. -->
      <div class="editor-flash right-flash" role="status" aria-live="polite">
        {#if flash}
          <span transition:fade={{ duration: 150 }}>{flash}</span>
        {/if}
      </div>
    {/if}
  </section>
</div>

<!-- Esc closes an open confirm (without discarding or deleting); otherwise it
     leaves the New alarm dialog (asking first when something was typed) -
     unless that Esc was closing its date picker. -->
<svelte:window
  onkeydown={(e) => {
    if (e.key !== 'Escape') return;
    if (deleteConfirmOpen) {
      e.preventDefault();
      deleteConfirmOpen = false;
    } else if (discardOpen) {
      e.preventDefault();
      cancelDiscard();
    } else if (creating && !e.defaultPrevented && !form?.datePickerOpen()) {
      e.preventDefault();
      requestCancelCreate();
    }
  }}
/>

{#if creating}
  <!-- New alarm: the same fields as the pane's editor, in a dialog (opened by
       "+ New alarm" and the calendar's right-click). The backdrop does not
       close it - Cancel, the close button and Esc do, asking first when
       something was typed. -->
  <div class="a-set-scrim">
    <div
      class="a-settings new-alarm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-alarm-title"
    >
      <header class="a-set-top" class:is-mac={tw()?.platform === 'darwin'}>
        <h2 class="a-set-title" id="new-alarm-title">
          {context.t(
            'New alarm',
            'Nouvelle alarme',
            'Neuer Wecker',
            'Nueva alarma',
            '新しいアラーム',
          )}
        </h2>
        <button
          class="a-set-x"
          type="button"
          aria-label={context.t('Close', 'Fermer', 'Schließen', 'Cerrar', '閉じる')}
          onclick={requestCancelCreate}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      </header>
      <div class="new-alarm-body">
        <AlarmForm bind:this={form} {editor} {validationMsg} />
      </div>
      <div class="new-alarm-actions">
        <button class="button btn-secondary" type="button" onclick={requestCancelCreate}
          >{context.t('Cancel', 'Annuler', 'Abbrechen', 'Cancelar', 'キャンセル')}</button
        >
        <button
          class="button btn-primary"
          type="button"
          disabled={!canSave}
          onclick={() => void save()}
          >{context.t('Create', 'Créer', 'Erstellen', 'Crear', '作成')}</button
        >
      </div>
    </div>
  </div>
{/if}

{#if calMenu}
  <ContextMenu
    x={calMenu.x}
    y={calMenu.y}
    label={context.t('Calendar', 'Calendrier', 'Kalender', 'Calendario', 'カレンダー')}
    items={calMenuItems(calMenu.day)}
    onClose={() => (calMenu = null)}
  />
{/if}

{#if discardOpen}
  <!-- Discard-changes prompt (leaving unsaved edits: another alarm or day, a
       new alarm, or leaving the New alarm dialog). -->
  <ConfirmDialog
    id="discard-title"
    title={context.t(
      'Discard changes?',
      'Abandonner les modifications ?',
      'Änderungen verwerfen?',
      '¿Descartar los cambios?',
      '変更を破棄しますか？',
    )}
  >
    {context.t(
      'This alarm has unsaved changes. If you continue they will be lost.',
      'Cette alarme a des modifications non enregistrées. Si vous continuez, elles seront perdues.',
      'Dieser Wecker hat nicht gespeicherte Änderungen. Wenn du fortfährst, gehen sie verloren.',
      'Esta alarma tiene cambios sin guardar. Si continúas, se perderán.',
      'このアラームには保存されていない変更があります。続けると変更は失われます。',
    )}
    {#snippet actions()}
      <button class="button btn-secondary" type="button" onclick={cancelDiscard}
        >{context.t(
          'Keep editing',
          'Continuer la modification',
          'Weiter bearbeiten',
          'Seguir editando',
          '編集を続ける',
        )}</button
      >
      <button class="button btn-danger" type="button" onclick={confirmDiscard}
        >{context.t(
          'Discard changes',
          'Abandonner les modifications',
          'Änderungen verwerfen',
          'Descartar cambios',
          '変更を破棄',
        )}</button
      >
    {/snippet}
  </ConfirmDialog>
{/if}

{#if deleteConfirmOpen}
  <!-- Delete confirmation (destructive, so it asks first). -->
  <ConfirmDialog
    id="delete-title"
    title={context.t(
      'Delete this alarm?',
      'Supprimer cette alarme ?',
      'Diesen Wecker löschen?',
      '¿Eliminar esta alarma?',
      'このアラームを削除しますか？',
    )}
  >
    {context.t(
      'This alarm will be permanently removed. This cannot be undone.',
      'Cette alarme sera supprimée définitivement. Cette action est irréversible.',
      'Dieser Wecker wird endgültig entfernt. Das lässt sich nicht rückgängig machen.',
      'Esta alarma se eliminará para siempre. No se puede deshacer.',
      'このアラームは完全に削除されます。この操作は元に戻せません。',
    )}
    {#snippet actions()}
      <button class="button btn-secondary" type="button" onclick={() => (deleteConfirmOpen = false)}
        >{context.t('Cancel', 'Annuler', 'Abbrechen', 'Cancelar', 'キャンセル')}</button
      >
      <button class="button btn-danger" type="button" onclick={() => void confirmDelete()}
        >{context.t('Delete', 'Supprimer', 'Löschen', 'Eliminar', '削除')}</button
      >
    {/snippet}
  </ConfirmDialog>
{/if}

{#if errorMsg}
  <div class="error-pill" role="alert">
    <span>{errorMsg}</span>
    <button
      class="ui-icon-btn"
      type="button"
      aria-label={context.t('Dismiss', 'Fermer', 'Schließen', 'Cerrar', '閉じる')}
      onclick={() => (errorMsg = '')}>&times;</button
    >
  </div>
{/if}

{#if showWelcome}
  <StartAtLoginNotice onClose={closeWelcome} />
{/if}

<style lang="scss">
  // =====================================
  // The panes: a resizable LEFT column (the calendar + the next alarms), and a
  // RIGHT column - a TOP section (the alarm list) and, while an alarm is
  // selected, a BOTTOM section (the alarm editor); otherwise the list fills the
  // column. The left width, the top height and the editor zoom persist in the
  // app's database (the `layout` setting, via /api/settings/layout), clamped to
  // LIMITS on restore. The dividers are 8px pointer-drag handles (`.resize-x`
  // on the left column's right edge, `.resize-y` between the two right
  // sections), each an invisible hit band with a centered `::before` line as
  // the visible divider.
  // =====================================
  .layout {
    flex: 1;
    min-height: 0;
    height: 100%;
    display: flex;
    font-family: var(--font-sans);
    color: var(--color-text);
    background: var(--color-bg);
  }

  // LEFT column. `flex: 0 0 auto` + an inline width = a fixed, drag-resized
  // width; the right column takes the rest. No border-right: the `.resize-x`
  // handle draws the divider, and the panel reserves its 8px as padding so the
  // content (and its scrollbar) never runs under the handle.
  .left {
    position: relative;
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    min-width: 0;
    background: var(--color-surface);
    padding-right: 8px;
  }

  // RIGHT column: a vertical stack of the top section (fixed, persisted height)
  // and, while shown, the bottom section (fills the rest).
  .right {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  // With no editor pane, the confirmation pill floats over the list's
  // bottom-right corner.
  .right-flash {
    position: absolute;
    right: 14px;
    bottom: 12px;
    max-width: calc(100% - 28px);
    padding: 0;
    pointer-events: none;
    z-index: 6;
  }

  // TOP section. Like `.left` but on the Y axis: `flex: 0 0 auto` + an inline
  // height, its 8px reserved at the bottom for the `.resize-y` handle.
  .pane-top {
    position: relative;
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--color-bg);
    padding-bottom: 8px;

    // No editor below (no alarm selected): the list takes the whole column, no
    // resize handle.
    &.fill {
      flex: 1;
      padding-bottom: 0;
    }
  }

  // BOTTOM section: the embedded-zoom panel. It fills whatever height the top
  // section leaves.
  .pane-bottom {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    background: var(--color-surface);
  }

  // Shared pane header: a title on the left, optional actions on the right.
  .pane-head {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-surface-alt);

    h2 {
      margin: 0;
      font-size: 0.82rem;
      font-weight: 600;
      letter-spacing: 0.02em;
      color: var(--color-heading);
    }
  }

  // The monthly calendar at the top of the left pane; a divider under it before
  // the "Next alarms" list.
  .left-calendar {
    margin-bottom: 14px;
    padding-bottom: 14px;
    border-bottom: 1px solid var(--color-border);
  }

  // Generic (non-zoom) pane body: scrolls its own content.
  .pane-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 12px 14px;
  }

  //=====================================
  // The alarm list's section header (the list itself: AlarmList.svelte).
  //=====================================

  // The header groups the "Alarms" title with the current scope (the selected
  // day, or the month when none) as a quiet chip right after it.
  .alarm-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  // The scope chip: a rounded pill carrying an optional accent "Today/Tomorrow"
  // badge and the date. Truncates (on the date part) rather than pushing the
  // layout. The left padding drops when a rel badge leads (the pill wants less
  // room before a filled badge than before bare text).
  .alarm-scope-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding: 2px 4px 2px 10px;
    font-size: 0.78rem;
    font-weight: 500;
    color: var(--color-text);
    background: var(--color-surface);
    border: 1px solid var(--color-border-strong);
    border-radius: 999px;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;

    // Less room before a filled badge than before bare text.
    &:has(.scope-rel) {
      padding-left: 4px;
    }
  }

  // "Today"/"Tomorrow"/"Yesterday" as a badge in the selection blue (the
  // calendar's picked day, the primary buttons), so the relative word pops from
  // the date.
  .scope-rel {
    flex: none;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--color-select-active);
    color: var(--color-select-active-text);
    font-weight: 600;
    font-size: 0.72rem;
    letter-spacing: 0.02em;
  }

  // The date itself: full-contrast, and the part that truncates under pressure.
  .scope-date {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding-right: 5px;
    color: var(--color-heading);
  }

  // "+ New alarm" in the list header - a compact primary button sized to the
  // slim pane-head.
  .new-alarm-btn {
    flex: none;
    padding: 0.25rem 0.6rem;
    font-size: 0.78rem;
    white-space: nowrap;
  }

  // The embedded section's zoom cluster (- / % / +), mirroring the title bar's.
  .section-zoom {
    display: flex;
    align-items: stretch;
    gap: 2px;

    button {
      min-width: 26px;
      padding: 2px 6px;
      font-size: 0.8rem;
      background: transparent;
      color: var(--color-text-muted);
      border: 1px solid var(--color-border-strong);
      border-radius: 4px;

      &.pct {
        min-width: 44px;
        font-size: 0.72rem;
        font-variant-numeric: tabular-nums;
      }

      &:hover {
        background: var(--color-hover);
        color: var(--color-text);
      }

      &:disabled {
        opacity: 0.35;
      }
    }
  }

  // The scroll container is what the Ctrl+wheel hit-test measures. The inner
  // `.section-content` is what actually scales, via `--z` (a transform, so it
  // never reflows the panel around it).
  .section-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    // Roomy, like the Settings pane, with some breathing room above the pinned
    // actions bar.
    padding: 18px 24px 24px;
  }

  .section-content {
    transform: scale(var(--z, 1));
    transform-origin: top left;
    // Lay the content out at 1/zoom of the panel width so that after the
    // scale() multiplies it back by --z it lands at exactly the panel width -
    // never wider.
    // This lets the form fill the pane (width:100% inputs) with NO stray
    // horizontal scrollbar at any zoom: zooming in just reflows into a narrower
    // layout box that the transform then magnifies to full width, instead of
    // pushing a full-width box past the right edge.
    width: calc(100% / var(--z, 1));
  }

  // =====================================
  // The editor's frames: the New alarm dialog, and the pane's actions bar
  // pinned below its zoomable body (the form's own layout is in
  // AlarmForm.svelte).
  // =====================================

  // The New alarm dialog: the settings chrome (ui.css), sized to its form -
  // capped to the window, the form scrolling inside - with Cancel / Create
  // pinned at the bottom.
  .new-alarm {
    width: min(760px, 100%);
    height: auto;
    max-height: 100%;
  }

  .new-alarm-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    padding: 18px 24px 22px;
  }

  .new-alarm-actions {
    flex: 0 0 auto;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--color-border);
    // The same size as the pane's own Cancel / Save.
    .button {
      padding: 0.35rem 0.9rem;
      font-size: 0.82rem;
    }
  }

  // Actions bar: Delete pushed to the left, Cancel + Save grouped on the right.
  // A top border sets it off from the scrolling body above.
  .editor-actions {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px;
    border-top: 1px solid var(--color-border);
    background: var(--color-surface-alt);

    .button {
      padding: 0.35rem 0.9rem;
      font-size: 0.82rem;
    }
  }

  .editor-actions-right {
    display: flex;
    gap: 8px;
  }

  // Transient confirmation between Delete and the Cancel/Save group. Takes the
  // middle space and right-aligns a solid "pill" badge so the message reads
  // clearly instead of blending into the bar as faint text.
  .editor-flash {
    flex: 1;
    min-width: 0;
    padding: 0 6px;
    display: flex;
    justify-content: flex-end;
    overflow: hidden;

    span {
      display: inline-block;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 3px 10px;
      border-radius: 999px;
      font-size: 0.8rem;
      font-weight: 600;
      color: #fff;
      background: var(--color-success);
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
    }
  }

  // Drag-resize handle on the left column's right edge (drag right grows). The
  // 8px element is the hit area; the centered `::before` line is the always-
  // visible divider.
  .resize-x {
    position: absolute;
    top: 0;
    right: 0;
    width: 8px;
    height: 100%;
    cursor: ew-resize;
    z-index: 5;
    touch-action: none;

    &::before {
      content: '';
      position: absolute;
      top: 0;
      bottom: 0;
      left: 50%;
      transform: translateX(-50%);
      width: 2px;
      background: var(--color-border-strong);
      transition: background 0.12s ease;
    }

    &:hover::before,
    &:active::before {
      width: 3px;
      background: var(--color-primary-dark);
    }
  }

  // Drag-resize handle between the two right sections (drag down grows the top
  // section). Mirrors `.resize-x` on the Y axis; it sits at the top section's
  // bottom edge, over the 8px it reserves as padding.
  .resize-y {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 100%;
    height: 8px;
    cursor: ns-resize;
    z-index: 5;
    touch-action: none;
    background: var(--color-bg);

    &::before {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      top: 50%;
      transform: translateY(-50%);
      height: 2px;
      background: var(--color-border-strong);
      transition: background 0.12s ease;
    }

    &:hover::before,
    &:active::before {
      height: 3px;
      background: var(--color-primary-dark);
    }
  }

  // A failed backend call, shown until dismissed (or replaced by the next one).
  .error-pill {
    position: fixed;
    left: 50%;
    bottom: 24px;
    transform: translateX(-50%);
    // Above the start-at-login notice (900) and the Settings / New alarm
    // dialogs (1000), below a right-click menu (1100) and the confirm dialogs
    // (1200).
    z-index: 1050;
    max-width: min(720px, calc(100% - 32px));
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px 12px 12px 22px;
    font-size: 1.05rem;
    font-weight: 600;
    line-height: 1.35;
    color: #fff;
    background: var(--color-error);
    border-radius: 14px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.3);
    animation: error-pill-in 0.25s ease-out;

    .ui-icon-btn {
      color: #fff;
      font-size: 1.25rem;
    }
  }

  @keyframes error-pill-in {
    from {
      opacity: 0;
      transform: translate(-50%, 12px);
    }
  }
</style>
