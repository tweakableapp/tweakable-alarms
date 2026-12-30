<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--
  The alarm's fields - title, description, date (a popover calendar) + time, the
  repeat rule - bound to an AlarmDraft. ONE form, shown in the home page's
  bottom pane (editing an alarm) and in its New alarm dialog (creating one), so
  both offer exactly the same fields. Only one is rendered at a time (the pane
  hides its form while creating), so the ids stay unique.
-->
<script lang="ts">
  import { Popover } from 'bits-ui';
  import { type DateValue, DateFormatter, today } from '@internationalized/date';
  import { getAppContext } from '$lib/common/context.svelte';
  import { appTz } from '$lib/common/tz';
  import { relativeDayWord } from '$lib/common/alarmTime';
  import { REPEAT_CHOICES, type RepeatChoice, sameDay } from '$lib/common/alarmFields';
  import { intlLocale, weekdayName } from '$lib/common/recurrence';
  import { orderedWeekdays } from './weekStart.svelte';
  import type { AlarmDraft } from './alarmDraft.svelte';
  import MonthCalendar from './MonthCalendar.svelte';

  const {
    editor,
    validationMsg,
  }: {
    editor: AlarmDraft;
    /**
     * The first reason the alarm cannot be saved, shown under the form; null =
     * none.
     */
    validationMsg: string | null;
  } = $props();

  let titleInput = $state<HTMLInputElement | null>(null);
  let datePopoverOpen = $state(false);

  /**
   * Focus the title (a new alarm's form).
   */
  export function focusTitle(): void {
    titleInput?.focus();
  }

  /**
   * The date picker is open: an Esc then closes it, not the dialog around the
   * form.
   */
  export function datePickerOpen(): boolean {
    return datePopoverOpen;
  }

  const context = getAppContext();
  const lang = $derived(context.getCurrentLang());
  const TZ = appTz();

  const repeatLabel = (c: RepeatChoice) =>
    ({
      none: context.t(
        'No recurrence',
        'Aucune répétition',
        'Keine Wiederholung',
        'Sin repetición',
        '繰り返しなし',
      ),
      daily: context.t('Daily', 'Quotidienne', 'Täglich', 'Cada día', '毎日'),
      weekly: context.t('Weekly', 'Hebdomadaire', 'Wöchentlich', 'Cada semana', '毎週'),
      monthly: context.t('Monthly', 'Mensuelle', 'Monatlich', 'Cada mes', '毎月'),
      yearly: context.t('Yearly', 'Annuelle', 'Jährlich', 'Cada año', '毎年'),
    })[c];
  /**
   * Weekday indices 0=Sun..6=Sat for the weekly checkboxes, in display order
   * (the calendar's first day of the week, Settings > General > Date and time).
   */
  const weekdays = $derived(orderedWeekdays());
  const pad = (n: number) => String(n).padStart(2, '0');

  /**
   * The date button's format, in the app's zone (so the label never shifts by a
   * day).
   */
  const dateTriggerFmt = $derived(
    new DateFormatter(intlLocale(lang), {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      timeZone: TZ,
    }),
  );

  /**
   * The date popover (click the whole date -> pick a day in a calendar). Its
   * calendar opens on the edited date's own month.
   */
  let pickerMonth = $state<DateValue>(today(TZ));

  /**
   * The popover calendar picked a day: take it and close the popover (a day
   * picked = done).
   */
  function pickDate(day: DateValue | undefined) {
    if (day && !sameDay(day, editor.fields.date)) datePopoverOpen = false;
    editor.fields.date = day;
  }

  const HOURS = Array.from({ length: 24 }, (_, i) => i);
  /**
   * The minute dropdown offers 5-minute steps only (0/5/10/.../55).
   */
  const MINUTE_STEP = 5;
  const MINUTE_STEPS = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => i * MINUTE_STEP);
  /**
   * An off-grid minute (an alarm saved at another minute, or the default seeded
   * from the current wall clock) stays listed too, so the value still shows and
   * isn't silently snapped to another time.
   */
  const minuteOptions = $derived(
    MINUTE_STEPS.includes(editor.fields.minute)
      ? MINUTE_STEPS
      : [...MINUTE_STEPS, editor.fields.minute].sort((a, b) => a - b),
  );

  /**
   * The date button's label, after the scope chip's relative word within one
   * day of today ("Today · Tuesday, December 29, 2026").
   */
  const dateTriggerLabel = $derived.by(() => {
    const day = editor.fields.date;
    if (!day) return '';
    const date = dateTriggerFmt.format(day.toDate(TZ));
    const rel = relativeDayWord(day, lang);
    if (!rel) return date;
    return context.t(
      `${rel} · ${date}`,
      `${rel} · ${date}`,
      `${rel} · ${date}`,
      `${rel} · ${date}`,
      `${rel}・${date}`,
    );
  });

  /**
   * The edited date's day of the month, for the monthly "Day N of the month"
   * repeat.
   */
  const monthDay = $derived(editor.fields.date?.day ?? 1);
