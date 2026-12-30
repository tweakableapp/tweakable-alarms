<!-- SPDX-License-Identifier: LicenseRef-Tweakable -->
<!-- Copyright (c) Tweakable - https://tweakable.app/license -->

<script lang="ts">
  //============================================================================
  // AppSettings.svelte - the APP's OWN Settings modal.
  //
  // This is the thing that opens when you click the gear in the app's titlebar.
  // Everything here - the title, the sections, their contents, the styling -
  // lives IN the app, so it is fully malleable: ask the assistant to rename the
  // title, add a domain-specific section, reorder things, or drop a section you
  // don't want. The app owns its whole window + main process, so these sections
  // are plain app code - no core "doors":
  //
  //   - App-only settings read/write the app's own database over HTTP (e.g.
  //     Language, via /api/settings/lang). This is where the settings you add
  //     for your app go.
  //   - Native settings (About / Appearance theme) talk to the app's OWN main
  //     process through the preload bridge (window.tweakable.info / .theme) -
  //     the app's own Electron code (electron/main.cjs), not a core service.
  //
  // The look deliberately mirrors the assistant's own Settings modal (the
  // dialog chrome and the settings look in ui.css) so the two feel like one
  // product.
  //============================================================================

  import { onMount } from 'svelte';
  import { LANGS, getAppContext, langName } from '$lib/common/context.svelte';
  import AssistantMark from './AssistantMark.svelte';
  import ShortcutsSettings from './ShortcutsSettings.svelte';
  import {
    APP_VERSION_SHOWN_EVENT,
    TWEAKABLE_VERSIONS_SHOWN_EVENT,
    ZOOM_CONTROL_EVENT,
  } from './appearancePrefs.svelte';
  import { ASK_FOR_FILE_TYPE, openWithSteps } from './openWith';
  import {
    AUTOSTART_UNKNOWN,
    autostartHelp,
    autostartSteps,
    type AutostartState,
  } from './autostart';
  import { allTimeZones } from '$lib/common/tz';
  import { weekStartPref } from './weekStart.svelte';

  const context = getAppContext();

  /**
   * The app's OWN main-process bridge (preload's window.tweakable). Absent
   * during SSR and in a plain browser (vite dev without Electron) - guard every
   * use.
   */
  const tw = () => (typeof window !== 'undefined' ? window.tweakable : undefined);

  /**
   * macOS puts window/close controls on the left, so on Mac the modal's close
   * control becomes a red traffic-light dot in the top-left (mirrors the native
   * window buttons + the Titlebar).
   */
  const isMac = tw()?.platform === 'darwin';

  /**
   * Whether the app has global shortcuts (defined in electron/main.cjs): the
   * Shortcuts section only shows then.
   */
  let hasShortcuts = $state(false);

  const SECTIONS = $derived(
    [
      {
        id: 'general',
        label: () => context.t('General', 'Général', 'Allgemein', 'General', '一般'),
      },
      {
        id: 'appearance',
        label: () => context.t('Appearance', 'Apparence', 'Darstellung', 'Apariencia', '外観'),
      },
      { id: 'language', label: () => context.t('Language', 'Langue', 'Sprache', 'Idioma', '言語') },
      {
        id: 'shortcuts',
        label: () =>
          context.t(
            'Shortcuts',
            'Raccourcis',
            'Tastenkürzel',
            'Atajos de teclado',
            'ショートカット',
          ),
      },
      {
        id: 'open-with',
        label: () =>
          context.t('Open with', 'Ouvrir avec', 'Öffnen mit', 'Abrir con', 'プログラムから開く'),
      },
      {
        id: 'about',
        label: () => context.t('About', 'À propos', 'Über', 'Acerca de', 'バージョン情報'),
      },
    ].filter((s) => s.id !== 'shortcuts' || hasShortcuts),
  );

  let open = $state(false);
  let section = $state('general');

  /**
   * Native-surface state (from the app's own main process).
   */
  let info: any = $state(null);
  let theme = $state('system');
  let zoomControl = $state(true);
  let appVersionShown = $state(true);
  let tweakableVersionsShown = $state(false);
  /**
   * The window's live zoom factor (from the main process). Fed to the modal as
   * --set-zoom so the Mac close dot can hold a constant real size at any zoom,
   * like the native window buttons (see the chrome's CSS in ui.css).
   */
  let zoom = $state(1);

  const currentLang = $derived(context.getCurrentLang());

  /**
   * --- General: how the app keeps ringing alarms (through the app's own main
   *     process), and its time zone (through its backend) --- Start at login
   *     (Windows / macOS / Linux - electron/autostart.cjs): a login entry that
   *     starts the app hidden, on by default. Its wording + the steps only the
   *     user can take: ./autostart.ts.
   * What the window's close button does (the main process's app-prefs.json):
   * ask, or hide to the background. Never "exit" - leaving the app is always
   * deliberate.
   */
  let closeBehavior = $state<'ask' | 'background'>('ask');
  let autostart = $state<AutostartState>(AUTOSTART_UNKNOWN);
  const autostartHow = $derived(autostartHelp(autostart));
  const autostartTodo = $derived(autostartSteps(autostart));
  /**
   * The watchdog (Windows / macOS / Linux - electron/watchdog.cjs): checks
   * every minute, outside the app, that it runs and responds, and asks to
   * relaunch it when not. Installed by the app itself, on by default.
   */
  let watchdog = $state<{ supported: boolean; enabled: boolean; reason: string }>({
    supported: false,
    enabled: false,
    reason: '',
  });
  /**
   * The app's time zone (the backend's /api/settings/timezone): '' = follow
   * this computer, else an IANA zone picked here. A change re-times the
   * repeating alarms on the backend, then reloads the window so every screen
   * reads the new zone (common/tz.ts).
   */
  let tz = $state({ setting: '', effective: '', system: '' });
  let tzBusy = $state(false);
  let tzError = $state('');
  const tzZones = $derived.by(() => {
    const zones = allTimeZones();
    return tz.setting && !zones.includes(tz.setting) ? [tz.setting, ...zones] : zones;
  });
  const tzLabel = (zone: string) => zone.replaceAll('_', ' ');
  const systemTzLabel = $derived(tzLabel(tz.system));

  async function loadGeneral() {
    const t = tw();
    autostart = (await t?.autostart?.get?.()) ?? autostart;
    watchdog = (await t?.watchdog?.get?.()) ?? watchdog;
    closeBehavior = (await t?.exit?.getCloseBehavior?.()) ?? closeBehavior;
    tzError = '';
    try {
      const res = await fetch('/api/settings/timezone');
      if (res.ok) tz = await res.json();
    } catch {
      /* backend unreachable - the picker keeps its last value */
    }
  }

  async function setTimezone(next: string) {
    if (tzBusy || next === tz.setting) return;
    tzBusy = true;
    tzError = '';
    try {
      const res = await fetch(`/api/settings/timezone?lang=${currentLang}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ timezone: next }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.message || `HTTP ${res.status}`);
      }
      // Every screen reads the zone once (the layout sets it): start them over
      // in the new one. The main process re-checks what must ring now.
      void tw()?.alarms?.refresh?.();
      location.reload();
    } catch (err) {
      tzError = err instanceof Error ? err.message : String(err);
      tzBusy = false;
    }
  }

  async function setCloseBehavior(next: 'ask' | 'background') {
    closeBehavior = (await tw()?.exit?.setCloseBehavior?.(next)) ?? next;
  }

  async function setAutostart(next: boolean) {
    autostart = (await tw()?.autostart?.set?.(next)) ?? autostart;
  }

  async function setWatchdog(next: boolean) {
    watchdog = (await tw()?.watchdog?.set?.(next)) ?? watchdog;
  }

  /**
   * Test sound: plays the alarm sound right here (the alarm window plays the
   * same file).
   */
  function testSound() {
    void new Audio('/sounds/alarm-bell.ogg').play().catch(() => {
      /* no audio output - nothing to do */
    });
  }

  /**
   * Width of the section list, driven by dragging the divider at its right edge
   * (or the arrow keys on it). Loaded from the app's saved layout
   * (/api/settings/layout) when the modal opens, saved there on drag end; null
   * = the default. The drag also keeps the content pane at least PANE_MIN wide.
   */
  const NAV_DEFAULT = 180;
  const NAV_MIN = 120;
  const NAV_MAX = 420;
  const PANE_MIN = 320;
  let navW: number | null = $state(null);
  let bodyEl: HTMLElement | null = $state(null);

  function clampNavW(w: number) {
    const body = bodyEl?.getBoundingClientRect().width ?? Infinity;
    const max = Math.max(NAV_MIN, Math.min(NAV_MAX, body - PANE_MIN));
    return Math.round(Math.max(NAV_MIN, Math.min(max, w)));
  }

  function saveNavW(w: number) {
    navW = clampNavW(w);
    void fetch(`/api/settings/layout?lang=${currentLang}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settingsNavW: navW }),
    }).catch(() => {
      /* backend unreachable - the next change retries */
    });
  }

  function onResizeNav(e: PointerEvent) {
    e.preventDefault();
    const handle = e.currentTarget as HTMLElement;
    const nav = handle.previousElementSibling as HTMLElement;
    const startX = e.clientX;
    const startW = nav.getBoundingClientRect().width;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      navW = clampNavW(startW + (ev.clientX - startX));
    };
    const up = () => {
      handle.releasePointerCapture(e.pointerId);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      if (navW != null) saveNavW(navW);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  }

  function onNavKey(e: KeyboardEvent) {
    const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!step) return;
    e.preventDefault();
    saveNavW((navW ?? NAV_DEFAULT) + step);
  }

  async function loadNavW() {
    try {
      const layout = await (await fetch(`/api/settings/layout?lang=${currentLang}`)).json();
      if (Number.isFinite(layout?.settingsNavW)) navW = clampNavW(layout.settingsNavW);
    } catch {
      /* backend unreachable - keep the default width */
    }
  }

  /**
   * Open Settings, on `requested` (a section id) when given, else on the
   * section last shown.
   */
  async function openModal(requested?: string) {
    if (requested && SECTIONS.some((s) => s.id === requested)) section = requested;
    open = true;
    void loadNavW();
    const t = tw();
    if (t) {
      info = await t.info?.();
      theme = (await t.theme?.get()) ?? 'system';
      zoomControl = (await t.win?.getZoomControl?.()) ?? true;
      appVersionShown = (await t.win?.getAppVersionShown?.()) ?? true;
      tweakableVersionsShown = (await t.win?.getTweakableVersionsShown?.()) ?? false;
      hasShortcuts = ((await t.shortcuts?.get?.())?.shortcuts?.length ?? 0) > 0;
    }
    await loadGeneral();
  }

  function closeModal() {
    open = false;
  }

  async function setTheme(next: string) {
    theme = next;
    await tw()?.theme?.set(next);
  }

  async function setZoomControl(next: boolean) {
    zoomControl = next;
    await tw()?.win?.setZoomControl?.(next);
    // The titlebar (appearancePrefs.svelte.ts) listens for this to show/hide
    // its zoom control live, without a reload.
    window.dispatchEvent(new CustomEvent(ZOOM_CONTROL_EVENT, { detail: next }));
  }

  async function setAppVersionShown(next: boolean) {
    appVersionShown = next;
    await tw()?.win?.setAppVersionShown?.(next);
    // The titlebar (appearancePrefs.svelte.ts) listens for this to show/hide
    // the app's version live.
    window.dispatchEvent(new CustomEvent(APP_VERSION_SHOWN_EVENT, { detail: next }));
  }

  async function setTweakableVersionsShown(next: boolean) {
    tweakableVersionsShown = next;
    await tw()?.win?.setTweakableVersionsShown?.(next);
    // The titlebar (appearancePrefs.svelte.ts) listens for this to show/hide
    // the Tweakable versions live.
    window.dispatchEvent(new CustomEvent(TWEAKABLE_VERSIONS_SHOWN_EVENT, { detail: next }));
  }

  /**
   * --- General > Date and time: the first day of the week (the backend's
   *     /api/settings/week-start). The shared weekStartPref switches every
   *     calendar live; the database keeps it for the next launch.
   */
  async function setWeekStart(next: 0 | 1) {
    weekStartPref.value = next;
    await fetch('/api/settings/week-start', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ weekStart: next }),
    }).catch(() => {
      /*
       * backend unreachable - the DB just keeps its previous value; UI already
       * switched
       */
    });
  }

  async function setLang(next: string) {
    // Persist in the app's own database, then update the shared Context live
    // (no reload).
    context.setLang(next);
    await fetch('/api/settings/lang', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ lang: next }),
    }).catch(() => {
      /*
       * backend unreachable - the DB just keeps its previous value; UI already
       * switched
       */
    });
  }

  /**
   * Settings > Open with: the file types the app declares (its manifest,
   * through the main process) and the OS's own wording for opening any file
   * with it / making it the default (openWith.ts).
   */
  const fileTypes = $derived<string[]>(
    Array.isArray(info?.fileExtensions) ? info.fileExtensions : [],
  );
  const openWithHow = openWithSteps(tw()?.platform);

  /**
   * Pre-fill a request in the Assistant (the user finishes it and presses Send)
   * and get out of its way.
   */
  function askForFileType() {
    closeModal();
    void tw()?.assistant?.summon(
      context.t(
        ASK_FOR_FILE_TYPE.en,
        ASK_FOR_FILE_TYPE.fr,
        ASK_FOR_FILE_TYPE.de,
        ASK_FOR_FILE_TYPE.es,
        ASK_FOR_FILE_TYPE.ja,
      ),
    );
  }

  onMount(() => {
    // The app's own titlebar gear (Titlebar.svelte) asks us to open.
    // The titlebar gear asks us to open; the first-launch start-at-login
    // notice asks for a section (`detail.section`).
    const onOpen = (e: Event) => void openModal((e as CustomEvent).detail?.section);
    window.addEventListener('tweakable:open-settings', onOpen);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && open) closeModal();
    };
    document.addEventListener('keydown', onKey);
    // Track the live window zoom (initial + Ctrl/Cmd+wheel updates) so the Mac
    // close dot stays a constant real size, mirroring Titlebar.svelte.
    const w = tw()?.win;
    if (w) {
      void w.getZoom?.().then((z: any) => (zoom = Number(z) || 1));
      w.onZoom?.((z: any) => (zoom = Number(z) || 1));
    }
    return () => {
      window.removeEventListener('tweakable:open-settings', onOpen);
      document.removeEventListener('keydown', onKey);
    };
  });

  const THEME_OPTIONS = [
    { id: 'system', label: () => context.t('System', 'Système', 'System', 'Sistema', 'システム') },
    { id: 'light', label: () => context.t('Light', 'Clair', 'Hell', 'Claro', 'ライト') },
    { id: 'dark', label: () => context.t('Dark', 'Sombre', 'Dunkel', 'Oscuro', 'ダーク') },
  ];
  const dash = (v: any) => (v == null || v === '' ? '-' : v);

  /**
   * Settings > About links to Tweakable's website. It opens in the user's
   * browser (the main process's shell:open-url), never inside the app window.
   * In a plain browser (vite dev without Electron) it stays a normal link.
   */
  const TWEAKABLE_URL = 'https://tweakable.app';

  function openTweakable(e: MouseEvent) {
    const openUrl = tw()?.openUrl;
    if (!openUrl) return;
    e.preventDefault();
    void openUrl(TWEAKABLE_URL);
  }
