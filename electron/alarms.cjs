// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// electron/alarms.cjs - the alarm ENGINE of this app's main process (malleable
// app code).
//
// Kept beside main.cjs (which stays close to the Tweakable starter's) and wired
// into it with a few hooks. It owns everything that must keep working while the
// app's window is hidden:
//
//   - The FIRE LOOP - the authority on WHEN an alarm rings. Once a second it
//     asks the app's own backend for the pending alarms (GET
//     /api/alarms/pending: fired + not acknowledged, by the server clock - see
//     src/lib/server/alarms/alarmsService.ts for the never-miss guarantee). The
//     instant a NEW alarm appears it opens the alarm window (which plays the
//     sound) and brings the tray icon into view (on Linux). It runs here, in
//     the main process, NOT in a page timer:
//     Chromium throttles the timers of a hidden window, and an alarm must ring
//     even while the app is closed to the background.
//     Whenever the pending set changes it pushes the list to both windows
//     ('alarms:pending'); when the set empties (all acknowledged / deferred /
//     deleted) it closes the alarm window and lets the tray icon go back under
//     the tray's chevron.
//   - The ALARM WINDOW - a small, frameless, always-on-top window, kept off the
//     taskbar and shown without taking the focus, so the user can keep working
//     and acknowledge when ready. It loads the app's /alarm-window route
//     (src/routes/alarm-window/+page.svelte). Its title is exactly "Alarm": the
//     KWin rule in scripts/alarm-keep-above.kwinrule matches on it - keep it
//     stable.
//     It cannot be closed while an alarm is pending (only Acknowledge / Defer
//     clear one).
//   - HEARTBEATS for the external watchdog (scripts/watchdog/): this process
//     rewrites `heartbeat-main` every 5s (proves the main event loop is alive)
//     and `heartbeat-fire` on every 5th successful poll (proves the fire loop
//     AND the backend + database answer), plus a `pid` file. A normal quit (an
//     Exit, not a crash) removes `pid` and writes `exited` instead, so the
//     watchdog stays quiet. All under $XDG_RUNTIME_DIR/tweakable-alarms/ (the
//     OS temp folder elsewhere). The app installs the watchdog itself
//     (electron/watchdog.cjs), on by default.
//   - START AT LOGIN (Windows, macOS, Linux - electron/autostart.cjs): a login
//     entry that launches the app through the Tweakable core in the background,
//     so it boots with no window and still rings alarms. On by default.
//==============================================================================

const { BrowserWindow, ipcMain, screen, nativeImage } = require('electron');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createAutostart, startHidden, takeStartHidden } = require('./autostart.cjs');
const { createWatchdog } = require('./watchdog.cjs');

const POLL_MS = 1000;
const POLL_TIMEOUT_MS = 3000;
const HEARTBEAT_MS = 5000;
/**
 * The alarm window's width at zoom 100% (CSS px); its height is fitted to its
 * content.
 */
const ALARM_BASE_W = 360;
const ALARM_ZOOM_MIN = 0.7;
const ALARM_ZOOM_MAX = 2;

/**
 * @param {object} d - what the engine needs from main.cjs: backendUrl():
 *   string, backendReady(): boolean, mainWindow(): BrowserWindow|null,
 *   isQuitting(): boolean, setAlarmActive(active: boolean): void, prefs,
 *   savePrefs(), appIcon: string|null, appName: string, distRoot: string,
 *   preload: string, manifest(): object, t(en, fr, de, es, ja): the app's
 *   language
 */
