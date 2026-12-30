// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// electron/autostart.cjs - START AT LOGIN, in the background (malleable app
// code), used by alarms.cjs.
//
// The app registers its OWN login entry, one per OS, that runs it the way its
// Start-menu launcher does - through the Tweakable core, `<core>
// --app=<appSlug>` - plus `--background`. The core then shows no launch splash
// and starts this app with TWEAKABLE_START_HIDDEN=1 (no window: only the tray
// icon, and alarms still ring).
//
//   - Windows: a value under HKCU\Software\Microsoft\Windows\CurrentVersion\Run
//     (written with reg.exe).
//     The user can switch it off in Task Manager > Startup apps
//     (StartupApproved\Run): reported as `blocked`, so Settings can say where
//     to turn it back on.
//   - macOS: a LaunchAgent in ~/Library/LaunchAgents (RunAtLoad), running the
//     app's own launcher (TWEAKABLE_APP_LAUNCHER) when the core gives one.
//     macOS 13+ lists it in System Settings > General > Login Items, named
//     after that program, where the user can switch it off (not detectable from
//     here).
//   - Linux: an XDG autostart entry built from the app's Start-menu launcher
//     (the one the core wrote).
//
// ON by default: the first launch on a computer turns it on, once
// (prefs.autostartDefaulted); after that it is the user's choice (Settings >
// General). Each launch also keeps an existing entry up to date (a Kit update
// or a moved install changes the core's path).
//==============================================================================

const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const BACKGROUND_FLAG = '--background';
/**
 * Set by the core on a `--background` launch's first app process only (an apply
 * or a crash restart later must show the window as usual).
 */
const CORE_HIDDEN_ENV = 'TWEAKABLE_START_HIDDEN';
/**
 * macOS: the app's own launcher (its app bundle's launch script), set by the
 * core.
 */
const APP_LAUNCHER_ENV = 'TWEAKABLE_APP_LAUNCHER';

/**
 * Decided once, at startup.
 */
const LAUNCHED_HIDDEN = process.env[CORE_HIDDEN_ENV] === '1';
let hiddenPending = LAUNCHED_HIDDEN;

/**
 * True when this launch booted straight into the background (start at login).
 */
function startHidden() {
  return LAUNCHED_HIDDEN;
}

/**
 * Like startHidden, but only once: the FIRST window starts hidden, a re-created
 * one shows.
 */
function takeStartHidden() {
  const hidden = hiddenPending;
  hiddenPending = false;
  return hidden;
}

/**
 * The core this app runs under, as a login entry or the watchdog can run it -
 * null when there is none.
 * Packaged, the core spawns this app on its OWN binary (`<core>
 * --run-app-dist=<dist>`), so process.execPath IS the core - the very exe the
 * app's Start-menu shortcut targets. Null for:
 *   - a development core: it starts its apps the same way, but on a bare
 *     Electron given the core's source folder first (`electron <core>
 *     --run-app-dist=<dist>`), which Electron marks with process.defaultApp.
 *     Such a launch has no Start-menu entry, and registering it would point the
 *     user's REAL app's login entry / watchdog at a dev copy (a throwaway copy
 *     with its own slug).
 *   - the Assistant's throwaway repro copy (`--repro-driver`): a test run of
 *     this app, never the app itself.
 */
function coreExe(proc = process) {
  if (proc.defaultApp) return null;
  const argv = proc.argv || [];
  if (!argv.some((a) => a.startsWith('--run-app-dist='))) return null;
  if (argv.includes('--repro-driver')) return null;
  return proc.execPath;
}

// --- Windows: the registry's Run key -----------------------------------------

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';

function regExe() {
  const root = process.env.SystemRoot || process.env.windir;
  return root ? path.join(root, 'System32', 'reg.exe') : 'reg.exe';
}

/**
 * Run reg.exe (no console window); resolves to its stdout, or null when it
 * failed (e.g. no such value).
 */
function reg(args) {
  return new Promise((resolve) => {
    execFile(regExe(), args, { windowsHide: true, timeout: 15000 }, (err, stdout) =>
      resolve(err ? null : String(stdout || '')),
    );
  });
}

/**
 * The data of value `name` in a `reg query <key> /v <name>` output, or null.
 */
function regValue(out, name) {
  if (out == null) return null;
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s+(.+?)\s{4}(REG_\w+)\s{4}(.*)$/.exec(line);
    if (m && m[1].toLowerCase() === name.toLowerCase()) return m[3].trim();
  }
  return null;
}

