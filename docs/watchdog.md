# The Tweakable Alarms watchdog (Windows, macOS, Linux)

An alarm app that silently is not running (or is running but frozen) defeats its whole purpose.
The watchdog is a small safety net OUTSIDE the app that checks once a minute that Tweakable Alarms is
**running AND working**, and pops a dialog offering to (re)launch it when it is not. It never
restarts anything without asking.

**Nothing to install by hand: the app installs it itself** (`electron/watchdog.cjs`), on by default -
the first launch on a computer turns it on, once (`watchdogDefaulted` in `app-prefs.json`); after that
it is the user's choice, Settings > General > **Watchdog** (off = removed). Each launch, and each apply
(even one that keeps the main process running), also refreshes an installed watchdog that is out of date
(a changed check script). Only for an app run from an installed Tweakable (`electron/autostart.cjs`
`coreExe()`): a development launch (a throwaway copy of the app included) or the Assistant's repro copy has no
Start-menu entry to relaunch, and installing for it would re-target the real app's watchdog at the copy
(fixed in 1.3.36: a dev core passes `--run-app-dist` too, so that flag alone no longer counts).

An alarm app can fail in two ways: killed from outside (a compositor dropping an idle Wayland client, for
one), or alive but dead inside (the tray icon still there, nothing ringing) - which a plain "is the
process there" check can never see. Hence the heartbeats.

## How it works

Every minute, the check script (`scripts/watchdog/tweakable-alarms-watchdog.sh` on Linux,
`tweakable-alarms-watchdog.ps1` on Windows, `tweakable-alarms-watchdog-macos.sh` on macOS - the
same logic) runs two checks:

1. **Not running** - no live app process -> dialog: *"Tweakable Alarms is NOT running - alarms will not
   ring. Relaunch it now?"*
2. **Running but not working** - the process exists but a **heartbeat is stale** (older than 45s)
   -> dialog: *"Tweakable Alarms is running but NOT responding - kill it and relaunch now?"* Yes stops
   the app AND its Tweakable core (Linux, macOS: SIGTERM, SIGKILL after 5s; Windows: the core's whole
   process tree, forced - so even a frozen process goes), then relaunches.

Answers: **Yes** relaunches, then stays quiet for 3 minutes while the app starts (after a Kit update its
first launch rebuilds it, which can take over a minute); **No** (or closing the dialog, on Windows) stays
quiet until the app is seen healthy again or the next login (one outage = one question); **ignored for 5
minutes**, the dialog closes and the next tick asks again (a dead alarm app must not go unnoticed). A
dialog whose question no longer applies - the app runs again, or responds again - **closes by itself**
(checked every 3s while it waits; the "not running" one is also re-checked right before it shows). After
the user's own **Exit** it stays quiet until the app runs again.

The dialogs follow the computer's language (English, French, German, Spanish or Japanese; English for
any other), not the app's: the scripts run outside the app. Linux reads `LANGUAGE` / `LC_ALL` /
`LC_MESSAGES` / `LANG` (gettext's order), macOS the first of the user's preferred languages
(`AppleLanguages`), Windows the display language (`GetUserDefaultUILanguage`, asked when a dialog
shows: in a console, `Get-UICulture` says English for Japanese, so it is only the fallback). Each
script picks its texts through one small function, `t EN FR DE ES JA` (the shell scripts) /
`T $en $fr $de $es $ja` (PowerShell), the order of the app's `t()`. The Windows script is saved as UTF-8 with a BOM: Windows PowerShell 5.1 reads a
script without one in the ANSI code page and would garble the accents and the Japanese.

The names the OS shows for the watchdog follow the APP's language instead (`electron/watchdog.cjs`, from
main.cjs's `t()`): the macOS login item ("<App name> watchdog": the installed script's file name) and the
Windows Scheduled Task's description. They are written at install; a language change in the app rewrites
them at once (the task's name, the LaunchAgent's label and the install folder are identifiers and stay
the same). On macOS the rewritten login item may bring a new "Background Items Added" notice.

### What the app writes

