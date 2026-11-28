<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<!--
  A confirmation dialog in the app's look (the app icon, a title, a message, its
  buttons): the home page's "Discard changes?" and "Delete this alarm?", the
  layout's "Close / Exit <app name>?". Styled by the global .modal-backdrop /
  .confirm rules (theme.scss). The backdrop does not close it - only its buttons
  (and the caller's Esc handling) do.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';

  const {
    id,
    title,
    wide = false,
    children,
    actions,
  }: {
    /**
     * The title's id (the dialog's accessible name).
     */
    id: string;
    title: string;
    /**
     * Room for three buttons on one line.
     */
    wide?: boolean;
    /**
     * The message.
     */
    children: Snippet;
    /**
     * The buttons, safest first.
     */
    actions: Snippet;
  } = $props();
</script>

<div class="modal-backdrop">
  <div class="confirm" class:wide role="dialog" aria-modal="true" aria-labelledby={id}>
    <img class="confirm-icon" src="/favicon.png" alt="" width="52" height="52" />
    <h2 {id}>{title}</h2>
    <p>{@render children()}</p>
    <div class="confirm-actions">{@render actions()}</div>
  </div>
</div>