function windowsBackend(id) {
  const name = `tweakable-app-${id}`;
  return {
    desired() {
      const exe = coreExe();
      return exe ? `"${exe}" --app=${id} ${BACKGROUND_FLAG}` : null;
    },
    async read() {
      const current = regValue(await reg(['query', RUN_KEY, '/v', name]), name);
      // Task Manager > Startup apps writes a 12-byte flag: an odd first byte
      // (03, 07) = disabled.
      const approved = regValue(await reg(['query', APPROVED_KEY, '/v', name]), name);
      const blocked = !!approved && (parseInt(approved.slice(0, 2), 16) & 1) === 1;
      return { current, blocked };
    },
    async write(content, unblock) {
      const ok = await reg(['add', RUN_KEY, '/v', name, '/t', 'REG_SZ', '/d', content, '/f']);
      if (ok == null) throw new Error('reg add failed');
      // The user turned it on HERE: lift a Task Manager "disabled" too (absent
      // = enabled).
      if (unblock) await reg(['delete', APPROVED_KEY, '/v', name, '/f']);
    },
    async remove() {
      await reg(['delete', RUN_KEY, '/v', name, '/f']);
      await reg(['delete', APPROVED_KEY, '/v', name, '/f']);
    },
    where: `${RUN_KEY}\\${name}`,
  };
}

// --- macOS: a LaunchAgent ----------------------------------------------------

function xml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * The core bundle's identifier (Contents/Info.plist), so macOS's Login Items
 * list shows it under the Tweakable app rather than as an unknown item. Null if
 * unreadable.
 */
function coreBundleId(exe) {
  try {
    const text = fs.readFileSync(path.join(path.dirname(exe), '..', 'Info.plist'), 'utf8');
    const m = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

function macBackend(id) {
  const label = `com.tweakable.app.${id}`;
  const file = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  return {
    desired() {
      const exe = coreExe();
      // A core run from a quarantined download sits at a random, temporary path
      // (App Translocation): an entry there would break at the next login.
      if (!exe || exe.includes('/AppTranslocation/')) return null;
      const bundleId = coreBundleId(exe);
      // The app's own launcher when the core gives one: macOS names a login
      // item after its program, so it then shows the app's name, not the Kit's.
      const launcher = process.env[APP_LAUNCHER_ENV];
      const program = launcher && fs.existsSync(launcher) ? [launcher] : [exe, `--app=${id}`];
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        '<dict>',
        `  <key>Label</key><string>${xml(label)}</string>`,
        '  <key>ProgramArguments</key>',
        '  <array>',
        ...program.map((a) => `    <string>${xml(a)}</string>`),
        `    <string>${BACKGROUND_FLAG}</string>`,
        '  </array>',
        ...(bundleId
          ? [
              '  <key>AssociatedBundleIdentifiers</key>',
              `  <array><string>${xml(bundleId)}</string></array>`,
            ]
          : []),
        '  <key>RunAtLoad</key><true/>',
        '  <key>LimitLoadToSessionType</key><string>Aqua</string>',
        // Never throttled like a background daemon: it rings alarms.
        '  <key>ProcessType</key><string>Interactive</string>',
        '</dict>',
        '</plist>',
        '',
      ].join('\n');
    },
    async read() {
      try {
        return { current: fs.readFileSync(file, 'utf8'), blocked: false };
      } catch {
        return { current: null, blocked: false };
      }
    },
    async write(content) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    },
    async remove() {
      fs.rmSync(file, { force: true });
    },
    where: file,
  };
}

// --- Linux: an XDG autostart entry -------------------------------------------

function xdgDir(envVar, fallback) {
  return process.env[envVar] || path.join(os.homedir(), ...fallback);
}

/**
 * The Start-menu launcher the Tweakable core wrote for this app when it was
 * installed: ~/.local/share/applications/tweakable-app-<id>-<major>.desktop,
 * Exec="<core>" --app=<id> %U.
 */
function findLauncherEntry(id) {
  const dir = path.join(xdgDir('XDG_DATA_HOME', ['.local', 'share']), 'applications');
  let names;
  try {
    names = fs
      .readdirSync(dir)
      .filter((n) => n.startsWith('tweakable-app-') && n.endsWith('.desktop'))
      .sort()
      .reverse(); // the highest Kit major first
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      const exec = /^Exec=(.*)$/m.exec(text);
      if (exec && new RegExp(`--app=${id}(\\s|$)`).test(exec[1])) {
        const icon = /^Icon=(.*)$/m.exec(text);
        return { name, exec: exec[1], icon: icon ? icon[1] : '' };
      }
    } catch {
      /* unreadable entry - try the next one */
    }
  }
  return null;
}

/**
 * The app's languages (src/lib/common/i18n.ts LANGS), for the texts written in
 * every language at once.
 */
const LANGS = ['en', 'fr', 'de', 'es', 'ja'];

/**
 * The text of `lang` among the app's languages (English for any other), as
 * src/lib/common/i18n.ts translate().
 */
function translate(lang, en, fr, de, es, ja) {
  return { en, fr, de, es, ja }[lang] ?? en;
}

/**
 * The Linux autostart entry's Comment lines, in every language at once
 * (Comment[de]=...): the desktop shows the one of its own locale, so the entry
 * needs no rewrite when a language changes. `name` is already on one line.
 */
