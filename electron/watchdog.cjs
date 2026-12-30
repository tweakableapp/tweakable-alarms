// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// electron/watchdog.cjs - THE WATCHDOG, installed by the app itself (malleable
// app code), used by alarms.cjs.
//
// A small safety net OUTSIDE the app that checks every minute that it is
// running AND working (the heartbeat files alarms.cjs writes) and asks whether
// to (re)launch it when it is not (the design: docs/watchdog.md). The checking
// scripts live in scripts/watchdog/ (shipped with the app's code); this module
// copies the one for this OS to a stable per-user place and schedules it, so
// the user has nothing to install:
//
//   - Windows: tweakable-alarms-watchdog.ps1 in
//     %LOCALAPPDATA%\tweakable-alarms-watchdog\, run every minute by a per-user
//     Scheduled Task (schtasks.exe, no admin), hidden (conhost --headless).
//   - Linux: tweakable-alarms-watchdog.sh in ~/.local/bin/, run every minute by
//     a systemd user timer.
//   - macOS: tweakable-alarms-watchdog-macos.sh in ~/Library/Application
//     Support/ tweakable-alarms-watchdog/, run every minute by a per-user
//     LaunchAgent (launchctl, no admin).
//
// ON by default: the first launch on a computer installs it, once
// (prefs.watchdogDefaulted); after that it is the user's choice (Settings >
// General). Each launch also refreshes an installed watchdog that is out of
// date (a newer script from an app update, another app identity). Only for an
// app run from an installed Tweakable (autostart.cjs coreExe): a development
// launch or the Assistant's repro copy has no Start-menu entry to relaunch, and
// installing for it would re-target the real app's watchdog.
//
// The names the OS shows (the macOS login item, the Windows task's
// description) are in the app's language, written at install: a language
// change rewrites them (init() again, from main.cjs's setLang).
//==============================================================================

const { execFile } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { coreExe, coreBundleId } = require('./autostart.cjs');

/**
 * The shipped scripts: <app>/scripts/watchdog/ (this file is
 * <app>/electron/watchdog.cjs).
 */
const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts', 'watchdog');
const NAME = 'tweakable-alarms-watchdog';

/**
 * Run a program (no console window); resolves to { ok, stdout }.
 */
function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 30000 }, (err, stdout) =>
      resolve({ ok: !err, stdout: String(stdout || '') }),
    );
  });
}

/**
 * The watchdog's name as the OS shows it ("<App name> watchdog"), in the app's
 * language: `t` is main.cjs's t(en, fr, de, es, ja). Only a display name -
 * never an identifier the code looks up again.
 */
function watchdogName(t, appName) {
  return t(
    `${appName} watchdog`,
    `Surveillance de ${appName}`,
    `Überwachung von ${appName}`,
    `Vigilancia de ${appName}`,
    `${appName}の監視`,
  );
}

/**
 * The Windows Scheduled Task's description (Task Scheduler's Description
 * column), in the app's language.
 */
function taskDescription(t, appName) {
  const name = watchdogName(t, appName);
  return t(
    `${name}: checks every minute that the app is running and responding, and asks to relaunch it when not. Installed by the app (Settings > General > Watchdog).`,
    `${name} : vérifie toutes les minutes que l'application tourne et répond et, sinon, propose de la relancer. Installée par l'application (Paramètres > Général > Surveillance).`,
    `${name}: prüft jede Minute, ob die App läuft und reagiert, und fragt sonst, ob sie neu gestartet werden soll. Von der App installiert (Einstellungen > Allgemein > Überwachung).`,
    `${name}: comprueba cada minuto que la app se está ejecutando y responde; si no, pregunta si quieres volver a abrirla. Instalada por la app (Ajustes > General > Vigilancia).`,
    `${name}：アプリが実行中で応答しているかを1分ごとに確認し、応答がない場合は再起動するかどうかを尋ねます。アプリによってインストールされました（設定 > 一般 > 監視）。`,
  );
}

function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// --- Windows: a Scheduled Task -----------------------------------------------

function xml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Local time as the Task Scheduler writes it (no zone): YYYY-MM-DDTHH:MM:00.
 */
