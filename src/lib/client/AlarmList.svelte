<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--
  The home page's alarm list (its top-right section): the alarms of the day
  selected on the calendar, or of the whole month on screen. A row is a
  full-width button - picking it selects the alarm the editor below edits
  (onSelect, the page's); an alarm already rung is dimmed so the ones to come
  read first. A title cut by the ellipsis shows whole in a tooltip once the
  pointer rests 500 ms on it (Tooltip.svelte).
-->
<script lang="ts">
  import { getAppContext } from '$lib/common/context.svelte';
  import { friendlyWhen } from '$lib/common/alarmTime';
  import type { ListItem } from '$lib/common/alarmLists';
  import { untrack } from 'svelte';
  import RepeatMark from './RepeatMark.svelte';
  import Tooltip from './Tooltip.svelte';
  import { HoverTip } from './hoverTip.svelte';

  const {
    items,
    selectedId,
    onSelect,
    repeatSummary,
  }: {
    items: ListItem[];
    /**
     * The alarm the editor edits.
     */
    selectedId: number | null;
    onSelect: (id: number) => void;
    /**
     * A repeating alarm's rule in words, for its glyph's tooltip.
     */
    repeatSummary: (id: number) => string;
  } = $props();

  const context = getAppContext();
  const lang = $derived(context.getCurrentLang());

  /**
   * A title cut by the ellipsis shows whole in a tooltip (Tooltip.svelte)
   * once the pointer rests on it; it closes when the list changes, and shows
   * again after the delay if the pointer still rests on the same title.
   */
  const tips = new HoverTip();
  $effect(() => {
    void items;
    untrack(tips.refresh);
  });
  const isPast = (triggerAt: number) => triggerAt * 1000 < Date.now();
</script>

{#if items.length === 0}
  <p class="alarm-empty">
    {context.t(
      'No alarms.',
      'Aucune alarme.',
      'Keine Wecker.',
      'No hay alarmas.',
      'アラームはありません。',
    )}
  </p>
{:else}
  <ul class="alarm-list">
    {#each items as item (item.key)}
      <li>
        <button
          type="button"
          class="alarm-row"
          class:past={isPast(item.triggerAt)}
          class:selected={item.id === selectedId}
          onclick={() => onSelect(item.id)}
        >
          <span class="alarm-when">{friendlyWhen(item.triggerAt, lang)}</span>
          <span class="alarm-title" {@attach tips.on(() => item.title, '.alarm-row')}>
            {item.title}
            {#if item.recurring}<RepeatMark summary={repeatSummary(item.id)} />{/if}
          </span>
        </button>
      </li>
    {/each}
  </ul>
{/if}

{#if tips.current}
  {@const tip = tips.current}
  {#key tip}
    <Tooltip text={tip.text} anchor={tip.anchor} row={tip.row} onclose={tips.close} />
  {/key}
{/if}

<style lang="scss">
  // The empty state: one quiet italic line.
  .alarm-empty {
    margin: 0;
    color: var(--color-text);
    font-style: italic;
    font-size: 0.85rem;
    line-height: 1.5;
  }

  .alarm-list {
    list-style: none;
    margin: 0;
    padding: 0;

    li:last-child .alarm-row {
      border-bottom: none;
    }
  }

  // A row is a full-width button (the list is selectable: clicking a row picks
  // the alarm the bottom section will edit).
  .alarm-row {
    display: flex;
    flex-direction: row;
    align-items: baseline;
    gap: 8px;
    width: 100%;
    padding: 4px 8px;
    text-align: left;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--color-border);
    // No rounding: keeps the selected row's left accent bar straight/plain,
    // matching the "Next alarms" list (a rounded rect clips the inset bar into
    // a curved "round left border").
    border-radius: 0;
    cursor: pointer;

    // Date/time leads the line: fixed-ish, does not shrink, so titles align.
    .alarm-when {
      flex: none;
      font-size: 0.76rem;
      color: var(--color-accent-dark);
      font-variant-numeric: tabular-nums;
    }

    // Title fills the rest of the line and truncates rather than wrapping.
    .alarm-title {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.88rem;
      font-weight: 600;
      color: var(--color-heading);
    }

    &:hover {
      background: var(--color-hover);
    }

    // Past (already fired): the subtle style - the whole row recedes and reads
    // in italic.
    &.past {
      opacity: 0.6;
      font-style: italic;

      .alarm-title {
        font-weight: 500;
        color: var(--color-text-muted);
      }

      .alarm-when {
        color: var(--color-text-muted);
      }
    }

    // Selected row (the one the editor targets): a grey lift plus a blue accent
    // bar down the left, drawn as an inset shadow so it adds no layout shift.
    // Wins over the past dimming so the selection stays visible on a past
    // alarm.
    &.selected {
      background: var(--color-select);
      box-shadow: inset 3px 0 0 var(--color-select-active);
      opacity: 1;
    }
  }
</style>
