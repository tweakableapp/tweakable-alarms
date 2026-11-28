// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// autostart.ts - the words of "Start at login, in the background" (Settings >
// General and the first-launch notice): what the setting does on this OS, and
// the steps only the USER can take (an OS list where they can switch it off, a
// macOS permission). The state comes from the main process
// (electron/autostart.cjs, through window.tweakable.autostart.get / set).
//==============================================================================

type Text = { en: string; fr: string };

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
    };
  }
  if (s.reason === 'os') {
    return {
      en: 'Not available on this system.',
      fr: 'Pas disponible sur ce système.',
    };
  }
  return {
    en: 'Available once the app runs from an installed Tweakable (it starts the app through Tweakable).',
    fr: "Disponible une fois l'application lancée depuis un Tweakable installé (elle démarre l'application par Tweakable).",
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
    });
  }
  if (s.platform === 'darwin') {
    steps.push({
      en: 'macOS may show a “Background Items Added” notice: that is this setting. If it does not start at login, check System Settings > General > Login Items, and allow Tweakable under “Allow in the Background”.',
      fr: "macOS peut afficher une notification « Éléments d'arrière-plan ajoutés » : c'est ce réglage. S'il ne démarre pas à l'ouverture de session, vérifiez Réglages Système > Général > Ouverture (ou Éléments de connexion), et autorisez Tweakable sous « Autoriser en arrière-plan ».",
    });
  }
  return steps;
}