function localIso(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00`;
}

function windowsBackend(id, hbDir, appName, t) {
  const sys32 = path.join(
    process.env.SystemRoot || process.env.windir || 'C:\\Windows',
    'System32',
  );
  const schtasks = path.join(sys32, 'schtasks.exe');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dir = path.join(local, NAME);
  const script = path.join(dir, `${NAME}.ps1`);
  // What the installed task was made from: a change (another identity, a moved
  // %TEMP%, its description in another language) re-creates it.
  const stampFile = path.join(dir, 'task.json');
  const task = `tweakable-app-${id}-watchdog`;
  const args = [
    '--headless',
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy Bypass',
    '-WindowStyle Hidden',
    `-File "${script}"`,
    `-AppId "${id}"`,
    `-HeartbeatDir "${hbDir}"`,
  ].join(' ');
  // Read when used: the app's language can change while it runs.
  const stamp = () => JSON.stringify({ task, args, description: taskDescription(t, appName) });
  const user = process.env.USERDOMAIN
    ? `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
    : process.env.USERNAME;

  // Every minute from now on, while the user is logged on (InteractiveToken: it
  // runs in their desktop session, so its dialog shows). No repetition Duration
  // = forever. IgnoreNew: never two at once (a dialog waiting for an answer
  // keeps the next ticks out).
  function taskXml() {
    return [
      '<?xml version="1.0" encoding="UTF-16"?>',
      '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
      '  <RegistrationInfo>',
      `    <Description>${xml(taskDescription(t, appName))}</Description>`,
      `    <URI>\\${xml(task)}</URI>`,
      '  </RegistrationInfo>',
      '  <Triggers>',
      '    <TimeTrigger>',
      '      <Repetition>',
      '        <Interval>PT1M</Interval>',
      '        <StopAtDurationEnd>false</StopAtDurationEnd>',
      '      </Repetition>',
      `      <StartBoundary>${localIso(new Date(Date.now() + 60000))}</StartBoundary>`,
      '      <Enabled>true</Enabled>',
      '    </TimeTrigger>',
      '  </Triggers>',
      '  <Principals>',
      '    <Principal id="Author">',
      ...(user ? [`      <UserId>${xml(user)}</UserId>`] : []),
      '      <LogonType>InteractiveToken</LogonType>',
      '      <RunLevel>LeastPrivilege</RunLevel>',
      '    </Principal>',
      '  </Principals>',
      '  <Settings>',
      '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
      '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
      '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
      '    <AllowHardTerminate>true</AllowHardTerminate>',
      '    <StartWhenAvailable>false</StartWhenAvailable>',
      '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
      '    <IdleSettings>',
      '      <StopOnIdleEnd>false</StopOnIdleEnd>',
      '      <RestartOnIdle>false</RestartOnIdle>',
      '    </IdleSettings>',
      '    <AllowStartOnDemand>true</AllowStartOnDemand>',
      '    <Enabled>true</Enabled>',
      '    <Hidden>false</Hidden>',
      '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
      '    <WakeToRun>false</WakeToRun>',
      '    <ExecutionTimeLimit>PT10M</ExecutionTimeLimit>',
      '    <Priority>7</Priority>',
      '  </Settings>',
      '  <Actions Context="Author">',
      '    <Exec>',
      `      <Command>${xml(path.join(sys32, 'conhost.exe'))}</Command>`,
      `      <Arguments>${xml(args)}</Arguments>`,
      '    </Exec>',
      '  </Actions>',
      '</Task>',
      '',
    ].join('\n');
  }

  return {
    async read() {
      const exists = (await run(schtasks, ['/Query', '/TN', task])).ok;
      const shipped = readOrNull(path.join(SCRIPTS_DIR, `${NAME}.ps1`));
      const stale = exists && (readOrNull(script) !== shipped || readOrNull(stampFile) !== stamp());
      return { supported: shipped != null, enabled: exists, stale };
    },
    async write() {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(SCRIPTS_DIR, `${NAME}.ps1`), script);
      // schtasks /XML wants the file in UTF-16 (with its BOM), like the Task
      // Scheduler exports it.
      const xmlFile = path.join(dir, 'task.xml');
      fs.writeFileSync(xmlFile, `\ufeff${taskXml()}`, 'utf16le');
      const res = await run(schtasks, ['/Create', '/TN', task, '/XML', xmlFile, '/F']);
      fs.rmSync(xmlFile, { force: true });
      if (!res.ok) throw new Error('schtasks /Create failed');
      fs.writeFileSync(stampFile, stamp());
    },
    async remove() {
      await run(schtasks, ['/Delete', '/TN', task, '/F']);
      fs.rmSync(dir, { recursive: true, force: true });
    },
    where: `Task Scheduler > ${task}`,
  };
}

// --- Linux: a systemd user timer ---------------------------------------------

