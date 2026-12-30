<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--
  The "Next alarms" list (the home page's left pane, under the calendar): the
  next occurrences from now, always - independent of the day selected on the
  calendar. A compact, stacked row (the "when" line over the title) to fit the
  narrow column. Picking one is the page's (onSelect): it selects the
  occurrence's day and the alarm. A title cut by the ellipsis shows whole in a
  tooltip once the pointer rests 500 ms on it (Tooltip.svelte).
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
    selectedKey,
    onSelect,
    repeatSummary,
  }: {
    items: ListItem[];
    /**
     * The picked occurrence (its key), if it was picked here.
     */
    selectedKey: string | null;
    onSelect: (item: ListItem) => void;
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
</script>

<div class="next-alarms">
  <h3 class="next-alarms-head">
    {context.t(
      'Next alarms',
      'Prochaines alarmes',
      'Nächste Wecker',
      'Próximas alarmas',
      '今後のアラーム',
    )}
  </h3>
  {#if items.length === 0}
    <p class="next-empty">
      {context.t(
        'No upcoming alarms.',
        'Aucune alarme à venir.',
        'Keine anstehenden Wecker.',
        'No hay próximas alarmas.',
        '今後のアラームはありません。',
      )}
    </p>
  {:else}
    <ul class="next-list">
      {#each items as item (item.key)}
        <li>
          <button
            type="button"
            class="next-row"
            class:selected={item.key === selectedKey}
            onclick={() => onSelect(item)}
          >
            <span class="next-when">{friendlyWhen(item.triggerAt, lang)}</span>
            <span class="next-title" {@attach tips.on(() => item.title, '.next-row')}>
              {item.title}
              {#if item.recurring}<RepeatMark summary={repeatSummary(item.id)} />{/if}
            </span>
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

{#if tips.current}
  {@const tip = tips.current}
  {#key tip}
    <Tooltip text={tip.text} anchor={tip.anchor} row={tip.row} onclose={tips.close} />
  {/key}
{/if}

<style lang="scss">
  //=====================================
  // "Next alarms" list under the calendar in the left pane: the next N upcoming
  // occurrences from now, always (not tied to the selected day). A compact,
  // stacked row (the "when" line over the title) to fit the narrow column; the
  // selected row gets the same grey lift + blue accent bar as the top list.
  //=====================================
  .next-alarms-head {
    margin: 0 0 8px;
    font-size: 0.78rem;
    font-weight: 600;
    letter-spacing: 0.02em;
    color: var(--color-heading);
  }

  // The empty state: one quiet italic line.
  .next-empty {
    margin: 0;
    color: var(--color-text);
    font-style: italic;
    font-size: 0.85rem;
    line-height: 1.5;
  }

  .next-list {
    list-style: none;
    margin: 0;
    padding: 0;

    // A hairline separator between rows (like the top alarm list); the last row
    // drops it so the list doesn't end on a dangling rule.
    li:last-child .next-row {
      border-bottom: none;
    }
  }

  .next-row {
    display: flex;
    flex-direction: column;
    // Stretch (not flex-start) so the title span spans the row width and can
    // ellipsis-truncate; text-align keeps the content itself left-aligned.
    align-items: stretch;
    gap: 1px;
    width: 100%;
    min-width: 0;
    padding: 5px 8px;
    text-align: left;
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--color-border);
    border-radius: 0;
    cursor: pointer;

    .next-when {
      font-size: 0.72rem;
      color: var(--color-accent-dark);
      font-variant-numeric: tabular-nums;
    }

    .next-title {
      width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 0.84rem;
      font-weight: 600;
      color: var(--color-heading);
    }

    &:hover {
      background: var(--color-hover);
    }

    // Selected occurrence: the same lift + accent bar the top list uses.
    &.selected {
      background: var(--color-select);
      box-shadow: inset 3px 0 0 var(--color-select-active);
    }
  }
</style>