function createAlarmEngine(d) {
  let alarmWin = null;
  // The alarm window's renderer has mounted (it asked for its pending ring) -
  // live rings can go to it.
  let alarmWinReady = false;
  // A ring requested before the alarm window's page was up: handed over when it
  // asks (takeRing).
  let ringRequested = false;
  let firstFit = true;
  let lastKey = '';
  let lastPending = [];
  let polling = false;
  let pollTimer = null;
  let heartbeatTimer = null;
  let okPolls = 0;

  // --- heartbeats ------------------------------------------------------------

  const hbDir = path.join(process.env.XDG_RUNTIME_DIR || os.tmpdir(), 'tweakable-alarms');
  let hbWarned = false;

  function beat(name, content) {
    try {
      fs.mkdirSync(hbDir, { recursive: true });
      fs.writeFileSync(path.join(hbDir, name), content ?? String(Math.floor(Date.now() / 1000)));
    } catch (err) {
      if (!hbWarned) {
        hbWarned = true;
        console.warn(`[alarms] cannot write the heartbeat ${name}: ${err && err.message}`);
      }
    }
  }

  function removeBeat(name) {
    try {
      fs.rmSync(path.join(hbDir, name), { force: true });
    } catch {
      /* best-effort */
    }
  }

  // --- the alarm window ------------------------------------------------------

  function alarmZoom() {
    const z = Number(d.prefs.alarmZoom ?? 1);
    if (!Number.isFinite(z)) return 1;
    return Math.min(ALARM_ZOOM_MAX, Math.max(ALARM_ZOOM_MIN, Math.round(z * 10) / 10));
  }

  function alarmWinAlive() {
    return !!alarmWin && !alarmWin.isDestroyed();
  }

  function showAlarmWindow(ring) {
    if (alarmWinAlive()) {
      alarmWin.setAlwaysOnTop(true);
      if (!alarmWin.isVisible()) alarmWin.showInactive();
      if (ring) {
        if (alarmWinReady) alarmWin.webContents.send('alarms:ring');
        else ringRequested = true;
      }
      return;
    }
    if (!d.backendReady()) return; // nothing to load yet - the next poll retries
    ringRequested = !!ring;
    alarmWinReady = false;
    firstFit = true;
    const zoom = alarmZoom();
    const width = Math.round(ALARM_BASE_W * zoom);
    const height = Math.round(300 * zoom);
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const icon =
      d.appIcon && fs.existsSync(d.appIcon) ? nativeImage.createFromPath(d.appIcon) : undefined;
    alarmWin = new BrowserWindow({
      width,
      height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      minWidth: 200,
      minHeight: 140,
      frame: false,
      // resizable so the window manager honours the programmatic fit-to-content
      // resizes.
      resizable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      title: 'Alarm', // the KWin rule matches this exact title - keep it
      icon,
      backgroundColor: '#f4f4f5',
      webPreferences: {
        // Its OWN (in-memory) session, so its zoom stays its own. Chromium
        // keeps the zoom per host per session, and both windows load the same
        // http://127.0.0.1:<port>: in a shared session, setting either window's
        // zoom would change the other's too. The alarm page keeps no cookies or
        // storage, so a separate session costs nothing.
        partition: 'alarm-window',
        preload: d.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        // The alarm sound plays as soon as the window opens, without a click.
        autoplayPolicy: 'no-user-gesture-required',
        // Keep ringing + counting down even if the window is covered.
        backgroundThrottling: false,
      },
    });
    const win = alarmWin;
    win.on('page-title-updated', (e) => {
      e.preventDefault();
      win.setTitle('Alarm');
    });
    win.webContents.on('did-finish-load', () => win.webContents.setZoomFactor(alarmZoom()));
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setAlwaysOnTop(true);
      win.showInactive(); // never steal the focus from what the user is doing
    });
    // Linux/X11: skipTaskbar set at construction does not stick on a window
    // created hidden - re-assert it each time the window shows.
    win.on('show', () => win.setSkipTaskbar(true));
    // An alarm is only cleared by Acknowledge / Defer (or a delete): closing
    // the window while one is pending (Alt+F4, the window manager) would hide a
    // ringing alarm, so refuse it.
    win.on('close', (e) => {
      if (!d.isQuitting() && lastPending.length > 0) e.preventDefault();
    });
    win.on('closed', () => {
      if (alarmWin === win) {
        alarmWin = null;
        alarmWinReady = false;
      }
    });
    void win.loadURL(`${d.backendUrl()}/alarm-window`);
    console.log('[alarms] alarm window opened');
  }

  function closeAlarmWindow() {
    if (!alarmWinAlive()) return;
    const win = alarmWin;
    alarmWin = null;
    alarmWinReady = false;
    win.destroy();
  }

  // The renderer measured its content (CSS px): size the window to fit it
  // exactly, so the buttons are never clipped at any zoom / DPI. CSS px x zoom
  // factor = window DIPs. Capped to the screen.
  function fitAlarmWindow(cssHeight) {
    if (!alarmWinAlive()) return;
    const h = Number(cssHeight);
    if (!Number.isFinite(h) || h <= 0) return;
    const zoom = alarmZoom();
    const b = alarmWin.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const width = Math.min(Math.round(ALARM_BASE_W * zoom), area.width);
    const height = Math.min(Math.round(h * zoom), Math.round(area.height * 0.92));
    alarmWin.setContentSize(width, height);
    if (firstFit) {
      firstFit = false;
      alarmWin.setPosition(
        Math.round(area.x + (area.width - width) / 2),
        Math.round(area.y + (area.height - height) / 2),
      );
    }
  }

  function setAlarmZoom(next) {
    d.prefs.alarmZoom = Math.min(
      ALARM_ZOOM_MAX,
      Math.max(ALARM_ZOOM_MIN, Math.round(Number(next) * 10) / 10 || 1),
    );
    d.savePrefs();
    if (alarmWinAlive()) alarmWin.webContents.setZoomFactor(alarmZoom());
    return alarmZoom();
  }

  // --- the fire loop ---------------------------------------------------------

  function fetchPending() {
    return new Promise((resolve, reject) => {
      const req = http.get(
        `${d.backendUrl()}/api/alarms/pending`,
        { timeout: POLL_TIMEOUT_MS },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (body += c));
          res.on('end', () => {
            if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
            try {
              const rows = JSON.parse(body);
              resolve(Array.isArray(rows) ? rows : []);
            } catch (err) {
              reject(err);
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    });
  }

  function send(win, channel, payload) {
    if (win && !win.isDestroyed() && !win.webContents.isCrashed()) {
      try {
        win.webContents.send(channel, payload);
      } catch {
        /* frame disposed mid-send - the next change re-sends */
      }
    }
  }

  async function poll() {
    if (polling || !d.backendReady()) return;
    polling = true;
    try {
      const rows = await fetchPending();
      okPolls += 1;
      if (okPolls % 5 === 1) beat('heartbeat-fire');
      const ids = rows.map((a) => a.id);
      const key = ids.join(',');
      if (key === lastKey) return; // nothing changed - stay quiet
      const before = new Set(lastPending.map((a) => a.id));
      const newlyFired = ids.some((id) => !before.has(id));
      lastKey = key;
      lastPending = rows;
      send(d.mainWindow(), 'alarms:pending', rows);
      if (alarmWinAlive()) send(alarmWin, 'alarms:pending', rows);
      if (newlyFired) {
        console.log(`[alarms] ${rows.length} alarm(s) ringing`);
        showAlarmWindow(true);
        d.setAlarmActive(true);
      }
      if (rows.length === 0) {
        closeAlarmWindow();
        d.setAlarmActive(false);
      }
    } catch {
      // The backend is restarting (an apply, a crash restart) - the next tick
      // retries. Nothing is lost: pending alarms stay pending in the database
      // until acknowledged.
    } finally {
      polling = false;
    }
  }

  // --- start at login (electron/autostart.cjs) -------------------------------

  // The app's identity in the core: the folder under <userData>/apps/ its code
  // runs from (the core pins it to the install location, so it can differ from
  // the manifest slug - e.g. an app imported into another app's installed
  // copy). Falls back to the manifest slug.
  function appIdentity() {
    const parts = path.resolve(d.distRoot).split(path.sep);
    const i = parts.lastIndexOf('apps');
    if (i >= 0 && parts[i + 1] && /^[a-z0-9-]+$/.test(parts[i + 1])) return parts[i + 1];
    return d.manifest().slug || '';
  }

  const autostart = createAutostart({
    appName: d.appName,
    appIdentity,
    prefs: d.prefs,
    savePrefs: d.savePrefs,
  });

  // --- the watchdog (electron/watchdog.cjs) ----------------------------------

  const watchdog = createWatchdog({
    appName: d.appName,
    appIdentity,
    hbDir,
    prefs: d.prefs,
    savePrefs: d.savePrefs,
    t: d.t,
  });

  // --- IPC -------------------------------------------------------------------

  function registerIpc() {
    ipcMain.handle('alarms:refresh', async () => {
      await poll();
      return lastPending;
    });
    ipcMain.handle('alarms:take-ring', (e) => {
      if (alarmWinAlive() && e.sender === alarmWin.webContents) alarmWinReady = true;
      const ring = ringRequested;
      ringRequested = false;
      return ring;
    });
    ipcMain.handle('alarm:fit', (_e, cssHeight) => fitAlarmWindow(cssHeight));
    ipcMain.handle('alarm:zoom-get', () => alarmZoom());
    ipcMain.handle('alarm:zoom-set', (_e, z) => setAlarmZoom(z));
    ipcMain.handle('autostart:get', () => autostart.get());
    ipcMain.handle('autostart:set', (_e, on) => autostart.set(!!on));
    ipcMain.handle('watchdog:get', () => watchdog.get());
    ipcMain.handle('watchdog:set', (_e, on) => watchdog.set(!!on));
  }

  return {
    registerIpc,
    startHidden,
    start() {
      removeBeat('exited');
      beat('pid', `${process.pid}\n${process.ppid}\n${d.distRoot}\n`);
      beat('heartbeat-main');
      beat('heartbeat-fire');
      heartbeatTimer = setInterval(() => beat('heartbeat-main'), HEARTBEAT_MS);
      pollTimer = setInterval(() => void poll(), POLL_MS);
      void poll();
      if (startHidden()) console.log('[alarms] started hidden (start at login)');
      // Start at login: on by default (once per computer), kept pointing at the
      // current core.
      void autostart.init();
      // The watchdog: installed by default (once per computer), kept up to
      // date.
      void watchdog.init();
    },
    stop() {
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      removeBeat('pid');
      // A normal quit (the user's Exit): the watchdog stays quiet until the app
      // runs again.
      beat('exited');
    },
    /**
     * The backend moved to a new port (an apply / a crash restart): reload the
     * alarm window there.
     */
    backendMoved() {
      if (alarmWinAlive()) {
        alarmWinReady = false;
        void alarmWin.loadURL(`${d.backendUrl()}/alarm-window`);
      }
      // An apply that changed no electron/ file keeps this process running:
      // refresh the installed watchdog now (a changed check script), not at the
      // next launch. A no-op when it is up to date.
      void watchdog.init();
    },
    /**
     * The app's language changed: rewrite the installed watchdog's names the
     * OS shows (macOS Login Items, the Windows task's description). A no-op
     * when none is installed or on Linux.
     */
    langChanged() {
      void watchdog.init();
    },
  };
}

module.exports = { createAlarmEngine, startHidden, takeStartHidden };