function linuxBackend(id) {
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const unitDir = path.join(config, 'systemd', 'user');
  const timer = `${NAME}.timer`;

  // The installed files and their wanted contents (the service gets the app's
  // identity in the core).
  function files() {
    const service = readOrNull(path.join(SCRIPTS_DIR, `${NAME}.service`));
    return [
      {
        to: path.join(os.homedir(), '.local', 'bin', `${NAME}.sh`),
        body: readOrNull(path.join(SCRIPTS_DIR, `${NAME}.sh`)),
        mode: 0o755,
      },
      {
        to: path.join(unitDir, `${NAME}.service`),
        body:
          service &&
          service.replace(/^\[Service\]$/m, `[Service]\nEnvironment=ALARMS_APP_ID=${id}`),
        mode: 0o644,
      },
      {
        to: path.join(unitDir, timer),
        body: readOrNull(path.join(SCRIPTS_DIR, timer)),
        mode: 0o644,
      },
    ];
  }
  const systemctl = (...args) => run('systemctl', ['--user', ...args]);

  return {
    async read() {
      const want = files();
      const enabled = fs.existsSync(path.join(unitDir, timer));
      const stale = enabled && want.some((f) => readOrNull(f.to) !== f.body);
      return { supported: want.every((f) => f.body != null), enabled, stale };
    },
    async write() {
      for (const f of files()) {
        fs.mkdirSync(path.dirname(f.to), { recursive: true });
        fs.writeFileSync(f.to, f.body);
        fs.chmodSync(f.to, f.mode);
      }
      await systemctl('daemon-reload');
      const res = await systemctl('enable', '--now', timer);
      if (!res.ok) throw new Error('systemctl --user enable failed');
    },
    async remove() {
      await systemctl('disable', '--now', timer);
      for (const f of files()) fs.rmSync(f.to, { force: true });
      await systemctl('daemon-reload');
    },
    where: path.join(unitDir, timer),
  };
}

// --- macOS: a LaunchAgent ----------------------------------------------------

function macosBackend(id, hbDir, appName, t) {
  const label = `com.tweakable.app.${id}.watchdog`;
  const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', `${label}.plist`);
  const dir = path.join(os.homedir(), 'Library', 'Application Support', NAME);
  // The agent's program is the script itself (its #!/bin/bash line), named
  // after the app: macOS names a login item after its executable - "bash"
  // otherwise - in its "can run in the background" notice and in System
  // Settings > Login Items, where a user would switch off an item they cannot
  // place. In the app's language, read when used: a language change rewrites
  // the install under the new name at once (main.cjs setLang -> the alarm
  // engine's langChanged() -> init()). Only the file's name: the LaunchAgent's
  // label and the folder are the identifiers.
  const script = () => path.join(dir, watchdogName(t, appName).replace(/[/:]/g, '-'));
  const shipped = path.join(SCRIPTS_DIR, `${NAME}-macos.sh`);
  const domain = `gui/${process.getuid()}`;

  // Every 60s while the user is logged in to the desktop (Aqua); launchd never
  // starts a second run while one waits on its dialog. The login grace is the
  // script's (launchd has no "N minutes after login").
  // AssociatedBundleIdentifiers: the Tweakable core it belongs to (macOS heeds
  // it for a signed core).
  function plistXml() {
    const exe = coreExe();
    const bundleId = exe && coreBundleId(exe);
    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      `  <key>Label</key><string>${xml(label)}</string>`,
      `  <!-- ${appName.replace(/-/g, ' ')} watchdog: checks every minute that the app is running and responding, and asks to relaunch it when not. Installed by the app (Settings > General > Watchdog). -->`,
      '  <key>ProgramArguments</key>',
      `  <array><string>${xml(script())}</string></array>`,
      '  <key>EnvironmentVariables</key>',
      '  <dict>',
      `    <key>ALARMS_APP_ID</key><string>${xml(id)}</string>`,
      `    <key>ALARMS_HEARTBEAT_DIR</key><string>${xml(hbDir)}</string>`,
      '  </dict>',
      ...(bundleId
        ? [
            '  <key>AssociatedBundleIdentifiers</key>',
            `  <array><string>${xml(bundleId)}</string></array>`,
          ]
        : []),
      '  <key>StartInterval</key><integer>60</integer>',
      '  <key>LimitLoadToSessionType</key><string>Aqua</string>',
      `  <key>StandardErrorPath</key><string>${xml(path.join(dir, 'watchdog.log'))}</string>`,
      '</dict>',
      '</plist>',
      '',
    ].join('\n');
  }

  const launchctl = (...args) => run('/bin/launchctl', args);

  // (Re)load the agent now, not at the next login. A just-unloaded label can
  // refuse a bootstrap for a moment ("Input/output error"): retry briefly.
  async function load() {
    await launchctl('bootout', `${domain}/${label}`);
    for (let i = 0; i < 5; i++) {
      if ((await launchctl('bootstrap', domain, plist)).ok) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error('launchctl bootstrap failed');
  }

  return {
    async read() {
      const body = readOrNull(shipped);
      const enabled = fs.existsSync(plist);
      const stale = enabled && (readOrNull(script()) !== body || readOrNull(plist) !== plistXml());
      return { supported: body != null, enabled, stale };
    },
    async write() {
      fs.mkdirSync(dir, { recursive: true });
      // Clear the folder but the log: a script under another name (a rename,
      // another language) must not stay.
      const file = script();
      for (const f of fs.readdirSync(dir)) {
        if (f !== 'watchdog.log' && path.join(dir, f) !== file)
          fs.rmSync(path.join(dir, f), { force: true });
      }
      fs.copyFileSync(shipped, file);
      fs.chmodSync(file, 0o755);
      fs.mkdirSync(path.dirname(plist), { recursive: true });
      fs.writeFileSync(plist, plistXml());
      await load();
    },
    async remove() {
      await launchctl('bootout', `${domain}/${label}`);
      fs.rmSync(plist, { force: true });
      fs.rmSync(dir, { recursive: true, force: true });
    },
    where: plist,
  };
}