function autostartComments(name) {
  return LANGS.map((lang) => {
    const text = translate(
      lang,
      `Start ${name} in the background at login`,
      `Démarre ${name} en arrière-plan à l'ouverture de session`,
      `Startet ${name} bei der Anmeldung im Hintergrund`,
      `Ejecuta ${name} en segundo plano al iniciar sesión`,
      `ログイン時に${name}をバックグラウンドで起動します`,
    );
    return lang === 'en' ? `Comment=${text}` : `Comment[${lang}]=${text}`;
  });
}

function linuxBackend(id, appName) {
  const file = path.join(
    xdgDir('XDG_CONFIG_HOME', ['.config']),
    'autostart',
    `tweakable-app-${id}-autostart.desktop`,
  );
  return {
    desired() {
      const launcher = findLauncherEntry(id);
      if (!launcher) return null;
      // Drop the desktop field codes (%U, %F, ...): there are no files to open
      // at login.
      const exec = launcher.exec.replace(/\s+%[a-zA-Z]/g, '').trim();
      const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ');
      return [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${oneLine(appName)}`,
        ...autostartComments(oneLine(appName)),
        `Exec=${exec} ${BACKGROUND_FLAG}`,
        ...(launcher.icon ? [`Icon=${launcher.icon}`] : []),
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        // KDE: start after the panel, so the tray icon has somewhere to
        // register.
        'X-KDE-autostart-after=panel',
        '',
      ].join('\n');
    },
    async read() {
      try {
        return { current: fs.readFileSync(file, 'utf8'), blocked: false };
      } catch {
        return { current: null, blocked: false };
      }
    },
    async write(content) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    },
    async remove() {
      fs.rmSync(file, { force: true });
    },
    where: file,
  };
}

// --- the setting -------------------------------------------------------------

/**
 * @param {object} d - appName: string, appIdentity(): string (the app's slug in
 *   the core), prefs, savePrefs() (main.cjs's app-prefs.json)
 */
function createAutostart(d) {
  let backend = null;

  function getBackend() {
    if (backend) return backend;
    const id = d.appIdentity();
    if (!id) return null;
    if (process.platform === 'win32') backend = windowsBackend(id);
    else if (process.platform === 'darwin') backend = macBackend(id);
    else if (process.platform === 'linux') backend = linuxBackend(id, d.appName);
    return backend;
  }

  // One registry / file operation at a time (Settings can toggle while init()
  // still runs).
  let queue = Promise.resolve();

  function serial(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  }

  /**
   * What Settings shows. `reason` when unsupported: 'os' (no login entries on
   * this system), 'not-installed' (not run from an installed Tweakable app).
   * `blocked` = registered but switched off in the OS's own list (Windows Task
   * Manager).
   */
  async function readState() {
    const base = { platform: process.platform, blocked: false };
    const b = getBackend();
    if (!b) return { ...base, supported: false, enabled: false, reason: 'os' };
    const { current, blocked } = await b.read();
    const desired = b.desired();
    return {
      ...base,
      supported: !!desired,
      enabled: current != null,
      blocked: current != null && blocked,
      reason: desired ? '' : 'not-installed',
      stale: current != null && !!desired && current !== desired,
    };
  }

  async function writeEntry(on, explicit) {
    const b = getBackend();
    if (!b) return;
    if (!on) {
      await b.remove();
      console.log('[alarms] start at login disabled');
      return;
    }
    const desired = b.desired();
    if (!desired) return;
    await b.write(desired, explicit);
    console.log(`[alarms] start at login enabled (${b.where})`);
  }

  function publicState(s) {
    const out = { ...s };
    delete out.stale;
    return out;
  }

  return {
    /**
     * Settings > General: the current state.
     */
    get: () => serial(async () => publicState(await readState())),
    /**
     * Settings > General: the user turned it on / off.
     */
    set: (on) =>
      serial(async () => {
        try {
          await writeEntry(!!on, true);
        } catch (err) {
          console.error('[alarms] could not change start at login:', err && err.message);
        }
        return publicState(await readState());
      }),
    /**
     * At startup: on by default (once per computer), and keep an existing entry
     * up to date.
     */
    init: () =>
      serial(async () => {
        try {
          const s = await readState();
          if (!s.supported) return;
          const key = `${process.platform}:${os.hostname()}`;
          const done = Array.isArray(d.prefs.autostartDefaulted) ? d.prefs.autostartDefaulted : [];
          if (!done.includes(key)) {
            d.prefs.autostartDefaulted = [...done, key];
            d.savePrefs();
            if (!s.enabled) {
              console.log('[alarms] start at login: on by default (first launch on this computer)');
              await writeEntry(true, false);
              return;
            }
          }
          // Re-point it at the current core, keeping a Task Manager "disabled"
          // as the user left it.
          if (s.stale) await writeEntry(true, false);
        } catch (err) {
          console.error('[alarms] start at login check failed:', err && err.message);
        }
      }),
  };
}

module.exports = {
  createAutostart,
  startHidden,
  takeStartHidden,
  coreExe,
  coreBundleId,
  autostartComments,
};
