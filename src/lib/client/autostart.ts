// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// autostart.ts - the words of "Start at login, in the background" (Settings >
// General and the first-launch notice): what the setting does on this OS, and
// the steps only the USER can take (an OS list where they can switch it off, a
// macOS permission). The state comes from the main process
// (electron/autostart.cjs, through window.tweakable.autostart.get / set).
//==============================================================================

import type { Label as Text } from '$lib/common/i18n';

export interface AutostartState {
  supported: boolean;
  enabled: boolean;
  /**
   * Why it is unavailable: 'os' (no login entries on this system),
   * 'not-installed' (not run from an installed Tweakable app).
   */
  reason: '' | 'os' | 'not-installed';
  /**
   * Registered, but switched off in the OS's own list (Windows Task Manager >
   * Startup apps).
   */
  blocked: boolean;
  /**
   * process.platform of the main process.
   */
  platform: string;
}

export const AUTOSTART_UNKNOWN: AutostartState = {
  supported: false,
  enabled: false,
  reason: '',
  blocked: false,
  platform: '',
};

/**
 * The setting's one-line description.
 */
export function autostartHelp(s: AutostartState): Text {
  if (s.supported || s.enabled) {
    return {
      en: 'The app starts hidden when you log in (only its tray icon shows), so alarms ring without opening anything.',
      fr: "L'application démarre masquée à l'ouverture de session (seule son icône de notification apparaît) : les alarmes sonnent sans rien ouvrir.",
      de: 'Die App startet bei der Anmeldung ausgeblendet (nur ihr Tray-Symbol ist zu sehen), damit Wecker klingeln, ohne dass du etwas öffnen musst.',
      es: 'La app se inicia oculta al iniciar sesión (solo se ve su icono en la bandeja del sistema), para que las alarmas suenen sin abrir nada.',
      ja: 'ログイン時にアプリが非表示で起動するため（トレイアイコンのみ表示）、何も開かなくてもアラームが鳴ります。',
    };
  }
  if (s.reason === 'os') {
    return {
      en: 'Not available on this system.',
      fr: 'Pas disponible sur ce système.',
      de: 'Auf diesem System nicht verfügbar.',
      es: 'No está disponible en este sistema.',
      ja: 'このシステムでは使用できません。',
    };
  }
  return {
    en: 'Available once the app runs from an installed Tweakable (it starts the app through Tweakable).',
    fr: "Disponible une fois l'application lancée depuis un Tweakable installé (elle démarre l'application par Tweakable).",
    de: 'Verfügbar, sobald die App aus einem installierten Tweakable läuft (die Einstellung startet die App über Tweakable).',
    es: 'Disponible cuando la app se ejecute desde un Tweakable instalado (inicia la app a través de Tweakable).',
    ja: 'インストールされたTweakableからアプリを実行すると使用できます（Tweakableを通じてアプリを起動します）。',
  };
}

/**
 * The steps the user may have to take themselves, given the current state
 * (often none).
 */
export function autostartSteps(s: AutostartState): Text[] {
  const steps: Text[] = [];
  if (!s.enabled) return steps;
  if (s.blocked && s.platform === 'win32') {
    steps.push({
      en: 'Windows has it switched off: open Task Manager (Ctrl+Shift+Esc) > Startup apps, and enable the Tweakable entry - or turn this setting off and on again.',
      fr: "Windows l'a désactivé : ouvrez le Gestionnaire des tâches (Ctrl+Maj+Échap) > Applications de démarrage, et activez l'entrée Tweakable - ou désactivez puis réactivez ce réglage.",
      de: 'Windows hat es deaktiviert: Öffne den Task-Manager (Ctrl+Shift+Esc) > Autostart-Apps und aktiviere den Eintrag „Tweakable“ - oder schalte diese Einstellung aus und wieder ein.',
      es: 'Windows lo tiene desactivado: abre el Administrador de tareas (Ctrl+Shift+Esc) > Aplicaciones de arranque y habilita la entrada de Tweakable (o desactiva este ajuste y vuelve a activarlo).',
      ja: 'Windowsでオフになっています：タスクマネージャー（Ctrl+Shift+Esc）の「スタートアップアプリ」を開いてTweakableの項目を有効にするか、この設定をいったんオフにしてからもう一度オンにしてください。',
    });
  }
  if (s.platform === 'darwin') {
    steps.push({
      en: 'macOS may show a “Background Items Added” notice: that is this setting. If it does not start at login, check System Settings > General > Login Items, and allow Tweakable under “Allow in the Background”.',
      fr: "macOS peut afficher une notification « Éléments d'arrière-plan ajoutés » : c'est ce réglage. S'il ne démarre pas à l'ouverture de session, vérifiez Réglages Système > Général > Ouverture (ou Éléments de connexion), et autorisez Tweakable sous « Autoriser en arrière-plan ».",
      de: 'macOS zeigt eventuell den Hinweis „Hintergrundobjekte hinzugefügt“: Das ist diese Einstellung. Wenn die App nicht bei der Anmeldung startet, prüfe Systemeinstellungen > Allgemein > Anmeldeobjekte und erlaube Tweakable unter „Im Hintergrund erlauben“.',
      es: 'macOS puede mostrar el aviso “Ítems en segundo plano añadidos”: es este ajuste. Si no se abre al iniciar sesión, revisa Ajustes del Sistema > General > Ítems de inicio y permite Tweakable en “Permitir en segundo plano”.',
      ja: 'macOSに「バックグラウンド項目が追加されました」という通知が表示されることがありますが、これはこの設定によるものです。ログイン時に起動しない場合は、システム設定 > 一般 > ログイン項目を確認し、「バックグラウンドでの実行を許可」でTweakableを許可してください。',
    });
  }
  return steps;
}