The app's main process (`electron/alarms.cjs`) writes these under
`$XDG_RUNTIME_DIR/tweakable-alarms/` on Linux (a tmpfs, cleared at logout), `%TEMP%\tweakable-alarms\`
on Windows, `$TMPDIR/tweakable-alarms/` on macOS (`/var/folders/.../T/`):

- `pid` - the app's process id, its core's process id, and the app's built code folder (so a
  recycled pid is not mistaken for the app). Removed when the app exits normally.
- `heartbeat-main` - the current unix time, rewritten every 5s by the main event loop. Stale = the
  main process (windows, tray) is dead or wedged.
- `heartbeat-fire` - rewritten every ~5s by the alarm fire loop, right after it got the pending
  alarms from the app's backend. Stale = alarms would not ring (fire loop dead, backend down,
  database stuck).
- `exited` - written when the app quits normally (the user's Exit), removed when it starts: "not
  running" on purpose. A crash or a kill never writes it. (Windows, macOS: one older than the login
  session is ignored, since `%TEMP%` / `$TMPDIR` survive a logout.)

The directory is named after the app (`tweakable-alarms`), so two different watchdogs never read
each other's files.

### How it relaunches

Through the app's own Start-menu entry, the one the Tweakable core wrote when the app was installed,
found by its `--app=<id>` argument - `<id>` being the app's identity in the core (its folder under the
core's `apps/` folder), which the app hands to the watchdog when it installs it:

- **Linux**: `~/.local/share/applications/tweakable-app-<id>-<major>.desktop`; its `Exec=` line
  (`"<core>" --app=<id> %U`) is run detached with `systemd-run --user --collect`.
- **Windows**: the `.lnk` in the Start menu's Programs folder, opened through Explorer (as if the user
  clicked it, so the app is not a child of the scheduled task).
- **macOS**: the wrapper `~/Applications/<App name>.app` whose `Contents/MacOS/launch` runs
  `"<core>" --app=<id>`, opened with `open` (through LaunchServices, so the app is not a child of the
  LaunchAgent's job).

## Where it is installed

- **Windows**: the script is copied to `%LOCALAPPDATA%\tweakable-alarms-watchdog\`, and a per-user
  Scheduled Task, `tweakable-app-<id>-watchdog` (Task Scheduler Library, no admin), runs it every minute
  while the user is logged on: `conhost.exe --headless powershell.exe ... -File <script> -AppId <id>
  -HeartbeatDir <dir>` - `--headless`, so no console window flashes every minute. "Do not start a new
  instance": a dialog waiting for an answer keeps the next ticks out. Nothing to check during the first 2
  minutes after login (the start-at-login entry launches the app meanwhile).
- **Linux**: the script is copied to `~/.local/bin/tweakable-alarms-watchdog.sh` and the two units
  (`tweakable-alarms-watchdog.service`, with `Environment=ALARMS_APP_ID=<id>` added, + `.timer`) to
  `~/.config/systemd/user/`, then the timer is enabled. The timer starts 2 minutes after login; user units
  stop at logout, so no nagging during shutdown. A `flock` prevents stacked dialogs. Without `kdialog`
  (non-KDE desktop) it falls back to a critical `notify-send`, once per outage.
- **macOS**: the script is copied to `~/Library/Application Support/tweakable-alarms-watchdog/`
  as `<App name> watchdog` (with `watchdog.log`, launchd's stderr, kept under 64 KB), and a per-user
  LaunchAgent, `~/Library/LaunchAgents/com.tweakable.app.<id>.watchdog.plist` (the script itself as the
  program - macOS names a login item after its executable, so not `/bin/bash`, which shows as "bash" -
  with `ALARMS_APP_ID` + `ALARMS_HEARTBEAT_DIR`), runs it every 60s (`StartInterval`) in the desktop session
  (`LimitLoadToSessionType Aqua`); the app loads it at once (`launchctl bootstrap gui/<uid>`). launchd never
  starts a second run while one waits on its dialog; a lock folder keeps a manual run's dialog from
  stacking. Nothing to check during the first 2 minutes after login (the session start = the user's
  `Dock` process). The dialog is `osascript` `display dialog` with the app's icon (`giving up after
  300`). App Nap does not slow the heartbeats of an app hidden in the background (measured: never older
  than 15s over 13 minutes), so no power-save blocker is needed. macOS 13+ lists the agent in System Settings > General > Login Items ("Allow in the
  Background", as "<App name> watchdog"), where the user can switch it off. Written for the stock
  `/bin/bash` 3.2 (no `mapfile`, `timeout`, `flock` or `/proc`).

All: a process younger than 60s gets a pass (no heartbeats yet - a first launch also builds the app).

## Testing it

Windows (PowerShell):

```powershell
$hb = "$env:TEMP\tweakable-alarms"; $wd = "$env:LOCALAPPDATA\tweakable-alarms-watchdog"
schtasks /Query /TN "tweakable-app-<id>-watchdog" /V /FO LIST   # installed? next run?

# 1. healthy: a check against the running app pops nothing
schtasks /Run /TN "tweakable-app-<id>-watchdog"

