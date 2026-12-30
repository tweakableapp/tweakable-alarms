<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<script lang="ts">
  //============================================================================
  // Root layout. Five jobs:
  //  1. Create the app's shared Context here (getAppContext), seeded with the
  //     server-loaded language (+layout.server.ts), so the titlebar, the page
  //     and the Settings modal all get the same reactive language from the
  //     first render. The language is also reported to the app's main process,
  //     for its native strings (tray menu, application menu, recovery dialog).
  //  2. Mount the app's OWN custom titlebar (Titlebar.svelte - the window is
  //     frameless, electron/main.cjs). It carries the Assistant button (never
  //     remove it), the Settings gear, and the window controls.
  //  3. Mount the app's OWN Settings modal (AppSettings) once, over every
  //     route. The titlebar's gear opens it (a window event) - fully malleable.
  //  4. Wire the app-window zoom: Ctrl/Cmd + wheel anywhere (that a pane didn't
  //     already claim) zooms the whole window, through the app's own main
  //     process (persisted).
  //  5. Leaving the app never happens silently (alarms only ring while it
  //     runs): the window's close button asks "keep running in the background,
  //     or exit?" (unless Settings > General says to keep running), and the
  //     tray's quit item (and Cmd+Q on macOS) ask to confirm the exit.
  //
  // The small always-on-top ALARM WINDOW loads the /alarm-window route: it gets
  // this layout BARE (just the page - no titlebar, Settings, leave dialog or
  // window zoom; it has its own zoom).
  //============================================================================

  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { getAppContext } from '$lib/common/context.svelte';
  import { setAppTz } from '$lib/common/tz';
  import { weekStartPref } from '$lib/client/weekStart.svelte';
  import Titlebar from '$lib/client/Titlebar.svelte';
  import AppSettings from '$lib/client/AppSettings.svelte';
  import { appName } from '$lib/client/appName';
  import ConfirmDialog from '$lib/client/ConfirmDialog.svelte';
  import RecoveryCard from '$lib/client/RecoveryCard.svelte';
  // The app's shared look: the starter's tokens + primitives (ui.css) and the
  // alarm screens' palette + controls (theme.scss), applied to every page.
  import '$lib/client/ui.css';
  import '$lib/client/theme.scss';
  import type { LayoutProps } from './$types';

  const { children, data }: LayoutProps = $props();

  /**
   * Seed the shared Context with the server-loaded language on this first call.
   * Reading `data` once to seed is intentional (language is set for the
   * session), so silence the reactivity hint.
   */
  // svelte-ignore state_referenced_locally
  const context = getAppContext(data?.lang);

  // Report the language to the main process at load and on every change
  // (Settings > General). The page's own lang too: it picks the right glyphs
  // (Japanese, not Chinese, forms of the same characters) and line breaking.
  // Effects run in the browser only; standalone runs have no bridge.
  $effect(() => {
    const lang = context.getCurrentLang();
    document.documentElement.lang = lang;
    window.tweakable?.setLang?.(lang);
  });

  // The app's time zone (the backend's, from +layout.server.ts), set before any
  // page reads an alarm time. A change in Settings reloads the window, so
  // reading it once is enough.
  // svelte-ignore state_referenced_locally
  if (data?.tz) setAppTz(data.tz);

  // The calendars' first day of the week (+layout.server.ts); Settings >
  // General > Date and time switches it live.
  // svelte-ignore state_referenced_locally
  weekStartPref.value = data?.weekStart === 1 ? 1 : 0;

  /**
   * Fixed for the window's lifetime: a window never navigates between the two.
   */
  const isAlarmWindow = page.url.pathname.startsWith('/alarm-window');

  /**
   * True while an apply is in progress: the backend restarts + the page reloads
   * (or, for a main-process change, the app relaunches). The core signals the
   * start the moment the user confirms Apply - before the rebuild - so the
   * loading indicator appears immediately; it keeps the window feeling present
   * (it never closes).
   */
  let reloading = $state(false);

  /**
   * The leave dialog (see job 5): 'close' = the window's close button
   * (background / exit / cancel), 'exit' = an explicit Exit (exit / cancel);
   * null = closed.
   */
  let leaveDialog = $state<'close' | 'exit' | null>(null);
  let backgroundBtn: HTMLButtonElement | undefined = $state();

  function confirmExit() {
    leaveDialog = null;
    void window.tweakable?.exit?.quit();
  }

  function keepRunning() {
    leaveDialog = null;
    void window.tweakable?.exit?.hide();
  }
  // The safe choice has the focus, so Enter keeps the app running.
  $effect(() => {
    if (leaveDialog === 'close') backgroundBtn?.focus();
  });

  onMount(() => {
    if (isAlarmWindow) return;
    const tw = typeof window !== 'undefined' ? window.tweakable : undefined;

    // Tell the main process the app has mounted/hydrated, so its "never became
    // ready" watchdog knows the page actually came up (a load that finishes but
    // never mounts is a blank screen the in-app boundary can't catch).
    // Best-effort - standalone runs have no bridge.
    tw?.recovery?.ready?.();

    // An apply started - show ONLY the slim top progress line, leaving the page
    // fully visible. The window is NOT restarted for an in-place apply (soft
    // reload / HMR), so a full-screen overlay would only flash an "Updating..."
    // screen over an otherwise-usable page (a full relaunch replaces the window
    // anyway). On success the page reloads, clearing it (a fresh page mounts
    // with reloading = false); if the apply FAILS (build error, no reload),
    // onApplyAborted clears it so the line isn't left up.
    tw?.lifecycle?.onReloading(() => (reloading = true));
    tw?.lifecycle?.onApplyAborted(() => (reloading = false));

    // The window's close button and the tray's quit item (both from the main
    // process) ask first.
    tw?.exit?.onRequestClose(() => (leaveDialog = 'close'));
    tw?.exit?.onRequestExit(() => (leaveDialog = 'exit'));
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && leaveDialog) {
        e.preventDefault();
        leaveDialog = null;
      }
    };
    document.addEventListener('keydown', onKey);

    // Ctrl/Cmd + wheel zooms the whole app window. A pane that wants its own
    // zoom (the home page's editor pane) handles the event in the capture phase
    // and stops propagation, so this bubble-phase handler only fires for the
    // rest of the window. preventDefault stops Chromium's own ctrl+wheel zoom -
    // we apply a persisted factor in the main process instead
    // (window.tweakable.win.zoomBy), so it survives relaunches.
    const win = tw?.win;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      void win?.zoomBy(e.deltaY < 0 ? 0.1 : -0.1);
    };
    if (win?.zoomBy) window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', onWheel);
    };
  });
