<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--============================================================================
The separate ALARM WINDOW (loaded at /alarm-window by the small, always-on-top
window the main process opens - electron/alarms.cjs). The root layout renders
this page bare (no titlebar, no Settings), so it is just this compact view.

It lists the fired-and-unacknowledged alarms and lets the user Acknowledge or
Defer each one when ready; the main app window is never touched, so the user can
keep working. The main process pushes the current list whenever it changes
('alarms:pending'); it closes this window once the list is empty. The sound
plays when the window opens and whenever a new alarm joins the list.
=============================================================================-->
<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { getAppContext } from '$lib/common/context.svelte';
  import { friendlyWhen } from '$lib/common/alarmTime';
  import type { Alarm } from '$lib/common/alarms';
  import {
    clampInfo,
    describe as describeRecurrence,
    parse as parseRecurrence,
  } from '$lib/common/recurrence';
  import { alarmsApi } from '$lib/client/alarmsApi';

  const context = getAppContext();
  const lang = $derived(context.getCurrentLang());
  const tw = () => (typeof window !== 'undefined' ? window.tweakable : undefined);

  let pending = $state<Alarm[]>([]);
  let errorMsg = $state('');

  /**
   * Each Acknowledge button is DISARMED for ARM_MS after its alarm first
   * appears, so it can't be fumbled the instant the window pops (or a new alarm
   * is added under the pointer). `readyAt` maps an alarm id to the time its
   * button becomes clickable; `nowMs` ticks so the countdown updates.
   */
  const ARM_MS = 3000;
  const readyAt = new SvelteMap<number, number>();
  let nowMs = $state(Date.now());

  /**
   * "Defer by" - each alarm can be pushed to a fresh instant in the future. The
   * three dropdowns (minutes / hours / days) are mutually exclusive: picking a
   * value in one clears the others, so the offset is a single choice, never a
   * sum. `deferSel` maps an alarm id to its current pick; the Defer button is
   * enabled only while a pick is active.
   * The dropdowns are CUSTOMIZABLE selects (`appearance: base-select`, see
   * .defer-select below), not native ones: on Linux, Chromium never lets a
   * native popup start above the TOP EDGE of its window, so in this small
   * window a tall list (the 24 hours) with no room below was flipped up,
   * clamped to that edge and drawn OVER the <select> - releasing the click
   * picked the row under the pointer and closed it.
   */
  const MIN_OPTS = [1, 5, 10, 15, 30, 45];
  const HOUR_OPTS = Array.from({ length: 24 }, (_, i) => i + 1);
  const DAY_OPTS = [1, 2, 3, 7, 14, 30];
  type DeferCat = 'min' | 'hr' | 'day';
  const deferSel = new SvelteMap<number, { cat: DeferCat; val: number }>();

  /**
   * The <select> value for one category: the picked value if this category is
   * the active one, else '' (so switching category visually resets the other
   * two).
   */
  function deferValue(id: number, cat: DeferCat): string {
    const s = deferSel.get(id);
    return s && s.cat === cat ? String(s.val) : '';
  }

  function setDefer(id: number, cat: DeferCat, raw: string) {
    if (!raw) deferSel.delete(id);
    else deferSel.set(id, { cat, val: Number(raw) });
  }

  function deferSecs(id: number): number {
    const s = deferSel.get(id);
    if (!s) return 0;
    if (s.cat === 'min') return s.val * 60;
    if (s.cat === 'hr') return s.val * 3600;
    return s.val * 86400;
  }
  const minutesLabel = (n: number) =>
    n === 1
      ? context.t('1 minute', '1 minute', '1 Minute', '1 minuto', '1分')
      : context.t(`${n} minutes`, `${n} minutes`, `${n} Minuten`, `${n} minutos`, `${n}分`);
  const hoursLabel = (n: number) =>
    n === 1
      ? context.t('1 hour', '1 heure', '1 Stunde', '1 hora', '1時間')
      : context.t(`${n} hours`, `${n} heures`, `${n} Stunden`, `${n} horas`, `${n}時間`);
  const daysLabel = (n: number) =>
    n === 1
      ? context.t('1 day', '1 jour', '1 Tag', '1 día', '1日')
      : context.t(`${n} days`, `${n} jours`, `${n} Tage`, `${n} días`, `${n}日`);

  /**
   * This window's own zoom (Ctrl +/-/0, Ctrl+wheel, the header cluster), kept
   * by the main process apart from the main window's zoom. The window
   * grows/shrinks with it (see fitWindow).
   */
  const ZOOM_MIN = 0.7;
  const ZOOM_MAX = 2.0;
  const ZOOM_STEP = 0.1;
  let zoom = $state(1);

  async function setZoom(v: number) {
    const next = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(v * 10) / 10));
    if (next === zoom) return;
    zoom = Number((await tw()?.alarms?.setZoom(next)) ?? next);
    await fitWindow();
  }
  const zoomIn = () => void setZoom(zoom + ZOOM_STEP);
  const zoomOut = () => void setZoom(zoom - ZOOM_STEP);
  const zoomReset = () => void setZoom(1);

  function onWheelZoom(e: WheelEvent) {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    if (e.deltaY < 0) zoomIn();
    else if (e.deltaY > 0) zoomOut();
  }

  /**
   * Size the window to EXACTLY fit its rendered content, so the buttons are
   * always fully visible at any DPI, zoom, alarm count or description length.
   * The height is measured from the live DOM (the drag strip + the summed list
   * items, never the flex-stretched list box, which would over-measure and
   * creep); the main process converts it to window units and caps it to the
   * screen, so a long list scrolls inside the window instead of growing
   * off-screen.
   */
  async function fitWindow() {
    await tick();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const drag = document.querySelector('.alarm-drag') as HTMLElement | null;
    const list = document.querySelector('.alarm-items') as HTMLElement | null;
    if (!drag || !list) return;
    let content = 16; // the list's 8px top + bottom padding
    list.querySelectorAll<HTMLElement>('.alarm-item').forEach((li, i) => {
      content += li.offsetHeight + (i > 0 ? 8 : 0);
    });
    const errorBox = document.querySelector('.alarm-error') as HTMLElement | null;
    // + the window's 1px top/bottom borders + a few px of slack.
    await tw()?.alarms?.fit(drag.offsetHeight + content + (errorBox?.offsetHeight ?? 0) + 2 + 6);
  }

  function remainingSecs(id: number): number {
    return Math.max(0, Math.ceil(((readyAt.get(id) ?? 0) - nowMs) / 1000));
  }

  /**
   * Store the list and (dis)arm buttons as alarms appear / leave. A fresh id is
   * armed ARM_MS from now; an id that left is forgotten (so if it ever
   * returns - e.g. deferred - it arms again).
   */
  function applyPending(rows: Alarm[]) {
    const current = new Set(rows.map((a) => a.id));
    for (const id of current) if (!readyAt.has(id)) readyAt.set(id, Date.now() + ARM_MS);
    for (const id of [...readyAt.keys()]) if (!current.has(id)) readyAt.delete(id);
    // Forget the defer picks of alarms that left (acknowledged / deferred /
    // deleted).
    for (const id of [...deferSel.keys()]) if (!current.has(id)) deferSel.delete(id);
    pending = rows;
    void fitWindow();
  }

  /**
   * The alarm sound. Played by this window (it is up whenever an alarm rings),
   * once per ring.
   */
  let audio: HTMLAudioElement | undefined = $state();

  function ring() {
    if (!audio) return;
    audio.currentTime = 0;
    audio.play().catch((err) => console.warn('[alarm window] the sound could not play:', err));
  }

  async function afterChange() {
    errorMsg = '';
    // Let the main process re-check right away: it pushes the new list here and
    // closes this window once nothing is left to acknowledge.
    const rows = await tw()?.alarms?.refresh();
    if (Array.isArray(rows)) applyPending(rows);
  }

  function showError(err: unknown) {
    errorMsg = err instanceof Error ? err.message : String(err);
    void fitWindow();
  }

  async function ack(id: number) {
    if (remainingSecs(id) > 0) return; // still disarmed - ignore
    try {
      await alarmsApi.acknowledge(lang, id);
      applyPending(pending.filter((x) => x.id !== id)); // reflect it immediately
      await afterChange();
    } catch (err) {
      showError(err);
    }
  }

  async function defer(id: number) {
    const secs = deferSecs(id);
    if (secs <= 0) return; // nothing picked
    try {
      await alarmsApi.defer(lang, id, secs);
      applyPending(pending.filter((x) => x.id !== id));
      await afterChange();
    } catch (err) {
      showError(err);
    }
  }

  onMount(() => {
    const t = tw();
    // Drive the arming countdown.
    const timer = setInterval(() => (nowMs = Date.now()), 250);
    window.addEventListener('wheel', onWheelZoom, { passive: false });
    const offPending = t?.alarms?.onPending((rows: Alarm[]) => applyPending(rows));
    t?.alarms?.onRing(() => ring());
    void (async () => {
      zoom = Number((await t?.alarms?.getZoom()) ?? 1) || 1;
      try {
        applyPending(await alarmsApi.pending(lang));
      } catch (err) {
        showError(err);
      }
      if (await t?.alarms?.takeRing()) ring();
    })();
    return () => {
      clearInterval(timer);
      window.removeEventListener('wheel', onWheelZoom);
      offPending?.();
    };
  });
