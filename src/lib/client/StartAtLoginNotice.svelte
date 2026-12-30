<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<script lang="ts">
  //============================================================================
  // StartAtLoginNotice.svelte - a small card, shown once at the app's first
  // launch, when the app can start at login (an installed app): it now starts
  // by itself, hidden in the background (electron/autostart.cjs turns it on by
  // default), or it can be turned on - plus any step only the user can take.
  // Nothing shows without that (a dev run, a system without login entries).
  // The home page shows it while the `welcomeSeen` setting is unset and calls
  // onClose when it is dismissed (which saves the setting).
  //============================================================================

  import { onMount } from 'svelte';
  import { getAppContext } from '$lib/common/context.svelte';
  import { APP_NAME_FALLBACK, appName } from './appName';
  import { autostartSteps, type AutostartState } from './autostart';

  interface Props {
    onClose: () => void;
  }
  const { onClose }: Props = $props();

  const context = getAppContext();
  const tw = () => (typeof window !== 'undefined' ? window.tweakable : undefined);

  /**
   * The server render has no bridge: the manifest's name takes over once
   * mounted.
   */
  let name = $state(APP_NAME_FALLBACK);
  /**
   * Start at login, from the main process. Null until it answers (or with no
   * bridge): the card stays hidden.
   */
  let autostart = $state<AutostartState | null>(null);
  const shown = $derived(!!autostart && (autostart.enabled || autostart.supported));
  const todo = $derived(autostart ? autostartSteps(autostart) : []);

  /**
   * Settings > General holds the "Start at login" switch.
   */
  function openSettings() {
    window.dispatchEvent(
      new CustomEvent('tweakable:open-settings', { detail: { section: 'general' } }),
    );
    onClose();
  }

  onMount(() => {
    name = appName();
    void Promise.resolve(tw()?.autostart?.get?.())
      .then((s: AutostartState | undefined) => {
        if (s) autostart = s;
      })
      .catch(() => {
        /* no answer - the card just stays hidden */
      });
  });
</script>

{#if shown && autostart}
  <div class="notice" role="dialog" aria-modal="false" aria-labelledby="start-at-login-title">
    <h2 id="start-at-login-title">
      {autostart.enabled
        ? context.t(
            'Starts at login',
            "Démarre à l'ouverture de session",
            'Startet bei der Anmeldung',
            'Se abre al iniciar sesión',
            'ログイン時に起動します',
          )
        : context.t(
            'Start at login',
            "Démarrage à l'ouverture de session",
            'Bei der Anmeldung starten',
            'Abrir al iniciar sesión',
            'ログイン時に起動',
          )}
    </h2>
    <p>
      {autostart.enabled
        ? context.t(
            `${name} now starts by itself when you log in, hidden in the background (only its tray icon shows), so alarms ring even if you never open it.`,
            `${name} démarre désormais tout seul à l'ouverture de session, masqué en arrière-plan (seule son icône de notification apparaît) : les alarmes sonnent même si vous ne l'ouvrez jamais.`,
            `${name} startet jetzt bei der Anmeldung von selbst, versteckt im Hintergrund (nur sein Tray-Symbol ist zu sehen), damit Wecker auch dann klingeln, wenn du es nie öffnest.`,
            `${name} ahora se inicia sola al iniciar sesión, oculta en segundo plano (solo se ve su icono en la bandeja del sistema), para que las alarmas suenen aunque nunca la abras.`,
            `${name}はログイン時にバックグラウンドで非表示のまま自動的に起動するようになりました（トレイアイコンのみ表示）。一度も開かなくてもアラームが鳴ります。`,
          )
        : context.t(
            `${name} can start by itself when you log in, hidden in the background, so alarms ring even if you never open it.`,
            `${name} peut démarrer tout seul à l'ouverture de session, masqué en arrière-plan, pour que les alarmes sonnent même si vous ne l'ouvrez jamais.`,
            `${name} kann bei der Anmeldung von selbst starten, versteckt im Hintergrund, damit Wecker auch dann klingeln, wenn du es nie öffnest.`,
            `${name} puede iniciarse sola al iniciar sesión, oculta en segundo plano, para que las alarmas suenen aunque nunca la abras.`,
            `${name}はログイン時にバックグラウンドで非表示のまま自動的に起動できるため、一度も開かなくてもアラームが鳴ります。`,
          )}
    </p>
    {#if todo.length}
      <ul>
        {#each todo as step, i (i)}
          <li>{context.t(step.en, step.fr, step.de, step.es, step.ja)}</li>
        {/each}
      </ul>
    {/if}
    <div class="actions">
      <button class="ui-btn" type="button" onclick={openSettings}>
        {autostart.enabled
          ? context.t(
              'Change in Settings',
              'Modifier dans les Paramètres',
              'In den Einstellungen ändern',
              'Cambiar en Ajustes',
              '設定で変更',
            )
          : context.t(
              'Turn on in Settings',
              'Activer dans les Paramètres',
              'In den Einstellungen aktivieren',
              'Activar en Ajustes',
              '設定でオンにする',
            )}
      </button>
      <button class="ui-btn primary" type="button" onclick={onClose}>
        {context.t('OK', 'OK', 'OK', 'Aceptar', 'OK')}
      </button>
    </div>
  </div>
{/if}

<style>
  /*
   * A card in the bottom-right corner, over the app but not blocking it. Below
   * the Settings / New alarm dialogs (1000), so opening Settings covers it.
   */
  .notice {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 900;
    width: min(380px, calc(100% - 40px));
    box-sizing: border-box;
    padding: 14px 16px 12px;
    background: var(--bg);
    color: var(--text);
    border: 1px solid var(--border-strong);
    border-radius: 10px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.25);
    font-size: 0.86rem;
    line-height: 1.5;
    animation: notice-in 0.25s ease-out;
  }
  h2 {
    margin: 0 0 6px;
    font-size: 0.95rem;
    color: var(--heading);
  }
  p {
    margin: 0;
  }
  ul {
    margin: 6px 0 0;
    padding-left: 18px;
  }
  li + li {
    margin-top: 4px;
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }

  @keyframes notice-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