# 2. "not running": end the app's processes in Task Manager (NOT the tray's Exit, which the
#    watchdog respects), wait a minute - expect the relaunch dialog; Yes starts it again.

# 3. "running but not responding": suspend the app's process (Resource Monitor > CPU > right-click
#    the tweakable.exe whose command line has --run-app-dist > Suspend Process), wait ~1.5 min -
#    expect the kill-and-relaunch dialog; Yes must recover it.
```

Linux:

```bash
hb="${XDG_RUNTIME_DIR:-/tmp}/tweakable-alarms"
systemctl --user list-timers tweakable-alarms-watchdog.timer   # installed? next run?

# 1. healthy: a check against the running app prints and pops nothing
~/.local/bin/tweakable-alarms-watchdog.sh

# 2. "not running": kill the app (kill "$(head -1 "$hb/pid")" - not the tray's Quit, which the
#    watchdog respects), run a check - expect the relaunch dialog; Yes starts it again.
~/.local/bin/tweakable-alarms-watchdog.sh

# 3. "running but not responding": freeze the app (its heartbeats stop), wait out the 45s, run a
#    check - expect the kill-and-relaunch dialog. Yes must recover it (a stopped process ignores
#    SIGTERM - the SIGKILL escalation does it). kill -CONT un-freezes it by hand if ever needed.
kill -STOP "$(head -1 "$hb/pid")"; sleep 50; ~/.local/bin/tweakable-alarms-watchdog.sh
```

macOS (`launchctl kickstart` runs a check now, as launchd would):

```bash
hb="$TMPDIR/tweakable-alarms"; job="gui/$(id -u)/com.tweakable.app.<id>.watchdog"
launchctl print "$job" | grep -E 'state|run interval|last exit'   # installed? loaded?

# 1. healthy: a check against the running app pops nothing
launchctl kickstart "$job"

# 2. "not running": kill the app AND its core hard (a plain kill may let Electron quit cleanly and
#    write `exited`, which the watchdog respects, like the tray's Quit), run a check - expect the
#    relaunch dialog; Yes starts it again.
kill -9 $(head -2 "$hb/pid"); launchctl kickstart "$job"

# 3. "running but not responding": freeze the app, wait out the 45s, run a check - expect the
#    kill-and-relaunch dialog; Yes must recover it. kill -CONT un-freezes it by hand if ever needed.
kill -STOP "$(head -1 "$hb/pid")"; sleep 50; launchctl kickstart "$job"
```

Errors of a launchd run land in `~/Library/Application Support/tweakable-alarms-watchdog/watchdog.log`.

## Knobs and maintenance

In the check scripts (`scripts/watchdog/`; an app update re-installs them by itself):

- `STALE_SECS=45` - heartbeat staleness threshold (beats are ~5s apart; 45 shrugs off load spikes
  and suspend/resume, at the watchdog's 1-minute cadence).
- `RELAUNCH_GRACE_SECS=180` - after the watchdog's own relaunch (Yes), no question for that long (the
  `relaunched` marker in the watchdog's state folder; removed once the app is seen healthy).
- `RECHECK_SECS=3` (`$RECHECK_MS` in the `.ps1`) - while a dialog waits, how often it looks whether the
  app came back.
- Cadence: Linux `OnUnitActiveSec=1min` / login grace `OnStartupSec=2min` in
  `tweakable-alarms-watchdog.timer`; Windows `PT1M` in `electron/watchdog.cjs` (the task) and
  `$LOGIN_GRACE_SECS` in the `.ps1`; macOS `StartInterval` in `electron/watchdog.cjs` (the LaunchAgent)
  and `LOGIN_GRACE_SECS` in the `-macos.sh`.
- The heartbeat file names and folder are shared with `electron/alarms.cjs` - change both together. Keep
  the `.ps1` pure ASCII (Windows PowerShell 5.1 reads a BOM-less script as ANSI).

## Limitations

- It informs and asks; it never auto-restarts (a silent restart could mask the real problem). The
  cost: recovery needs a human click, so an overnight death stays dead until morning - the
  never-miss guarantee still rings the unacknowledged alarm after the relaunch.
- Heartbeats prove the loops are alive, not that audio works.
- Uninstalling the app (or Tweakable) cannot run app code, so the watchdog cleans up after itself: when
  the app's Start-menu entry is gone at two checks in a row, it removes itself (Windows: its Scheduled
  Task and folder; Linux: its timer, units and script; macOS: its LaunchAgent and folder) instead of
  asking to relaunch a missing app (macOS: the `~/Applications` wrapper is the "Start-menu entry").
