<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--============================================================================
A monthly calendar for the left pane (and the editor's date popover), built on
Bits UI's headless `Calendar` (Svelte 5-native, accessible, keyboard-navigable)
with our own CSS-variable theming. It shows one month, lets you page the
month/year with the prev/next arrows, jump back to the current month with a
"Today" button, and select a day.

Bits UI keeps two pieces of state:
  - `value`       - the selected day (bindable out via the `value` prop).
  - `placeholder` - which month is on screen (paging changes this, not `value`).
"Today" sets both to the current day (in appTz()), so it both navigates and
selects.

The first day of the week is the user's pick (Settings > General > Date and
time, weekStart.svelte.ts): Sunday or Monday.

The grid is `width:100%` + `table-layout:fixed`, so the seven columns split the
pane evenly: the whole calendar grows as the left column is drag-resized.
=============================================================================-->
<script lang="ts">
  import { Calendar } from 'bits-ui';
  import { type DateValue, today, isSameDay } from '@internationalized/date';
  import { getAppContext } from '$lib/common/context.svelte';
  import { tip } from '$lib/client/tooltip';
  import { appTz } from '$lib/common/tz';
  import { intlLocale } from '$lib/common/recurrence';
  import { weekStartPref } from '$lib/client/weekStart.svelte';

  const context = getAppContext();

  /**
   * The selected day, bindable by the parent (`bind:value`). No day selected
   * (`undefined`) is a valid state - the parent then lists alarms for the whole
   * visible month. Crucially there is NO fallback here: a `$bindable(today())`
   * default re-applies whenever the bound value goes `undefined`, so clearing
   * the selection would instantly resurrect today (and re-select it). The
   * parent owns the initial day instead.
   *
   * `placeholder` is the month currently on screen, also bindable so the parent
   * knows which month to list when no day is selected. Kept separate from
   * `value` so paging away from the selected day doesn't clear the selection.
   */
  let {
    value = $bindable<DateValue | undefined>(),
    placeholder = $bindable<DateValue>(today(appTz())),
  }: {
    value?: DateValue | undefined;
    placeholder?: DateValue;
  } = $props();

  /**
   * Our own "today" marker, computed in appTz() - deliberately NOT Bits UI's
   * [data-today]. Bits UI marks today with `isToday(cellDate,
   * getLocalTimeZone())` as a $derived on the cell's date only, so (a) it reads
   * the machine's local zone instead of the app's appTz(), and (b) it never
   * re-computes as the wall clock rolls past midnight - only a month change
   * rebuilds the cells. A long-running background instance would keep marking
   * the day it launched as today.
   * We key this off `placeholder` so it refreshes on paging AND when the parent
   * snaps the calendar back to today on a window re-open (see
   * resetCalendarToToday in +page.svelte), which changes the placeholder.
   */
  const appToday = $derived.by(() => {
    void placeholder;
    return today(appTz());
  });
  const isAppToday = (date: DateValue) => isSameDay(date, appToday);

  /**
   * "Today": show the current month AND select the current day.
   */
  function goToday() {
    const now = today(appTz());
    value = now;
    placeholder = now;
  }

  /**
   * Ctrl/Cmd-click on the already-selected day clears the selection (the parent
   * then lists the whole month). `preventDeselect` stops a plain click from
   * ever deselecting, so this is the only way to clear: we catch the
   * Ctrl/Cmd-click in the CAPTURE phase on the wrapper - `data-selected` marks
   * the current day's button - and stop it before Bits UI's own click handler
   * selects. (Capture on the wrapper is guaranteed to fire, unlike an event
   * prop that depends on the library forwarding it to its root node.)
   */
  function onCalendarClickCapture(e: MouseEvent) {
    if (!e.ctrlKey && !e.metaKey) return;
    const day = (e.target as HTMLElement | null)?.closest('.cal-day');
    if (day?.hasAttribute('data-selected')) {
      e.preventDefault();
      e.stopPropagation();
      value = undefined;
    }
  }

  /**
   * The year range offered by the year dropdown. Bits UI defaults to a wide
   * 111-year span (currentYear-100 .. +10); for an alarms app a tighter window
   * around now reads better. currentYear-2 .. +10.
   */
  const thisYear = today(appTz()).year;
  const years = Array.from({ length: 13 }, (_, i) => thisYear - 2 + i);