</script>

<svelte:head>
  <title>Alarm</title>
</svelte:head>

<svelte:window
  onkeydown={(e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      zoomIn();
    } else if (e.key === '-') {
      e.preventDefault();
      zoomOut();
    } else if (e.key === '0') {
      e.preventDefault();
      zoomReset();
    }
  }}
/>

<audio bind:this={audio} src="/sounds/alarm-bell.ogg" preload="auto"></audio>

<div class="alarm-win">
  <!-- A slim drag strip so the frameless window can be moved out of the way.
  -->
  <div class="alarm-drag">
    <img class="alarm-ico" src="/favicon.png" alt="" width="18" height="18" />
    <span class="alarm-heading">
      {pending.length > 1
        ? context.t(
            `${pending.length} alarms`,
            `${pending.length} alarmes`,
            `${pending.length} Wecker`,
            `${pending.length} alarmas`,
            `${pending.length}件のアラーム`,
          )
        : context.t('Alarm', 'Alarme', 'Wecker', 'Alarma', 'アラーム')}
    </span>
    <div class="alarm-zoom">
      <button
        type="button"
        onclick={zoomOut}
        disabled={zoom <= ZOOM_MIN}
        aria-label={context.t('Zoom out', 'Zoom arrière', 'Verkleinern', 'Alejar', '縮小')}
        >-</button
      >
      <button
        type="button"
        class="pct"
        onclick={zoomReset}
        aria-label={context.t(
          'Reset zoom',
          'Réinitialiser le zoom',
          'Zoom zurücksetzen',
          'Restablecer zoom',
          'ズームをリセット',
        )}>{Math.round(zoom * 100)}%</button
      >
      <button
        type="button"
        onclick={zoomIn}
        disabled={zoom >= ZOOM_MAX}
        aria-label={context.t('Zoom in', 'Zoom avant', 'Vergrößern', 'Acercar', '拡大')}>+</button
      >
    </div>
  </div>
  {#if errorMsg}
    <p class="alarm-error" role="alert">{errorMsg}</p>
  {/if}
  <ul class="alarm-items">
    {#each pending as a (a.id)}
      {@const remaining = remainingSecs(a.id)}
      <li class="alarm-item">
        <div class="alarm-info">
          <span class="alarm-t">{a.title}</span>
          <span class="alarm-when">{friendlyWhen(a.triggerAt, lang)}</span>
          {#if a.description}
            <span class="alarm-desc">{a.description}</span>
          {/if}
          {#if a.recurrence}
            {@const rule = parseRecurrence(a.recurrence)}
            {#if rule}
              {@const ci = clampInfo(rule, a.triggerAt)}
              <span class="alarm-repeat-badge">&#8635; {describeRecurrence(rule, lang)}</span>
              {#if ci.clamped}
                <span class="alarm-clamp-note"
                  >{context.t(
                    `There is no day ${ci.intendedDay} this period, so the alarm rang on the last day instead.`,
                    `Il n'y a pas de jour ${ci.intendedDay} cette fois-ci : l'alarme a sonné le dernier jour à la place.`,
                    `In diesem Zeitraum gibt es keinen ${ci.intendedDay}. Tag, daher hat der Wecker stattdessen am letzten Tag geklingelt.`,
                    `Esta vez no hay día ${ci.intendedDay}, así que la alarma sonó el último día.`,
                    `今回の期間には${ci.intendedDay}日がないため、代わりに末日にアラームが鳴りました。`,
                  )}</span
                >
              {/if}
            {/if}
          {/if}
        </div>
        <div class="alarm-defer">
          <span class="defer-heading"
            >{context.t(
              'Defer by',
              'Reporter de',
              'Verschieben um',
              'Posponer',
              '延期する時間',
            )}</span
          >
          <div class="defer-row">
            <select
              class="defer-select"
              value={deferValue(a.id, 'min')}
              onchange={(e) => setDefer(a.id, 'min', e.currentTarget.value)}
            >
              <option value="">{context.t('Minutes', 'Minutes', 'Minuten', 'Minutos', '分')}</option
              >
              {#each MIN_OPTS as m (m)}
                <option value={String(m)}>{minutesLabel(m)}</option>
              {/each}
            </select>
            <select
              class="defer-select"
              value={deferValue(a.id, 'hr')}
              onchange={(e) => setDefer(a.id, 'hr', e.currentTarget.value)}
            >
              <option value="">{context.t('Hours', 'Heures', 'Stunden', 'Horas', '時間')}</option>
              {#each HOUR_OPTS as h (h)}
                <option value={String(h)}>{hoursLabel(h)}</option>
              {/each}
            </select>
            <select
              class="defer-select"
              value={deferValue(a.id, 'day')}
              onchange={(e) => setDefer(a.id, 'day', e.currentTarget.value)}
            >
              <option value="">{context.t('Days', 'Jours', 'Tage', 'Días', '日数')}</option>
              {#each DAY_OPTS as d (d)}
                <option value={String(d)}>{daysLabel(d)}</option>
              {/each}
            </select>
            <button
              class="button defer-btn"
              type="button"
              disabled={deferSecs(a.id) <= 0}
              onclick={() => void defer(a.id)}
              >{context.t(
                'Defer...',
                'Reporter...',
                'Verschieben...',
                'Posponer...',
                '延期...',
              )}</button
            >
          </div>
        </div>
        <div class="alarm-actions">
          <!-- Acknowledge is blocked while a defer time is picked, so the
               choice is explicit: defer OR acknowledge, never an acknowledge
               that silently drops the defer pick. -->
          <button
            class="button"
            type="button"
            disabled={remaining > 0 || deferSecs(a.id) > 0}
            onclick={() => void ack(a.id)}
          >
            {remaining > 0
              ? context.t(
                  `Acknowledge (${remaining})`,
                  `Acquitter (${remaining})`,
                  `Bestätigen (${remaining})`,
                  `Confirmar (${remaining})`,
                  `確認（${remaining}）`,
                )
              : context.t('Acknowledge', 'Acquitter', 'Bestätigen', 'Confirmar', '確認')}
          </button>
        </div>
      </li>
    {/each}
  </ul>
</div>

<style lang="scss">
  // The page IS the window (frameless), so it owns the whole viewport.
  :global(html),
  :global(body) {
    margin: 0;
    height: 100%;
    overflow: hidden;
  }

  // The window is exactly this box (decorations off), so it carries its own
  // border to read as a distinct surface floating over everything else.
  .alarm-win {
    height: 100vh;
    display: flex;
    flex-direction: column;
    background: var(--color-surface);
    border: 1px solid var(--color-border-strong);
    overflow: hidden;
  }

  .alarm-drag {
    flex: none;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: var(--color-surface-alt);
    border-bottom: 1px solid var(--color-border);
    cursor: default;
    user-select: none;
    // The strip moves the frameless window; its buttons stay clickable (no-drag
    // below).
    -webkit-app-region: drag;
  }

  // An open defer list (a top-layer picker) can cover the strip, but Electron's
  // drag regions follow the page layout, not the top layer: the OS window drag
  // would eat the clicks on the list's top rows and scrollbar. While a list is
  // open the strip does not drag (a click there closes the list).
  .alarm-win:has(.defer-select:open) .alarm-drag {
    -webkit-app-region: no-drag;
  }

  .alarm-ico {
    display: block;
  }

  .alarm-heading {
    font-size: 0.85rem;
    font-weight: 700;
    color: var(--color-heading);
    pointer-events: none; // let the drag region receive the events
  }

  // Zoom cluster (- / % / +) on the right of the drag strip, mirroring the main
  // app's title-bar cluster. Buttons carry no drag-region attribute, so they
  // click instead of dragging the window.
  .alarm-zoom {
    margin-left: auto;
    display: flex;
    align-items: stretch;
    gap: 2px;
    -webkit-app-region: no-drag;

    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 22px;
      cursor: pointer;
      padding: 1px 5px;
      font-size: 0.75rem;
      background: transparent;
      color: var(--color-text-muted);
      border: 1px solid var(--color-border-strong);
      border-radius: 4px;

      &.pct {
        min-width: 38px;
        font-size: 0.68rem;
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

  .alarm-items {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    // overflow-y:auto alone makes the browser compute overflow-x to `auto` too
    // (CSS spec: a non-visible axis forces the visible one to auto), so any
    // sub-pixel horizontal overflow - flex rounding, the vertical-scrollbar
    // gutter - would surface a stray horizontal scrollbar. Pin it off.
    overflow-x: hidden;
    list-style: none;
    margin: 0;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  // An alarm entry: the title + when + description sit in their own rounded
  // card; the defer + acknowledge controls live BELOW it, on the plain window
  // surface (no border, no tinted background of their own).
  .alarm-item {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  // The info card (the page background in both palettes).
  .alarm-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
    padding: 10px 12px;
    background: var(--color-bg);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-card);
  }

  // The "Defer by" block below the card: a small heading over a wrapping row of
  // the three mutually-exclusive dropdowns and the Defer button. No border/bg.
  .alarm-defer {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding: 0 2px;
  }

  .defer-heading {
    font-size: 0.72rem;
    font-weight: 600;
    color: var(--color-text-muted);
  }

  .defer-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  .defer-select {
    flex: 1 1 auto;
    min-width: 72px;
    padding: 0.2rem 0.3rem;
    font-size: 0.78rem;
    color: var(--color-text);
    background: var(--color-bg);
    border: 1px solid var(--color-border-strong);
    border-radius: 4px;

    // A customizable select: its list is drawn INSIDE the page, centred on its
    // <select> and shifted to stay inside the window; a long list (the 24
    // hours) takes the whole window height and scrolls. It may cover the
    // <select>: unlike the native popup (see HOUR_OPTS), releasing the opening
    // click over a row does not pick it. Its default arrow icon is hidden, so
    // the closed dropdowns look as before (plain boxes).
    &,
    &::picker(select) {
      appearance: base-select;
    }

    &::picker-icon {
      display: none;
    }

    &::picker(select) {
      // The whole window height (span-all), the <select>'s column; centred on
      // it, shifted to fit.
      position-area: span-all center;
      align-self: anchor-center;
      position-try-fallbacks: none;
      // A small gap to the window's top / bottom edges.
      margin-block: 6px;
      max-height: calc(100% - 12px);
      overflow-y: auto;
      // The theme's ::-webkit-scrollbar rules do not reach the picker: colour
      // its scrollbar here (else a white track in the dark palette).
      scrollbar-width: thin;
      scrollbar-color: var(--color-accent) var(--color-menu-bg);
      padding: 2px 0;
      background: var(--color-menu-bg);
      color: var(--color-menu-text);
      border: 1px solid var(--color-menu-border);
      border-radius: 4px;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.18);
    }

    option {
      gap: 0.3rem;
      padding: 0.2rem 0.6rem 0.2rem 0.4rem;
      font-size: 0.78rem;
      background: transparent;
      color: inherit;
      cursor: pointer;

      &:hover,
      &:focus-visible {
        background: var(--color-hover);
        outline: none;
      }

      &:checked {
        background: var(--color-select);
      }
    }
  }

  .defer-btn {
    flex: none;
    padding: 0.25rem 0.7rem;
    font-size: 0.78rem;
  }

  .alarm-actions {
    display: flex;
    justify-content: flex-end;
    padding: 0 2px 2px;

    .button {
      padding: 0.35rem 0.9rem;
      font-size: 0.82rem;
    }
  }

  .alarm-t {
    font-size: 0.92rem;
    font-weight: 600;
    color: var(--color-heading);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .alarm-when {
    font-size: 0.78rem;
    color: var(--color-accent-dark);
    font-variant-numeric: tabular-nums;
  }

  .alarm-desc {
    margin-top: 2px;
    font-size: 0.8rem;
    color: var(--color-text);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 6rem;
    overflow-y: auto;
  }

  // Recurrence summary ("Repeats daily") + the "date did not exist this period"
  // fallback note, below the description in the info card.
  .alarm-repeat-badge {
    margin-top: 4px;
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--color-accent-dark);
  }

  .alarm-error {
    flex: none;
    margin: 8px 8px 0;
    padding: 6px 10px;
    font-size: 0.78rem;
    color: #fff;
    background: var(--color-error);
    border-radius: var(--radius);
  }

  .alarm-clamp-note {
    margin-top: 2px;
    font-size: 0.74rem;
    color: var(--color-text-muted);
    font-style: italic;
  }
</style>