</script>

{#if open}
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div class="a-set-scrim" style="--set-zoom: {zoom}" onclick={closeModal}>
    <div
      class="a-settings"
      role="dialog"
      tabindex="-1"
      aria-modal="true"
      aria-label={context.t('Settings', 'Paramètres', 'Einstellungen', 'Ajustes', '設定')}
      onclick={(e) => e.stopPropagation()}
    >
      <header class="a-set-top" class:is-mac={isMac}>
        <h2 class="a-set-title">
          {context.t('Settings', 'Paramètres', 'Einstellungen', 'Ajustes', '設定')}
        </h2>
        <button
          class="a-set-x"
          type="button"
          aria-label={context.t(
            'Close settings',
            'Fermer les paramètres',
            'Einstellungen schließen',
            'Cerrar ajustes',
            '設定を閉じる',
          )}
          onclick={closeModal}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <line x1="6" y1="6" x2="18" y2="18" /><line x1="18" y1="6" x2="6" y2="18" />
          </svg>
        </button>
      </header>

      <div class="a-set-body" bind:this={bodyEl}>
        <nav
          class="a-set-nav"
          style={navW != null ? `flex-basis: ${navW}px` : undefined}
          aria-label={context.t(
            'Settings sections',
            'Sections des paramètres',
            'Einstellungsbereiche',
            'Secciones de los ajustes',
            '設定のセクション',
          )}
        >
          {#each SECTIONS as s (s.id)}
            <button
              class="a-set-nav-item"
              class:active={section === s.id}
              type="button"
              aria-current={section === s.id ? 'true' : undefined}
              onclick={() => (section = s.id)}>{s.label()}</button
            >
          {/each}
        </nav>
        <!-- Drag to resize the section list (double-click resets it; arrow keys
             when focused). The width is remembered in the app's database, with
             the rest of its layout. A focusable separator is an ARIA widget (it
             carries aria-valuenow), which Svelte's a11y check doesn't know. -->
        <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
        <div
          class="a-set-nav-resize"
          role="separator"
          tabindex="0"
          aria-orientation="vertical"
          aria-valuemin={NAV_MIN}
          aria-valuemax={NAV_MAX}
          aria-valuenow={navW ?? NAV_DEFAULT}
          aria-label={context.t(
            'Resize the section list (double-click to reset)',
            'Redimensionner la liste des sections (double-clic pour réinitialiser)',
            'Größe der Bereichsliste ändern (Doppelklick zum Zurücksetzen)',
            'Cambiar el tamaño de la lista de secciones (doble clic para restablecer)',
            'セクション一覧のサイズを変更（ダブルクリックでリセット）',
          )}
          onpointerdown={onResizeNav}
          ondblclick={() => saveNavW(NAV_DEFAULT)}
          onkeydown={onNavKey}
        ></div>

        <div class="a-set-pane">
          <div class="a-set-col">
            <h1 class="a-set-page-title">{SECTIONS.find((s) => s.id === section)?.label()}</h1>
            <p class="a-set-note">
              {context.t(
                "These are this app's own settings - edit them by asking the Assistant. The Assistant has its own settings, separate from these: click the gear in the Assistant's window. That is where a lot of the magic happens - the AI, how changes are applied, the history of every change, and more.",
                "Ce sont les réglages de cette application - modifiez-les en le demandant à l'Assistant. L'Assistant a ses propres réglages, distincts de ceux-ci : cliquez sur l'engrenage de la fenêtre de l'Assistant. C'est là que se passe une bonne partie de la magie : l'IA, la façon dont les changements sont appliqués, l'historique de chaque changement, et plus encore.",
                'Das sind die eigenen Einstellungen dieser App - ändere sie, indem du den Assistenten fragst. Der Assistent hat eigene Einstellungen, getrennt von diesen: Klicke auf das Zahnrad im Fenster des Assistenten. Dort passiert ein Großteil der Magie - die KI, wie Änderungen übernommen werden, der Verlauf jeder Änderung und mehr.',
                'Estos son los ajustes propios de esta app: cámbialos pidiéndoselo al asistente. El asistente tiene sus propios ajustes, separados de estos: haz clic en el engranaje de la ventana del asistente. Ahí ocurre gran parte de la magia: la IA, cómo se aplican los cambios, el historial de cada cambio y más.',
                'これはこのアプリ自体の設定です。アシスタントに頼んで変更してください。アシスタントには、これとは別に独自の設定があります：アシスタントのウィンドウにある歯車をクリックしてください。多くの魔法が起きるのはそこです：AI、変更の適用方法、すべての変更の履歴など。',
              )}
            </p>

            {#if section === 'general'}
              <h2>
                {context.t(
                  'Ringing alarms',
                  'Faire sonner les alarmes',
                  'Damit Wecker klingeln',
                  'Para que suenen las alarmas',
                  'アラームの鳴動',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  'Alarms ring only while the app runs.',
                  "Les alarmes ne sonnent que pendant que l'application tourne.",
                  'Wecker klingeln nur, solange die App läuft.',
                  'Las alarmas solo suenan mientras la app se ejecuta.',
                  'アラームはアプリの実行中にのみ鳴ります。',
                )}
              </p>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Start at login, in the background',
                        "Démarrer à l'ouverture de session, en arrière-plan",
                        'Bei der Anmeldung im Hintergrund starten',
                        'Abrir al iniciar sesión, en segundo plano',
                        'ログイン時にバックグラウンドで起動',
                      )}</span
                    >
                    <span class="a-help"
                      >{context.t(
                        autostartHow.en,
                        autostartHow.fr,
                        autostartHow.de,
                        autostartHow.es,
                        autostartHow.ja,
                      )}</span
                    >
                  </div>
                  <label
                    class="switch"
                    class:is-disabled={!autostart.supported && !autostart.enabled}
                  >
                    <input
                      type="checkbox"
                      checked={autostart.enabled}
                      disabled={!autostart.supported && !autostart.enabled}
                      onchange={(e) => setAutostart(e.currentTarget.checked)}
                    />
                    <span class="switch-track"></span>
                  </label>
                </div>
                {#if autostartTodo.length}
                  <ul class="a-autostart-steps">
                    {#each autostartTodo as step, i (i)}
                      <li>{context.t(step.en, step.fr, step.de, step.es, step.ja)}</li>
                    {/each}
                  </ul>
                {/if}
              </div>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Watchdog',
                        'Surveillance',
                        'Überwachung',
                        'Vigilancia',
                        '監視',
                      )}</span
                    >
                    <span class="a-help"
                      >{watchdog.supported || watchdog.enabled
                        ? context.t(
                            'Every minute, checks from outside the app that it is running and responding - if not, asks whether to relaunch it. Quiet after you exit the app yourself.',
                            "Chaque minute, vérifie depuis l'extérieur de l'application qu'elle tourne et répond - sinon, propose de la relancer. Silencieuse après que vous avez quitté l'application vous-même.",
                            'Prüft jede Minute von außerhalb der App, ob sie läuft und reagiert - wenn nicht, fragt die Überwachung, ob sie neu gestartet werden soll. Bleibt ruhig, nachdem du die App selbst beendet hast.',
                            'Cada minuto comprueba, desde fuera de la app, que se está ejecutando y responde; si no, pregunta si quieres volver a abrirla. No dice nada cuando tú mismo sales de la app.',
                            '1分ごとにアプリの外から、アプリが実行中で応答しているかを確認し、応答がない場合は再起動するかどうかを尋ねます。自分でアプリを終了した後は何もしません。',
                          )
                        : watchdog.reason === 'os'
                          ? context.t(
                              'Not available on this system yet.',
                              'Pas encore disponible sur ce système.',
                              'Auf diesem System noch nicht verfügbar.',
                              'Aún no está disponible en este sistema.',
                              'このシステムではまだ使用できません。',
                            )
                          : context.t(
                              'Available once the app runs from an installed Tweakable.',
                              "Disponible une fois l'application lancée depuis un Tweakable installé.",
                              'Verfügbar, sobald die App aus einem installierten Tweakable läuft.',
                              'Disponible cuando la app se ejecute desde un Tweakable instalado.',
                              'インストールされたTweakableからアプリを実行すると使用できます。',
                            )}</span
                    >
                  </div>
                  <label
                    class="switch"
                    class:is-disabled={!watchdog.supported && !watchdog.enabled}
                  >
                    <input
                      type="checkbox"
                      checked={watchdog.enabled}
                      disabled={!watchdog.supported && !watchdog.enabled}
                      onchange={(e) => setWatchdog(e.currentTarget.checked)}
                    />
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Alarm sound',
                        "Son de l'alarme",
                        'Weckton',
                        'Sonido de la alarma',
                        'アラーム音',
                      )}</span
                    >
                    <span class="a-help"
                      >{context.t(
                        'Check that the sound plays on this computer.',
                        'Vérifiez que le son joue sur cet ordinateur.',
                        'Prüfe, ob der Ton auf diesem Computer abgespielt wird.',
                        'Comprueba que el sonido se reproduce en este equipo.',
                        'このコンピューターで音が鳴ることを確認します。',
                      )}</span
                    >
                  </div>
                  <button class="a-btn a-btn-ghost" type="button" onclick={testSound}>
                    {context.t(
                      'Test sound',
                      'Tester le son',
                      'Ton testen',
                      'Probar sonido',
                      '音をテスト',
                    )}
                  </button>
                </div>
              </div>

              <h2>
                {context.t(
                  'Date and time',
                  'Date et heure',
                  'Datum und Uhrzeit',
                  'Fecha y hora',
                  '日時',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  'Every alarm time is in this time zone. When it changes, a repeating alarm keeps its time of day, and a one-time alarm keeps its exact moment (so it shows at another time).',
                  "Toutes les heures des alarmes sont dans ce fuseau horaire. Quand il change, une alarme répétée garde son heure de la journée, et une alarme unique garde son moment exact (elle s'affiche donc à une autre heure).",
                  'Alle Weckzeiten gelten in dieser Zeitzone. Wenn sie sich ändert, behält ein wiederkehrender Wecker seine Uhrzeit, und ein einmaliger Wecker behält seinen genauen Zeitpunkt (er wird also mit einer anderen Uhrzeit angezeigt).',
                  'Todas las horas de las alarmas están en esta zona horaria. Cuando cambia, una alarma periódica conserva su hora del día, y una alarma única conserva su momento exacto (por eso aparece a otra hora).',
                  'すべてのアラームの時刻はこのタイムゾーンで表されます。タイムゾーンが変わると、繰り返しのアラームは同じ時刻のまま鳴り、1回限りのアラームは同じ時点のまま鳴ります（そのため表示される時刻が変わります）。',
                )}
              </p>
              <div class="a-field">
                <label class="a-label" for="tz-select"
                  >{context.t(
                    'Time zone',
                    'Fuseau horaire',
                    'Zeitzone',
                    'Zona horaria',
                    'タイムゾーン',
                  )}</label
                >
                <select
                  id="tz-select"
                  value={tz.setting}
                  disabled={tzBusy}
                  onchange={(e) => void setTimezone(e.currentTarget.value)}
                >
                  <option value=""
                    >{context.t(
                      `This computer's (${systemTzLabel})`,
                      `Celui de cet ordinateur (${systemTzLabel})`,
                      `Zeitzone dieses Computers (${systemTzLabel})`,
                      `La de este equipo (${systemTzLabel})`,
                      `このコンピューターのタイムゾーン（${systemTzLabel}）`,
                    )}</option
                  >
                  {#each tzZones as zone (zone)}
                    <option value={zone}>{tzLabel(zone)}</option>
                  {/each}
                </select>
                {#if tzError}
                  <p class="a-error" role="alert">{tzError}</p>
                {/if}
              </div>
              <div class="a-field">
                <span class="a-label" id="week-start-label"
                  >{context.t(
                    'First day of the week',
                    'Premier jour de la semaine',
                    'Erster Tag der Woche',
                    'Primer día de la semana',
                    '週の最初の曜日',
                  )}</span
                >
                <div role="radiogroup" aria-labelledby="week-start-label">
                  <label class="a-radio">
                    <input
                      type="radio"
                      name="week-start"
                      checked={weekStartPref.value === 0}
                      onchange={() => setWeekStart(0)}
                    />
                    <span>{context.t('Sunday', 'Dimanche', 'Sonntag', 'Domingo', '日曜日')}</span>
                  </label>
                  <label class="a-radio">
                    <input
                      type="radio"
                      name="week-start"
                      checked={weekStartPref.value === 1}
                      onchange={() => setWeekStart(1)}
                    />
                    <span>{context.t('Monday', 'Lundi', 'Montag', 'Lunes', '月曜日')}</span>
                  </label>
                </div>
                <span class="a-help"
                  >{context.t(
                    'In the calendars and the weekly repeat days.',
                    'Dans les calendriers et les jours de répétition hebdomadaire.',
                    'In den Kalendern und bei den wöchentlichen Wiederholungstagen.',
                    'En los calendarios y en los días de repetición semanal.',
                    'カレンダーと、毎週の繰り返しの曜日に適用されます。',
                  )}</span
                >
              </div>

              <h2>
                {context.t(
                  'Default close behavior',
                  'Comportement à la fermeture',
                  'Verhalten beim Schließen',
                  'Comportamiento al cerrar',
                  '閉じるときの既定の動作',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  "What the window's close button (X) does. To stop the app, use Exit in the tray menu.",
                  "Ce que fait le bouton de fermeture (X) de la fenêtre. Pour arrêter l'application, utilisez Quitter dans le menu de l'icône de notification.",
                  'Was die Schließen-Schaltfläche (X) des Fensters tut. Um die App zu beenden, nutze „Beenden“ im Tray-Menü.',
                  'Lo que hace el botón de cerrar (X) de la ventana. Para detener la app, usa Salir en el menú de la bandeja del sistema.',
                  'ウィンドウの閉じるボタン（X）の動作です。アプリを停止するには、トレイメニューの「終了」を使ってください。',
                )}
              </p>
              <div class="a-field">
                <label class="a-radio">
                  <input
                    type="radio"
                    name="close-behavior"
                    checked={closeBehavior === 'ask'}
                    onchange={() => setCloseBehavior('ask')}
                  />
                  <span>{context.t('Ask', 'Demander', 'Fragen', 'Preguntar', '確認する')}</span>
                </label>
                <label class="a-radio">
                  <input
                    type="radio"
                    name="close-behavior"
                    checked={closeBehavior === 'background'}
                    onchange={() => setCloseBehavior('background')}
                  />
                  <span
                    >{context.t(
                      'Keep running in the background',
                      'Garder active en arrière-plan',
                      'Im Hintergrund weiterlaufen lassen',
                      'Seguir en segundo plano',
                      'バックグラウンドで実行を続ける',
                    )}</span
                  >
                </label>
              </div>
            {:else if section === 'about'}
              <div class="a-field">
                <dl class="a-info">
                  <div>
                    <dt>{context.t('Name', 'Nom', 'Name', 'Nombre', '名前')}</dt>
                    <dd>{dash(info?.name)}</dd>
                  </div>
                  <div>
                    <dt>{context.t('Version', 'Version', 'Version', 'Versión', 'バージョン')}</dt>
                    <dd>{dash(info?.version)}</dd>
                  </div>
                  {#if info?.officialVersion}
                    <div>
                      <dt>
                        {context.t(
                          'Base app',
                          'App de base',
                          'Basis-App',
                          'App base',
                          'ベースアプリ',
                        )}
                      </dt>
                      <dd>
                        {info.officialName
                          ? context.t(
                              `${info.officialName}, version ${info.officialVersion}`,
                              `${info.officialName}, version ${info.officialVersion}`,
                              `${info.officialName}, Version ${info.officialVersion}`,
                              `${info.officialName}, versión ${info.officialVersion}`,
                              `${info.officialName}、バージョン${info.officialVersion}`,
                            )
                          : context.t(
                              `Version ${info.officialVersion}`,
                              `Version ${info.officialVersion}`,
                              `Version ${info.officialVersion}`,
                              `Versión ${info.officialVersion}`,
                              `バージョン${info.officialVersion}`,
                            )}
                      </dd>
                    </div>
                  {/if}
                  <div>
                    <dt>
                      {context.t(
                        'Made with',
                        'Créée avec',
                        'Erstellt mit',
                        'Hecho con',
                        '使用技術',
                      )}
                    </dt>
                    <dd>
                      <a class="a-link" href={TWEAKABLE_URL} onclick={openTweakable}
                        >tweakable.app</a
                      >
                    </dd>
                  </div>
                  <div>
                    <dt>
                      {context.t(
                        'Target kit',
                        'Kit cible',
                        'Ziel-Kit',
                        'Kit de destino',
                        '対象のKit',
                      )}
                    </dt>
                    <dd>{dash(info?.targetKitSlug)}</dd>
                  </div>
                  <div>
                    <dt>
                      {context.t(
                        'Compatible core major',
                        'Version majeure de core compatible',
                        'Kompatible Kern-Hauptversion',
                        'Versión mayor compatible del núcleo',
                        '互換性のあるコアのメジャーバージョン',
                      )}
                    </dt>
                    <dd>{dash(info?.targetKitMajor)}</dd>
                  </div>
                  <div>
                    <dt>
                      {context.t(
                        'Tweakable version',
                        'Version de Tweakable',
                        'Tweakable-Version',
                        'Versión de Tweakable',
                        'Tweakableのバージョン',
                      )}
                    </dt>
                    <dd>{dash(info?.coreVersion)}</dd>
                  </div>
                  <div>
                    <dt>{context.t('Electron', 'Electron', 'Electron', 'Electron', 'Electron')}</dt>
                    <dd>{dash(info?.electron)}</dd>
                  </div>
                  <div>
                    <dt>{context.t('Node', 'Node', 'Node', 'Node', 'Node')}</dt>
                    <dd>{dash(info?.node)}</dd>
                  </div>
                  <div>
                    <dt>
                      {context.t(
                        'App folder',
                        "Dossier de l'application",
                        'App-Ordner',
                        'Carpeta de la app',
                        'アプリフォルダー',
                      )}
                    </dt>
                    <dd class="a-mono">{dash(info?.appDir)}</dd>
                  </div>
                  {#if info?.dataDir && info.dataDir !== info.appDir}
                    <div>
                      <dt>
                        {context.t(
                          'Data folder',
                          'Dossier des données',
                          'Datenordner',
                          'Carpeta de datos',
                          'データフォルダー',
                        )}
                      </dt>
                      <dd class="a-mono">{info.dataDir}</dd>
                    </div>
                  {/if}
                </dl>
              </div>
            {:else if section === 'appearance'}
              <h2>{context.t('Theme', 'Thème', 'Design', 'Tema', 'テーマ')}</h2>
              <p class="a-help">
                {context.t(
                  'Choose how the app looks. System follows your OS setting.',
                  "Choisissez l'apparence de l'application. Système suit le réglage de votre OS.",
                  'Wähle, wie die App aussieht. „System“ folgt der Einstellung deines Betriebssystems.',
                  'Elige el aspecto de la app. “Sistema” sigue el ajuste de tu sistema operativo.',
                  'アプリの外観を選びます。「システム」はOSの設定に従います。',
                )}
              </p>
              <div class="a-field">
                {#each THEME_OPTIONS as opt (opt.id)}
                  <label class="a-radio">
                    <input
                      type="radio"
                      name="theme"
                      checked={theme === opt.id}
                      onchange={() => setTheme(opt.id)}
                    />
                    <span>{opt.label()}</span>
                  </label>
                {/each}
              </div>

              <h2>
                {context.t(
                  'Title bar',
                  'Barre de titre',
                  'Titelleiste',
                  'Barra de título',
                  'タイトルバー',
                )}
              </h2>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Show app version',
                        "Afficher la version de l'application",
                        'App-Version anzeigen',
                        'Mostrar la versión de la app',
                        'アプリのバージョンを表示',
                      )}</span
                    >
                    <span class="a-help"
                      >{context.t(
                        "Show this app's version next to its name in the title bar. It goes up each time you apply changes.",
                        'Afficher la version de cette application à côté de son nom dans la barre de titre. Elle augmente chaque fois que vous appliquez des changements.',
                        'Zeigt die Version dieser App neben ihrem Namen in der Titelleiste. Sie steigt jedes Mal, wenn du Änderungen übernimmst.',
                        'Muestra la versión de esta app junto a su nombre en la barra de título. Sube cada vez que aplicas cambios.',
                        'タイトルバーのアプリ名の横に、このアプリのバージョンを表示します。変更を適用するたびに上がります。',
                      )}</span
                    >
                  </div>
                  <label class="switch">
                    <input
                      type="checkbox"
                      checked={appVersionShown}
                      onchange={(e) => setAppVersionShown(e.currentTarget.checked)}
                    />
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Show Tweakable versions',
                        'Afficher les versions Tweakable',
                        'Tweakable-Versionen anzeigen',
                        'Mostrar las versiones de Tweakable',
                        'Tweakableのバージョンを表示',
                      )}</span
                    >
                    <span class="a-help"
                      >{context.t(
                        'Also show the Tweakable version and the version of the base app this app comes from (its full name is in About).',
                        "Afficher aussi la version de Tweakable et celle de l'app de base dont vient cette application (son nom complet est dans À propos).",
                        'Zeigt auch die Tweakable-Version und die Version der Basis-App, von der diese App stammt (ihr vollständiger Name steht unter „Über“).',
                        'Mostrar también la versión de Tweakable y la versión de la app base de la que viene esta app (su nombre completo está en “Acerca de”).',
                        'Tweakableのバージョンと、このアプリの元になったベースアプリのバージョンも表示します（正式名は「バージョン情報」にあります）。',
                      )}</span
                    >
                  </div>
                  <label class="switch">
                    <input
                      type="checkbox"
                      checked={tweakableVersionsShown}
                      onchange={(e) => setTweakableVersionsShown(e.currentTarget.checked)}
                    />
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>
              <div class="a-field">
                <div class="a-toggle-row">
                  <div class="a-toggle-text">
                    <span class="a-toggle-label"
                      >{context.t(
                        'Show zoom control',
                        'Afficher le contrôle de zoom',
                        'Zoom-Steuerung anzeigen',
                        'Mostrar control de zoom',
                        'ズームコントロールを表示',
                      )}</span
                    >
                    <span class="a-help"
                      >{context.t(
                        'Show the zoom buttons (- / % / +) in the title bar, and in the Options header for the Options section alone. When hidden, you can still zoom with Ctrl/Cmd + mouse wheel (over the Options section: the section alone).',
                        "Afficher les boutons de zoom (- / % / +) dans la barre de titre, et dans l'en-tête Options pour la section Options seule. Une fois masqués, vous pouvez toujours zoomer avec Ctrl/Cmd + molette (sur la section Options : la section seule).",
                        'Zeigt die Zoom-Schaltflächen (- / % / +) in der Titelleiste und, nur für den Abschnitt „Optionen“, in dessen Kopfzeile. Wenn sie ausgeblendet sind, kannst du trotzdem mit Ctrl/Cmd + Mausrad zoomen (über dem Abschnitt „Optionen“: nur diesen Abschnitt).',
                        'Muestra los botones de zoom (- / % / +) en la barra de título, y en la cabecera de Opciones para la sección Opciones sola. Si están ocultos, puedes seguir haciendo zoom con Ctrl/Cmd + rueda del ratón (sobre la sección Opciones: solo esa sección).',
                        'タイトルバーにズームボタン（- / % / +）を表示し、「オプション」のヘッダーには「オプション」セクションだけのズームボタンを表示します。非表示のときも、Ctrl/Cmd+マウスホイールでズームできます（「オプション」セクションの上では、そのセクションだけ）。',
                      )}</span
                    >
                  </div>
                  <label class="switch">
                    <input
                      type="checkbox"
                      checked={zoomControl}
                      onchange={(e) => setZoomControl(e.currentTarget.checked)}
                    />
                    <span class="switch-track"></span>
                  </label>
                </div>
              </div>
            {:else if section === 'language'}
              <h2>
                {context.t(
                  'Interface language',
                  "Langue de l'interface",
                  'Sprache der Oberfläche',
                  'Idioma de la interfaz',
                  '表示言語',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  "This app's language. Separate from the assistant panel's language.",
                  "La langue de cette application. Distincte de la langue du panneau de l'assistant.",
                  'Die Sprache dieser App. Unabhängig von der Sprache des Assistent-Bereichs.',
                  'El idioma de esta app. Independiente del idioma del panel del asistente.',
                  'このアプリの言語です。アシスタントパネルの言語とは別です。',
                )}
              </p>
              <div class="a-field">
                <!-- The app's languages (i18n.ts LANGS), each name in its own
                     language. -->
                {#each LANGS as code (code)}
                  <label class="a-radio" lang={code}>
                    <input
                      type="radio"
                      name="lang"
                      checked={currentLang === code}
                      onchange={() => setLang(code)}
                    />
                    <span>{langName(code)}</span>
                  </label>
                {/each}
              </div>
            {:else if section === 'shortcuts'}
              <h2>
                {context.t(
                  'Global shortcuts',
                  'Raccourcis globaux',
                  'Globale Tastenkürzel',
                  'Atajos globales',
                  'グローバルショートカット',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  'Keys that work from anywhere, even while another app is in front. Click a key to change it, then press the new combination: Escape cancels, Backspace removes it.',
                  'Des touches qui fonctionnent de partout, même quand une autre application est au premier plan. Cliquez sur une touche pour la changer, puis tapez la nouvelle combinaison : Échap annule, Retour arrière la retire.',
                  'Tasten, die überall funktionieren, auch wenn eine andere App im Vordergrund ist. Klicke auf eine Taste, um sie zu ändern, und drücke dann die neue Kombination: Escape bricht ab, Backspace entfernt sie.',
                  'Teclas que funcionan desde cualquier lugar, incluso con otra app en primer plano. Haz clic en una tecla para cambiarla y luego pulsa la nueva combinación: Escape cancela, Backspace la quita.',
                  '別のアプリが前面にあるときでも、どこからでも使えるキーです。キーをクリックして変更し、新しい組み合わせを押してください：Escapeでキャンセル、Backspaceで削除します。',
                )}
              </p>
              <div class="a-field">
                <ShortcutsSettings />
              </div>
            {:else if section === 'open-with'}
              <h2>
                {context.t(
                  'Suggested for these files',
                  'Proposée pour ces fichiers',
                  'Vorgeschlagen für diese Dateien',
                  'Sugerida para estos archivos',
                  'これらのファイルにおすすめ',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  'Your file manager lists this app right in the “Open with” menu of these files.',
                  'Votre gestionnaire de fichiers propose cette application directement dans le menu « Ouvrir avec » de ces fichiers.',
                  'Dein Dateimanager führt diese App direkt im Menü „Öffnen mit“ dieser Dateien auf.',
                  'Tu gestor de archivos muestra esta app directamente en el menú “Abrir con” de estos archivos.',
                  'ファイルマネージャーでは、これらのファイルの「プログラムから開く」メニューにこのアプリが直接表示されます。',
                )}
              </p>
              <div class="a-field">
                {#if fileTypes.length}
                  <ul class="a-chips">
                    {#each fileTypes as ext (ext)}
                      <li class="a-chip">.{ext}</li>
                    {/each}
                  </ul>
                {:else}
                  <p class="a-empty">
                    {context.t(
                      'No file types yet.',
                      'Aucun type de fichier pour l’instant.',
                      'Noch keine Dateitypen.',
                      'Aún no hay tipos de archivo.',
                      'ファイルの種類はまだありません。',
                    )}
                  </p>
                {/if}
                <p class="a-help">
                  {context.t(
                    openWithHow.other.en,
                    openWithHow.other.fr,
                    openWithHow.other.de,
                    openWithHow.other.es,
                    openWithHow.other.ja,
                  )}
                </p>
              </div>
              <div class="a-field">
                <div>
                  <button class="ui-btn assistant" type="button" onclick={askForFileType}>
                    <span class="btn-mark" aria-hidden="true"><AssistantMark /></span>
                    {context.t(
                      'Ask the Assistant for a new file type',
                      'Demander un nouveau type de fichier à l’Assistant',
                      'Den Assistenten um einen neuen Dateityp bitten',
                      'Pedir al asistente un nuevo tipo de archivo',
                      'アシスタントに新しいファイルの種類を依頼',
                    )}
                  </button>
                </div>
                <p class="a-help">
                  {context.t(
                    'A new file type is added once you apply the change.',
                    'Un nouveau type de fichier est ajouté une fois la modification appliquée.',
                    'Ein neuer Dateityp kommt hinzu, sobald du die Änderung übernimmst.',
                    'El nuevo tipo de archivo se añadirá cuando apliques el cambio.',
                    '変更を適用すると、新しいファイルの種類が追加されます。',
                  )}
                </p>
              </div>
              <h2>
                {context.t(
                  'Make it the default',
                  'En faire l’application par défaut',
                  'Als Standard festlegen',
                  'Hacerla predeterminada',
                  '既定のアプリにする',
                )}
              </h2>
              <p class="a-help">
                {context.t(
                  'Only you can do this, in your file manager:',
                  'Vous seul pouvez le faire, dans votre gestionnaire de fichiers :',
                  'Das kannst nur du tun, in deinem Dateimanager:',
                  'Solo tú puedes hacerlo, en tu gestor de archivos:',
                  'この操作は、ご自身でファイルマネージャーから行ってください：',
                )}
              </p>
              <div class="a-field">
                <p class="a-steps">
                  {context.t(
                    openWithHow.makeDefault.en,
                    openWithHow.makeDefault.fr,
                    openWithHow.makeDefault.de,
                    openWithHow.makeDefault.es,
                    openWithHow.makeDefault.ja,
                  )}
                </p>
              </div>
            {/if}
          </div>
        </div>
      </div>
    </div>
  </div>
{/if}

<style>
  /*
   * The dialog chrome (.a-set-scrim, .a-settings, .a-set-top, .a-set-title,
   * .a-set-x) is the shared settings look in ui.css; the rules below are this
   * modal's own layout.
   */
  .a-set-body {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    overflow: hidden;
  }
  .a-set-nav {
    flex: 0 0 180px;
    min-width: 0;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    padding: 8px;
    gap: 2px;
    overflow: auto;
  }
  /*
   * Drag handle between the section list and the content (onResizeNav): a 1px
   * divider with a wider invisible hit strip, accented on hover / drag /
   * keyboard focus.
   */
  .a-set-nav-resize {
    position: relative;
    flex: 0 0 1px;
    z-index: 1;
    background: #d4d4d8;
    cursor: col-resize;
    touch-action: none;
    outline: none;
    transition: box-shadow 0.12s ease;
  }
  .a-set-nav-resize::before {
    content: '';
    position: absolute;
    inset: 0 -4px;
  }
  .a-set-nav-resize:hover,
  .a-set-nav-resize:active,
  .a-set-nav-resize:focus-visible {
    background: #565663;
    box-shadow: 0 0 0 1px #565663;
  }
  .a-set-nav-item {
    overflow-wrap: anywhere;
    width: 100%;
    text-align: left;
    padding: 7px 10px;
    background: transparent;
    color: #6b6b73;
    border: 0;
    border-radius: 6px;
    font: inherit;
    font-size: 13px;
    cursor: pointer;
  }
  .a-set-nav-item:hover {
    background: rgba(0, 0, 0, 0.05);
    color: #1a1a1a;
  }
  .a-set-nav-item.active {
    background: #e8e8ea;
    color: #1a1a1a;
    font-weight: 600;
  }
  /*
   * The sections' layout (mirrors the assistant's Settings): each section is a
   * page - a title (the sidebar label), then groups: an h2 heading, an optional
   * description (.a-help) and the group's settings in ONE card, its fields
   * separated by hairlines. Svelte blocks add no DOM wrappers, so a run of
   * ADJACENT .a-field siblings in the column forms one card; anything between
   * two fields starts a new one. The column is capped and centered so lines
   * stay readable in the full-size modal.
   */
  .a-set-pane {
    flex: 1 1 auto;
    min-width: 0;
    padding: 22px 28px 36px;
    overflow: auto;
    background: #f4f4f5;
  }
  .a-set-page-title {
    margin: 0;
    font-size: 20px;
    font-weight: 650;
    letter-spacing: -0.01em;
    color: #111114;
  }
  .a-set-note {
    margin: 0;
    font-size: 12px;
    color: #6b6b73;
  }
  .a-set-note + h2 {
    margin-top: 10px;
  }

  /* Info list (About). */
  .a-info {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-size: 13px;
  }
  .a-info > div {
    display: flex;
    gap: 10px;
  }
  .a-info dt {
    flex: 0 0 118px;
    color: #6b6b73;
  }
  .a-info dd {
    margin: 0;
    word-break: break-word;
  }
  /* The About page's link to tweakable.app (opened in the user's browser). */
  .a-link {
    color: inherit;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .a-link:hover {
    opacity: 0.75;
  }
  .a-mono {
    font-family: ui-monospace, 'DejaVu Sans Mono', monospace;
    font-size: 12px;
  }

  /*
   * Radios - same shapes as the assistant modal (the column, groups, cards,
   * .a-field, .a-help and .a-label are the shared settings look in ui.css).
   */
  .a-radio {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 13px;
    cursor: pointer;
  }
  .a-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 2px 0;
    list-style: none;
  }
  .a-chip {
    padding: 2px 9px;
    font-size: 12px;
    font-family: ui-monospace, monospace;
    background: var(--hover);
    border: 1px solid var(--border);
    border-radius: 999px;
  }
  .a-steps {
    font-size: 13px;
    line-height: 1.5;
  }
  /*
   * What the user may have to do themselves for start at login (an OS list, an
   * older Tweakable).
   */
  .a-autostart-steps {
    margin: 10px 0 0;
    padding: 8px 10px 8px 26px;
    font-size: 12.5px;
    line-height: 1.5;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .a-autostart-steps li + li {
    margin-top: 4px;
  }
  .btn-mark {
    display: inline-flex;
  }
  .btn-mark :global(svg) {
    width: 15px;
    height: 15px;
  }

  /*
   * Toggle row + switch - same shapes as the assistant's Settings modal, so the
   * two feel like one product.
   */
  .a-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .a-toggle-text {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .a-toggle-label {
    font-size: 13px;
  }
  .switch {
    position: relative;
    display: inline-flex;
    flex: 0 0 auto;
    width: 40px;
    height: 22px;
    cursor: pointer;
  }
  .switch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    cursor: pointer;
  }
  .switch-track {
    flex: 1;
    border-radius: 999px;
    background: #c4c4cc;
    transition: background 0.15s;
  }
  .switch-track::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #fff;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
    transition: transform 0.15s;
  }
  /*
   * On = the app's green (ui.css --ok, lighter in dark mode), so it reads as
   * "on" at a glance.
   */
  .switch input:checked + .switch-track {
    background: var(--ok);
  }
  .switch input:checked + .switch-track::after {
    transform: translateX(18px);
  }
  @media (prefers-reduced-motion: reduce) {
    .switch-track,
    .switch-track::after {
      transition: none;
    }
  }

  /*
   * Buttons: "raised", as in the assistant's Settings modal - a slight
   * top-to-bottom gradient, a top highlight and a small drop shadow. The
   * primary is the brand orange; the ghost is the secondary.
   */
  .a-btn {
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    padding: 7px 12px;
    border: 1px solid #a8481f;
    border-radius: 6px;
    background: linear-gradient(#d0623a, #bb4f28);
    color: #fff;
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.22),
      0 1px 2px rgba(0, 0, 0, 0.22);
    cursor: pointer;
    align-self: flex-start;
  }
  .a-btn:hover:not(:disabled) {
    background: linear-gradient(#c2552e, #ab4521);
  }
  .a-btn:focus-visible {
    outline: 2px solid #c2542c;
    outline-offset: 2px;
  }
  .a-btn:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .a-btn.a-btn-ghost {
    background: linear-gradient(#fff, #f1f1f4);
    color: #1f1f26;
    font-weight: 400;
    border-color: #c6c6ce;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
  }
  .a-btn.a-btn-ghost:hover:not(:disabled) {
    background: linear-gradient(#fafafb, #e8e8ec);
    border-color: #b4b4bd;
  }
  /*
   * The Open with section's button that asks the Assistant: the same raised
   * orange as .a-btn.
   */
  .ui-btn.assistant {
    border-color: #a8481f;
    background: linear-gradient(#d0623a, #bb4f28);
    box-shadow:
      inset 0 1px 0 rgba(255, 255, 255, 0.22),
      0 1px 2px rgba(0, 0, 0, 0.22);
  }
  .ui-btn.assistant:hover:not(:disabled) {
    border-color: #a8481f;
    background: linear-gradient(#c2552e, #ab4521);
  }

  /* General: an error line. */
  .a-error {
    font-size: 12px;
    color: #cf2331;
  }
  .a-toggle-row > .a-btn {
    flex: 0 0 auto;
    align-self: center;
  }
  .switch.is-disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .switch.is-disabled input {
    cursor: not-allowed;
  }

  .a-empty {
    margin: 0;
    padding: 14px;
    border: 1px dashed #d4d4d8;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.5;
    color: #6b6b73;
    text-align: center;
  }

  /*
   * Dark theme - the assistant modal's dark colors, under prefers-color-scheme:
   * the app's own theme setting (nativeTheme in the main process) is what
   * drives it.
   */
  @media (prefers-color-scheme: dark) {
    .a-set-page-title {
      color: #f0f0f2;
    }
    .a-set-nav-resize {
      background: #3a3a40;
    }
    .a-set-nav-resize:hover,
    .a-set-nav-resize:active,
    .a-set-nav-resize:focus-visible {
      background: #a0a0a8;
      box-shadow: 0 0 0 1px #a0a0a8;
    }
    .a-set-nav-item {
      color: #a0a0a8;
    }
    .a-set-nav-item:hover {
      background: rgba(255, 255, 255, 0.08);
      color: #f0f0f2;
    }
    .a-set-nav-item.active {
      background: #33333a;
      color: #f0f0f2;
    }
    .a-set-pane {
      background: #232327;
    }
    .a-set-note,
    .a-info dt {
      color: #a0a0a8;
    }
    .a-error {
      color: #ff6b6b;
    }
    .switch-track {
      background: #45454d;
    }
    .a-btn.a-btn-ghost {
      background: linear-gradient(#46464e, #393940);
      color: #ededf1;
      border-color: #55555e;
      box-shadow:
        inset 0 1px 0 rgba(255, 255, 255, 0.06),
        0 1px 2px rgba(0, 0, 0, 0.45);
    }
    .a-btn.a-btn-ghost:hover:not(:disabled) {
      background: linear-gradient(#4f4f58, #424249);
      border-color: #66666f;
    }
    .a-btn:focus-visible {
      outline-color: #e8794f;
    }
    .a-empty {
      border-color: #3a3a40;
      color: #a0a0a8;
    }
  }
</style>