// --- the setting -------------------------------------------------------------

/**
 * @param {object} d - appName: string, appIdentity(): string (the app's slug in
 *   the core), hbDir: the heartbeat folder, prefs, savePrefs() (main.cjs's
 *   app-prefs.json), t(en, fr, de, es, ja): main.cjs's, in the app's language
 */
function createWatchdog(d) {
  let backend = null;

  function getBackend() {
    if (backend) return backend;
    const id = d.appIdentity();
    if (!id) return null;
    if (process.platform === 'win32') backend = windowsBackend(id, d.hbDir, d.appName, d.t);
    else if (process.platform === 'linux') backend = linuxBackend(id);
    else if (process.platform === 'darwin') backend = macosBackend(id, d.hbDir, d.appName, d.t);
    return backend;
  }

  // One install / removal at a time (Settings can toggle while init() still
  // runs).
  let queue = Promise.resolve();

  function serial(fn) {
    const r = queue.then(fn, fn);
    queue = r.catch(() => {});
    return r;
  }

  /**
   * What Settings shows. `reason` when unsupported: 'os' (no watchdog for this
   * system yet), 'not-installed' (not run from an installed Tweakable app).
   */
  async function readState() {
    const b = getBackend();
    if (!b) return { supported: false, enabled: false, reason: 'os', stale: false };
    const s = await b.read();
    if (!s.supported) return { supported: false, enabled: s.enabled, reason: 'os', stale: false };
    const installed = !!coreExe();
    return {
      supported: installed,
      enabled: s.enabled,
      reason: installed ? '' : 'not-installed',
      stale: installed && s.stale,
    };
  }

  async function install(on) {
    const b = getBackend();
    if (!b) return;
    if (!on) {
      await b.remove();
      console.log('[alarms] watchdog removed');
      return;
    }
    if (!coreExe()) return;
    await b.write();
    console.log(`[alarms] watchdog installed (${b.where})`);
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
          await install(!!on);
        } catch (err) {
          console.error('[alarms] could not change the watchdog:', err && err.message);
        }
        return publicState(await readState());
      }),
    /**
     * At startup: on by default (once per computer), and keep an installed one
     * up to date.
     */
    init: () =>
      serial(async () => {
        try {
          const s = await readState();
          if (!s.supported) return;
          const key = `${process.platform}:${os.hostname()}`;
          const done = Array.isArray(d.prefs.watchdogDefaulted) ? d.prefs.watchdogDefaulted : [];
          if (!done.includes(key)) {
            d.prefs.watchdogDefaulted = [...done, key];
            d.savePrefs();
            if (!s.enabled) {
              console.log('[alarms] watchdog: on by default (first launch on this computer)');
              await install(true);
              return;
            }
          }
          if (s.stale) await install(true);
        } catch (err) {
          console.error('[alarms] watchdog check failed:', err && err.message);
        }
      }),
  };
}

module.exports = { createWatchdog, watchdogName, taskDescription };