</script>

<div class="cal-wrap" onclickcapture={onCalendarClickCapture}>
  <Calendar.Root
    class="cal"
    type="single"
    weekdayFormat="short"
    fixedWeeks
    preventDeselect
    locale={intlLocale(context.getCurrentLang())}
    weekStartsOn={weekStartPref.value}
    bind:value
    bind:placeholder
  >
    {#snippet children({ months, weekdays })}
      <div class="cal-header">
        <!-- Rendered through `child` so the label is ours: Bits UI sets its own
             English "Previous" / "Next" aria-label, which would override a
             plain aria-label prop. -->
        <Calendar.PrevButton class="cal-nav">
          {#snippet child({ props })}
            <button
              {...props}
              aria-label={context.t(
                'Previous month',
                'Mois précédent',
                'Vorheriger Monat',
                'Mes anterior',
                '前の月',
              )}>&#8249;</button
            >
          {/snippet}
        </Calendar.PrevButton>
        <div class="cal-selects">
          <Calendar.MonthSelect
            class="cal-select"
            aria-label={context.t(
              'Select month',
              'Choisir le mois',
              'Monat auswählen',
              'Seleccionar mes',
              '月を選択',
            )}
          />
          <Calendar.YearSelect
            class="cal-select"
            {years}
            aria-label={context.t(
              'Select year',
              "Choisir l'année",
              'Jahr auswählen',
              'Seleccionar año',
              '年を選択',
            )}
          />
        </div>
        <Calendar.NextButton class="cal-nav">
          {#snippet child({ props })}
            <button
              {...props}
              aria-label={context.t(
                'Next month',
                'Mois suivant',
                'Nächster Monat',
                'Mes siguiente',
                '次の月',
              )}>&#8250;</button
            >
          {/snippet}
        </Calendar.NextButton>
      </div>

      {#each months as month (month.value)}
        <Calendar.Grid class="cal-grid">
          <Calendar.GridHead>
            <Calendar.GridRow class="cal-weekdays">
              {#each weekdays as day (day)}
                <Calendar.HeadCell class="cal-weekday">{day.slice(0, 2)}</Calendar.HeadCell>
              {/each}
            </Calendar.GridRow>
          </Calendar.GridHead>
          <Calendar.GridBody>
            {#each month.weeks as weekDates (weekDates)}
              <Calendar.GridRow>
                {#each weekDates as date (date)}
                  <Calendar.Cell {date} month={month.value} class="cal-cell">
                    <Calendar.Day class={isAppToday(date) ? 'cal-day cal-day--today' : 'cal-day'} />
                  </Calendar.Cell>
                {/each}
              </Calendar.GridRow>
            {/each}
          </Calendar.GridBody>
        </Calendar.Grid>
      {/each}

      <div class="cal-footer">
        <button
          type="button"
          class="cal-today"
          onclick={goToday}
          use:tip={context.t(
            'Jump to the current month and select today',
            "Aller au mois courant et sélectionner aujourd'hui",
            'Zum aktuellen Monat springen und heute auswählen',
            'Ir al mes actual y seleccionar el día de hoy',
            '今月に移動して今日を選択',
          )}
        >
          {context.t('Today', "Aujourd'hui", 'Heute', 'Hoy', '今日')}
        </button>
      </div>
    {/snippet}
  </Calendar.Root>
</div>

<style lang="scss">
  // =====================================
  // Bits UI renders unstyled elements; these are our theme hooks. It sets its
  // own class strings (passed via the `class` props above) plus a few data
  // attributes we style off: [data-selected], [data-outside-month] (a day
  // bleeding in from the neighbouring month), [data-disabled],
  // [data-unavailable]. We target them with :global because the markup is
  // inside the library's components. NOTE: the "today" marker is NOT Bits UI's
  // [data-today] - we drive it off our own `.cal-day--today` class (appTz(),
  // refreshed live); see the script for why.
  // =====================================
  .cal-wrap {
    width: 100%;
  }

  :global(.cal) {
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    user-select: none;
  }

  :global(.cal-header) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  // The month + year dropdowns (Bits UI renders native <select>s wired to the
  // calendar placeholder). They sit between the prev/next arrows and take the
  // middle space; the month grows, the year is sized to its content.
  :global(.cal-selects) {
    flex: 1;
    display: flex;
    gap: 4px;
    min-width: 0;
  }

  :global(.cal-select) {
    height: 26px;
    padding: 0 4px;
    font-size: 0.82rem;
    font-family: inherit;
    color: var(--color-heading);
    background: var(--color-surface-alt);
    border: 1px solid var(--color-border-strong);
    border-radius: 4px;
    cursor: pointer;
    font-variant-numeric: tabular-nums;

    &:first-child {
      flex: 1;
      min-width: 0;
    }

    &:hover {
      border-color: var(--color-accent);
    }
  }

  :global(.cal-nav) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    font-size: 1rem;
    line-height: 1;
    background: transparent;
    color: var(--color-text-muted);
    border: 1px solid var(--color-border-strong);
    border-radius: 4px;
    cursor: pointer;

    &:hover {
      background: var(--color-hover);
      color: var(--color-text);
    }
  }

  // `width:100%` + `table-layout:fixed`: the seven columns share the pane width
  // evenly, so the calendar grows with the left column's drag-resize.
  :global(.cal-grid) {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
  }

  :global(.cal-weekday) {
    padding: 4px 0;
    font-size: 0.68rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    color: var(--color-text-muted);
    text-align: center;
  }

  :global(.cal-cell) {
    padding: 1px;
    text-align: center;
  }

  // Square-ish, full-width day buttons so the grid scales cleanly on resize.
  :global(.cal-day) {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    aspect-ratio: 1 / 1;
    min-height: 28px;
    font-size: 0.82rem;
    font-variant-numeric: tabular-nums;
    color: var(--color-text);
    background: transparent;
    border: 1px solid transparent;
    border-radius: 6px;
    cursor: pointer;

    &:hover {
      background: var(--color-hover);
    }
  }

  // A day from the previous/next month filling out the fixed 6-week grid.
  :global(.cal-day[data-outside-month]) {
    color: var(--color-text-muted);
    opacity: 0.45;
  }

  // Today (when not the selected day): a soft tint of the selection blue with a
  // matching ring, so it stands out even while another day is selected. Driven
  // by our own appTz() marker class, NOT Bits UI's [data-today] (which uses the
  // machine's local zone and goes stale on a long-running instance - see the
  // script).
  :global(.cal-day.cal-day--today:not([data-selected])) {
    background: color-mix(in srgb, var(--color-select-active) 16%, transparent);
    border-color: color-mix(in srgb, var(--color-select-active) 55%, transparent);
    font-weight: 600;

    &:hover {
      background: color-mix(in srgb, var(--color-select-active) 24%, transparent);
    }
  }

  // The selected day: the muted-blue selection highlight from the theme.
  :global(.cal-day[data-selected]) {
    background: var(--color-select-active);
    color: var(--color-select-active-text);
    border-color: var(--color-select-active);
    font-weight: 600;

    &:hover {
      background: var(--color-select-active);
    }
  }

  :global(.cal-day[data-disabled]),
  :global(.cal-day[data-unavailable]) {
    opacity: 0.3;
    cursor: default;
    pointer-events: none;
  }

  :global(.cal-footer) {
    display: flex;
    justify-content: center;
  }

  :global(.cal-today) {
    padding: 4px 14px;
    font-size: 0.78rem;
    background: transparent;
    color: var(--color-text);
    border: 1px solid var(--color-border-strong);
    border-radius: 4px;
    cursor: pointer;

    &:hover {
      background: var(--color-hover);
      border-color: var(--color-accent);
    }
  }
</style>