</script>

{#if isAlarmWindow}
  {@render children()}
{:else}
  <div class="app-frame">
    <Titlebar />
    <div class="app-content">
      <svelte:boundary>
        {@render children()}

        {#snippet failed(error: any)}
          <!-- A client-side render crash in a page component lands here
               (SvelteKit's own +error.svelte only catches load / SSR /
               navigation errors). The Titlebar above sits OUTSIDE this
               boundary, so its Assistant button stays reachable to fix the app
               or restore a version. -->
          <RecoveryCard detail={String((error && (error.stack || error.message)) || error)} />
        {/snippet}
      </svelte:boundary>

      {#if reloading}
        <!-- Apply/restart loading state: ONLY a slim indeterminate line pinned
             to the content's top edge, page left fully visible. The window is
             not restarted for an in-place apply, so no full-screen overlay (it
             would only flash over the page). -->
        <div
          class="app-loading-bar"
          role="status"
          aria-live="polite"
          aria-label={context.t(
            'Updating the app…',
            "Mise à jour de l'application…",
            'App wird aktualisiert…',
            'Actualizando la app…',
            'アプリを更新しています…',
          )}
        ></div>
      {/if}
    </div>
  </div>

  <AppSettings />

  {#if leaveDialog}
    <!-- The leave dialog: only its buttons / Esc close it. -->
    <ConfirmDialog
      id="leave-title"
      wide={leaveDialog === 'close'}
      title={leaveDialog === 'close'
        ? context.t(
            `Close ${appName()}?`,
            `Fermer ${appName()} ?`,
            `${appName()} schließen?`,
            `¿Cerrar ${appName()}?`,
            `${appName()}を閉じますか？`,
          )
        : context.t(
            `Exit ${appName()}?`,
            `Quitter ${appName()} ?`,
            `${appName()} beenden?`,
            `¿Salir de ${appName()}?`,
            `${appName()}を終了しますか？`,
          )}
    >
      {leaveDialog === 'close'
        ? context.t(
            'Alarms only ring while the app runs. Keep it running in the background (it opens again from your menu or the tray icon), or exit it?',
            "Les alarmes ne sonnent que pendant que l'application tourne. La garder active en arrière-plan (elle se rouvre depuis votre menu ou l'icône de la zone de notification), ou la quitter ?",
            'Wecker klingeln nur, solange die App läuft. Soll sie im Hintergrund weiterlaufen (du öffnest sie wieder über dein Menü oder das Tray-Symbol), oder willst du sie beenden?',
            'Las alarmas solo suenan mientras la app se ejecuta. ¿Mantenerla en segundo plano (se vuelve a abrir desde tu menú o el icono de la bandeja del sistema) o salir?',
            'アラームはアプリの実行中にのみ鳴ります。バックグラウンドで実行を続けますか（メニューまたはトレイアイコンから再び開けます）、それとも終了しますか？',
          )
        : context.t(
            `${appName()} will stop running and no alarms will ring until you open it again.`,
            `${appName()} s'arrêtera et aucune alarme ne sonnera tant que vous ne l'aurez pas rouverte.`,
            `${appName()} wird beendet, und bis du es wieder öffnest, klingelt kein Wecker.`,
            `${appName()} dejará de ejecutarse y ninguna alarma sonará hasta que vuelvas a abrirla.`,
            `${appName()}は停止し、もう一度開くまでアラームは鳴りません。`,
          )}
      {#snippet actions()}
        <button class="button btn-secondary" type="button" onclick={() => (leaveDialog = null)}
          >{context.t('Cancel', 'Annuler', 'Abbrechen', 'Cancelar', 'キャンセル')}</button
        >
        <button class="button btn-danger" type="button" onclick={confirmExit}
          >{context.t('Exit', 'Quitter', 'Beenden', 'Salir', '終了')}</button
        >
        {#if leaveDialog === 'close'}
          <button
            class="button btn-primary"
            type="button"
            bind:this={backgroundBtn}
            onclick={keepRunning}
            >{context.t(
              'Keep running in the background',
              'Garder active en arrière-plan',
              'Im Hintergrund weiterlaufen lassen',
              'Seguir en segundo plano',
              'バックグラウンドで実行を続ける',
            )}</button
          >
        {/if}
      {/snippet}
    </ConfirmDialog>
  {/if}
{/if}

<style>
  /*
   * Japanese wraps between phrases, not between any two characters (Chromium
   * reads the page's lang, set from the app's language above).
   */
  :global(html:lang(ja) body) {
    word-break: auto-phrase;
  }

  /*
   * The frame owns the viewport: titlebar on top, the page filling the rest.
   * (The page's own root uses height: 100% against .app-content, a real box.)
   */
  .app-frame {
    height: 100dvh;
    width: 100%;
    display: flex;
    flex-direction: column;
  }
  .app-content {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
    /*
     * Anchor the loading line to the content area (it sits over the page top,
     * not the titlebar, so the Assistant button stays reachable while an apply
     * is in flight).
     */
    position: relative;
  }

  /*
   * Apply/restart loading indicator: a slim full-width indeterminate bar pinned
   * to the top edge of the content area. The page stays fully visible under it
   * (no dimming overlay) - the window is not restarted for an in-place apply,
   * so the line is enough to say "updating".
   */
  .app-loading-bar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 3px;
    overflow: hidden;
    background: rgba(194, 84, 44, 0.16);
    z-index: 2001;
  }
  .app-loading-bar::before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    width: 40%;
    background: #c2542c;
    animation: app-loading-slide 1.15s ease-in-out infinite;
  }
  @keyframes app-loading-slide {
    from {
      left: -40%;
    }
    to {
      left: 100%;
    }
  }
</style>