</script>

<!-- The form itself is inert on submit (Enter) - Save owns persistence. -->
<!-- Laid out like the Settings (the shared settings look in ui.css): groups -
     an h2 and the group's fields in one card. Adjacent .a-field siblings join
     into one card, so add no wrappers between them. -->
<form class="editor-form a-set-col" onsubmit={(e) => e.preventDefault()}>
  <h2>{context.t('Details', 'Détails', 'Details', 'Detalles', '詳細')}</h2>
  <div class="a-field">
    <label class="a-label" for="alarm-title"
      >{context.t('Title', 'Titre', 'Titel', 'Título', 'タイトル')}</label
    >
    <input
      id="alarm-title"
      type="text"
      bind:this={titleInput}
      bind:value={editor.fields.title}
      placeholder={context.t(
        'Alarm title',
        "Titre de l'alarme",
        'Titel des Weckers',
        'Título de la alarma',
        'アラームのタイトル',
      )}
    />
  </div>
  <div class="a-field">
    <label class="a-label" for="alarm-description"
      >{context.t('Description', 'Description', 'Beschreibung', 'Descripción', '説明')}</label
    >
    <textarea
      id="alarm-description"
      rows="2"
      bind:value={editor.fields.description}
      placeholder={context.t(
        'Optional details',
        'Détails facultatifs',
        'Optionale Details',
        'Detalles opcionales',
        '詳細（任意）',
      )}></textarea>
  </div>
  <h2>
    {context.t('Date and time', 'Date et heure', 'Datum und Uhrzeit', 'Fecha y hora', '日時')}
  </h2>
  <div class="a-field">
    <!-- Date + time on one line: the date button (click the WHOLE thing to open
         the calendar popover) with the hour:minute dropdowns to its right. -->
    <div class="datetime-row">
      <Popover.Root
        bind:open={datePopoverOpen}
        onOpenChange={(o) => {
          if (o && editor.fields.date) pickerMonth = editor.fields.date;
        }}
      >
        <Popover.Trigger class="date-trigger">
          <span class="date-trigger-label">{dateTriggerLabel}</span>
          <span class="date-trigger-icon" aria-hidden="true">📅</span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content class="date-popover" sideOffset={6} align="start">
            <!-- Picking another day closes the popover (a function binding: the
                 calendar's writes go through pickDate). -->
            <MonthCalendar
              bind:value={() => editor.fields.date, pickDate}
              bind:placeholder={pickerMonth}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <div class="time-row">
        <select
          bind:value={editor.fields.hour}
          aria-label={context.t('Hour', 'Heure', 'Stunde', 'Hora', '時')}
        >
          {#each HOURS as h (h)}
            <option value={h}>{pad(h)}</option>
          {/each}
        </select>
        <span class="time-colon">:</span>
        <select
          bind:value={editor.fields.minute}
          aria-label={context.t('Minute', 'Minute', 'Minute', 'Minuto', '分')}
        >
          {#each minuteOptions as m (m)}
            <option value={m}>{pad(m)}</option>
          {/each}
        </select>
      </div>
    </div>
  </div>

  <!-- Recurrence. The date/time above are the series start + time; this adds
       the repeat type and, in the same card, its per-type options. -->
  <h2>{context.t('Repeat', 'Répétition', 'Wiederholung', 'Repetición', '繰り返し')}</h2>
  <div class="a-field">
    <div class="repeat-choices">
      {#each REPEAT_CHOICES as choice (choice)}
        <label class="repeat-choice">
          <input
            type="radio"
            name="alarm-repeat"
            checked={editor.fields.repeat === choice}
            onchange={() => editor.setRepeat(choice)}
          />
          <span>{repeatLabel(choice)}</span>
        </label>
      {/each}
    </div>
  </div>
  {#if editor.fields.repeat === 'weekly'}
    <div class="a-field">
      <div class="repeat-interval">
        <span
          >{context.t(
            'Recur every',
            'Répéter toutes les',
            'Wiederholung alle',
            'Repetir cada',
            '繰り返し間隔',
          )}</span
        >
        <input
          type="number"
          min="1"
          max="99"
          bind:value={editor.fields.interval}
          aria-label={context.t(
            'Recur every',
            'Répéter toutes les',
            'Wiederholung alle',
            'Repetir cada',
            '繰り返し間隔',
          )}
        />
        <span>{context.t('week(s)', 'semaine(s)', 'Woche(n)', 'semana(s)', '週ごと')}</span>
      </div>
    </div>
    <div class="a-field">
      <div class="repeat-weekdays">
        {#each weekdays as w (w)}
          <label class="repeat-weekday">
            <input
              type="checkbox"
              checked={editor.fields.weekdays.includes(w)}
              onchange={() => editor.toggleWeekday(w)}
            />
            <span>{weekdayName(w, lang)}</span>
          </label>
        {/each}
      </div>
    </div>
  {:else if editor.fields.repeat === 'monthly'}
    <div class="a-field">
      <div class="repeat-interval">
        <span
          >{context.t(
            'Recur every',
            'Répéter tous les',
            'Wiederholung alle',
            'Repetir cada',
            '繰り返し間隔',
          )}</span
        >
        <input
          type="number"
          min="1"
          max="99"
          bind:value={editor.fields.interval}
          aria-label={context.t(
            'Recur every',
            'Répéter tous les',
            'Wiederholung alle',
            'Repetir cada',
            '繰り返し間隔',
          )}
        />
        <span>{context.t('month(s)', 'mois', 'Monat(e)', 'mes(es)', 'か月ごと')}</span>
      </div>
    </div>
    <div class="a-field">
      <div class="repeat-monthday">
        <span>{context.t('On:', 'Le :', 'Am:', 'El:', '日付：')}</span>
        <select
          bind:value={editor.fields.monthlyMode}
          aria-label={context.t(
            'Day of month',
            'Jour du mois',
            'Tag des Monats',
            'Día del mes',
            '日にち',
          )}
        >
          <option value="day"
            >{context.t(
              `Day ${monthDay} of the month`,
              `Le ${monthDay} du mois`,
              `${monthDay}. Tag des Monats`,
              `Día ${monthDay} del mes`,
              `毎月${monthDay}日`,
            )}</option
          >
          <option value="first"
            >{context.t(
              'First day of the month',
              'Premier jour du mois',
              'Erster Tag des Monats',
              'Primer día del mes',
              '月の初日',
            )}</option
          >
          <option value="last"
            >{context.t(
              'Last day of the month',
              'Dernier jour du mois',
              'Letzter Tag des Monats',
              'Último día del mes',
              '月の末日',
            )}</option
          >
        </select>
      </div>
    </div>
  {/if}
  {#if editor.fields.repeat !== 'none'}
    <p class="a-help">
      {context.t(
        'The date and time above are the first occurrence of the series.',
        "La date et l'heure ci-dessus sont la première occurrence de la série.",
        'Datum und Uhrzeit oben sind der erste Termin der Serie.',
        'La fecha y la hora de arriba corresponden a la primera alarma de la serie.',
        '上の日時が、この繰り返しの最初の回になります。',
      )}
    </p>
  {/if}

  {#if validationMsg}
    <p class="editor-validation">{validationMsg}</p>
  {/if}
</form>

<style lang="scss">
  // Inline validation reason (e.g. an empty title, a past date), shown under
  // the form.
  .editor-validation {
    margin: 12px 0 0;
    font-size: 0.8rem;
    color: var(--color-error);
  }

  .editor-form {
    // The pane has its own title ("Options" / "New alarm") above: no extra air
    // on top.
    > h2:first-child {
      margin-top: 0;
    }

    input[type='text'],
    textarea {
      width: 100%;
      font-size: 0.85rem;
    }

    textarea {
      resize: vertical;
      min-height: 2.6rem;
      line-height: 1.35;
    }

    // A card's label sits just over its control.
    .a-field:has(> .a-label) {
      gap: 4px;
    }
  }

  // Date + time share one line: the date button sizes to its label, the time
  // controls sit at its right and keep their size.
  .datetime-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  // The date field: a button (click anywhere to open the calendar popover),
  // styled to read as an input (like the hour/minute selects beside it) rather
  // than a button. Its label (with the Today/Tomorrow prefix) grows and
  // truncates; the glyph stays put.
  //
  // `:global` is REQUIRED: this class lands on the <button> that bits-ui's
  // Popover.Trigger renders internally, which never receives Svelte's
  // scoped-style hash - a plain `.date-trigger` rule would not match it,
  // leaving the browser's default button look. Same reason the `.date-popover`
  // below is global.
  :global(.date-trigger) {
    // Size to its label rather than stretching across the whole row; it can
    // still shrink and ellipsis-truncate on a narrow pane (min-width: 0).
    flex: 0 1 auto;
    min-width: 0;
    display: inline-flex;
    align-items: center;
    cursor: pointer;
    justify-content: space-between;
    gap: 8px;
    padding: 0.4rem 0.55rem;
    font-size: 0.85rem;
    font-weight: 400;
    text-align: left;
    color: var(--color-text);
    background-color: var(--color-bg);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius);
  }

  :global(.date-trigger:hover) {
    background-color: var(--color-bg);
    border-color: var(--color-accent);
  }

  .date-trigger-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .date-trigger-icon {
    flex: none;
    opacity: 0.7;
    font-size: 0.9em;
  }

  // The time field: two dropdowns (hour : minute), each the app's themed
  // select.
  .time-row {
    flex: none;
    display: flex;
    align-items: center;
    gap: 6px;

    select {
      font-size: 0.85rem;
      min-width: 64px;
    }
  }

  .time-colon {
    color: var(--color-text-muted);
    font-weight: 600;
  }

  // =====================================
  // Recurrence controls in the editor: the repeat-type radios and the per-type
  // detail block (weekly interval + weekday checkboxes, monthly interval +
  // day).
  // =====================================
  .repeat-choices {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
  }

  .repeat-choice,
  .repeat-weekday {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.82rem;
    color: var(--color-text);
    cursor: pointer;

    // Monochrome native-style radios and checkboxes: a gray-outlined ring that
    // stays the page background when selected, with a solid dark mark inside
    // (dot / check). All colours from palette tokens. appearance:none drops the
    // native paint; the ::before is the inner mark.
    input {
      appearance: none;
      -webkit-appearance: none;
      flex: none;
      box-sizing: border-box;
      position: relative;
      width: 16px;
      height: 16px;
      margin: 0;
      padding: 0;
      cursor: pointer;
      background: var(--color-bg);
      border: 1.5px solid var(--color-accent-dark);
      transition: border-color 0.12s ease;

      &:focus-visible {
        outline: 2px solid var(--color-select-active);
        outline-offset: 2px;
      }
    }
  }

  .repeat-choice input {
    border-radius: 50%;

    // Solid dark centre dot, centred with absolute inset:0 + margin:auto. The
    // fill is a radial gradient with a ~1px feathered edge rather than a
    // hard-edged circle: a crisp dot snaps its edges to whole device pixels,
    // which at a fractional zoom leaves a visibly uneven gap.
    &::before {
      content: '';
      position: absolute;
      inset: 0;
      margin: auto;
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: radial-gradient(closest-side, var(--color-primary) 72%, transparent);
      transform: scale(0);
      transition: transform 0.12s ease;
    }

    &:checked::before {
      transform: scale(1);
    }
  }

  .repeat-weekday input {
    border-radius: 4px;

    // A checkmark drawn as an SVG mask filled with the token colour (so no
    // hard-coded colour, and the mark scales/centres as one piece).
    &::before {
      content: '';
      position: absolute;
      inset: 0;
      margin: auto;
      width: 11px;
      height: 11px;
      background-color: var(--color-primary);
      -webkit-mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3.5' stroke-linecap='round' stroke-linejoin='round'><polyline points='20 6 9 17 4 12'/></svg>")
        center / contain no-repeat;
      mask: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='3.5' stroke-linecap='round' stroke-linejoin='round'><polyline points='20 6 9 17 4 12'/></svg>")
        center / contain no-repeat;
      transform: scale(0);
      transition: transform 0.12s ease;
    }

    &:checked::before {
      transform: scale(1);
    }
  }

  .repeat-interval {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.82rem;
    color: var(--color-text);

    input[type='number'] {
      width: 4rem;
      font-size: 0.85rem;
    }
  }

  .repeat-weekdays {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
  }

  // Monthly day-of-month selector ("On: [Day N / First / Last]").
  .repeat-monthday {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.82rem;
    color: var(--color-text);

    select {
      font-size: 0.85rem;
    }
  }

  // The calendar popover is portaled to <body>, so it is styled globally (like
  // the MonthCalendar's own `:global(.cal ...)` hooks it reuses inside).
  :global(.date-popover) {
    width: 300px;
    max-width: calc(100vw - 24px);
    padding: 12px;
    background: var(--color-surface);
    border: 1px solid var(--color-border-strong);
    border-radius: 10px;
    box-shadow: 0 16px 50px rgba(0, 0, 0, 0.4);
    // Above the panes and the New alarm dialog (it opens from there, 1000);
    // below the confirm dialogs (1200).
    z-index: 1150;
  }
</style>
