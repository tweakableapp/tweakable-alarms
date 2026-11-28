<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!-- The little "repeats" glyph after a repeating alarm's title in the lists;
     its tooltip says the rule. -->
<script lang="ts">
  import { tip } from './tooltip';

  const { summary }: { summary: string } = $props();
</script>

<span class="alarm-repeat" use:tip={summary}>&#8635;</span>

<style>
  .alarm-repeat {
    margin-left: 4px;
    font-size: 0.8em;
    color: var(--color-accent-dark);
    cursor: help;
  }
</style>
