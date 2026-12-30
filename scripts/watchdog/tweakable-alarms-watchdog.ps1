# SPDX-License-Identifier: LicenseRef-Tweakable
# Copyright (c) Tweakable - https://tweakable.app/license

#
# Saved as UTF-8 WITH a byte order mark: Windows PowerShell 5.1 reads a script without one in the
# ANSI code page, which garbles the accents and the Japanese of the dialogs. Keep the BOM when editing.
#
# Tweakable Alarms watchdog (Windows): detects the app NOT RUNNING and also RUNNING BUT NOT
# WORKING, and asks whether to (re)launch it. The Windows twin of tweakable-alarms-watchdog.sh
# (Linux) and tweakable-alarms-watchdog-macos.sh (macOS).
# The app installs it by itself (electron/watchdog.cjs - Settings > General > Watchdog): a per-user
# Scheduled Task runs it every minute, hidden (conhost --headless). Harmless to run by hand:
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File tweakable-alarms-watchdog.ps1 -AppId <id>
#
# How it knows (all written by the app's main process - electron/alarms.cjs - under
# %TEMP%\tweakable-alarms\):
#   pid             - line 1: the app's process id, line 2: its Tweakable core's process id,
#                     line 3: the app's built code folder (to tell a recycled pid apart);
#                     removed when the app exits normally.
#   heartbeat-main  - rewritten every 5s by the app's main event loop.
#   heartbeat-fire  - rewritten every ~5s by the alarm fire loop, after it got the pending alarms
#                     from the app's backend (so it also proves the backend + database answer).
#   exited          - written when the app quits normally (an Exit, not a crash): stay quiet until
#                     it runs again.
#
# Two checks:
#   1. No live app process -> "not running - relaunch?" dialog.
#   2. The process is there but a heartbeat is older than $STALE_SECS -> "running but not
#      responding - kill and relaunch?" (the app AND its core are stopped, then relaunched).
# A relaunch opens the app's own Start-menu shortcut (the one the Tweakable core wrote, whose
# arguments have --app=<AppId>) through Explorer, as if the user clicked it.
#
# Behaviour (both dialogs):
#   - Yes            -> (kill if wedged, then) relaunch, then quiet for $RELAUNCH_GRACE_SECS while
#                       it starts (after a Kit update its first launch rebuilds it first).
#   - No (or close)  -> stay quiet until the app is seen HEALTHY again, or the next login (one
#                       outage = one question).
#   - Ignored 5 min  -> the dialog closes; the next tick asks again (a dead alarm app must not go
#                       unnoticed).
#   - The app is back meanwhile (running again / responding again) -> the dialog closes by itself.
# Uninstalled app (its Start-menu shortcut gone, two checks in a row): the watchdog removes itself (its
# Scheduled Task and folder) instead of asking to relaunch an app that is not installed.

param(
  # The app's identity in the core (its folder under the core's apps\ folder); the app passes it.
  [string]$AppId = $(if ($env:ALARMS_APP_ID) { $env:ALARMS_APP_ID } else { 'tweakable-alarms' }),
  [string]$HeartbeatDir = (Join-Path ([IO.Path]::GetTempPath()) 'tweakable-alarms')
)

$STALE_SECS = 45 # heartbeats are rewritten every ~5s; 45 shrugs off load spikes
$LOGIN_GRACE_SECS = 120 # after login, give the start-at-login entry time to launch the app
$ASK_TIMEOUT_SECS = 300
$RELAUNCH_GRACE_SECS = 180 # after our relaunch, the app's time to start (and rebuild) before we ask again
$RECHECK_MS = 3000 # while a dialog waits: how often to look whether the app came back
$title = 'Tweakable Alarms'
# The dialogs follow the computer's display language: en, fr, de, es or ja, English for any other.
# Asked of Windows itself (GetUserDefaultUILanguage), and only when a dialog shows (it compiles a
# small helper): in a console, Get-UICulture gives English for Japanese (.NET's console fallback UI
# culture, used where the console cannot show the language), so it is only the fallback.
$uiLang = $null
function Get-DialogLang {
  try {
    Add-Type -Namespace AlarmsWatchdog -Name Lang -MemberDefinition `
      '[DllImport("kernel32.dll")] public static extern ushort GetUserDefaultUILanguage();'
    $lang = [Globalization.CultureInfo]::new([int][AlarmsWatchdog.Lang]::GetUserDefaultUILanguage()).TwoLetterISOLanguageName
  } catch {
    $lang = (Get-UICulture).TwoLetterISOLanguageName
  }
  if ($lang -notin @('fr', 'de', 'es', 'ja')) { $lang = 'en' }
  return $lang
}

# T EN FR DE ES JA: the text in the dialogs' language, as the app's t() (every language is given).
function T([string]$en, [string]$fr, [string]$de, [string]$es, [string]$ja) {
  if (-not $script:uiLang) { $script:uiLang = Get-DialogLang }
  switch ($script:uiLang) {
    'fr' { return $fr }
    'de' { return $de }
    'es' { return $es }
    'ja' { return $ja }
    default { return $en }
  }
}

$stateDir = Join-Path ([IO.Path]::GetTempPath()) 'tweakable-alarms-watchdog'
$declinedDead = Join-Path $stateDir 'declined-dead'   # said No to "not running"
$declinedStuck = Join-Path $stateDir 'declined-stuck' # said No to "not responding"
$launcherGone = Join-Path $stateDir 'launcher-gone'   # no Start-menu shortcut at the previous check
$relaunched = Join-Path $stateDir 'relaunched'       # when we last relaunched the app
$null = New-Item -ItemType Directory -Force -Path $stateDir

# The login session's start = when this session's Explorer started. Nothing to check right after
# login, and a marker older than the session (the Linux files live on a tmpfs cleared at logout;
# %TEMP% is not) belongs to an earlier session.
$sessionId = (Get-Process -Id $PID).SessionId
$shell = Get-Process -Name explorer -ErrorAction SilentlyContinue |
  Where-Object { $_.SessionId -eq $sessionId } |
  Sort-Object StartTime |
  Select-Object -First 1
if (-not $shell) { exit 0 } # no desktop (yet) - nobody to ask
$sessionStart = $shell.StartTime
if (((Get-Date) - $sessionStart).TotalSeconds -lt $LOGIN_GRACE_SECS) { exit 0 }

function Test-ThisSession([string]$file) {
  # True if $file exists and was written during this login session (an older one is removed).
  if (-not (Test-Path -LiteralPath $file)) { return $false }
  if ((Get-Item -LiteralPath $file).LastWriteTime -gt $sessionStart) { return $true }
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  return $false
}

function Test-Fresh([string]$name) {
  # A heartbeat is fresh if it exists and is recent enough (now: also re-checked while a dialog waits).
  try {
    $ts = (Get-Content -LiteralPath (Join-Path $HeartbeatDir $name) -Raw -ErrorAction Stop).Trim()
  } catch {
    return $false
  }
  if ($ts -notmatch '^\d+$') { return $false }
  return ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - [long]$ts) -lt $STALE_SECS
}

function Test-Healthy {
  # Both heartbeats fresh: the app runs and works.
  return (Test-Fresh 'heartbeat-fire') -and (Test-Fresh 'heartbeat-main')
}

function Find-App {
  # The app's process if it is alive (and really is this app: the pid file's code folder is on its
  # command line) as { Proc; CorePid }, else $null.
  $pidFile = Join-Path $HeartbeatDir 'pid'
  if (-not (Test-Path -LiteralPath $pidFile)) { return $null }
  $lines = @(Get-Content -LiteralPath $pidFile -ErrorAction SilentlyContinue)
  $p = if ($lines.Count -gt 0) { $lines[0].Trim() } else { '' }
  $dist = if ($lines.Count -gt 2) { $lines[2].Trim() } else { '' }
  if ($p -notmatch '^\d+$') { return $null }
  $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue
  if (-not $proc -or ($dist -and -not ($proc.CommandLine -and $proc.CommandLine.Contains($dist)))) { return $null }
  $core = $null
  if ($lines.Count -gt 1 -and $lines[1].Trim() -match '^\d+$') { $core = [int]$lines[1].Trim() }
  return [pscustomobject]@{ Proc = $proc; CorePid = $core }
}

function Test-JustRelaunched {
  # We relaunched the app moments ago: it is still starting (or rebuilding) - not an outage yet.
  if (-not (Test-ThisSession $relaunched)) { return $false }
  return ((Get-Date) - (Get-Item -LiteralPath $relaunched).LastWriteTime).TotalSeconds -lt $RELAUNCH_GRACE_SECS
}

$found = Find-App
$appProc = if ($found) { $found.Proc } else { $null }
$corePid = if ($found) { $found.CorePid } else { $null }

# The app's Start-menu shortcut (the one whose arguments have --app=<AppId>), and its icon.
function Find-Launcher {
  $shellApp = New-Object -ComObject Shell.Application
  $pattern = '(^|\s)"?--app=' + [regex]::Escape($AppId) + '"?(\s|$)'
  $dirs = @(
    (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs')
  )
  foreach ($lnk in Get-ChildItem -LiteralPath $dirs -Recurse -Filter *.lnk -ErrorAction SilentlyContinue) {
    try {
      $link = $shellApp.NameSpace($lnk.DirectoryName).ParseName($lnk.Name).GetLink
      if ($link.Arguments -match $pattern) {
        $icon = ''
        $null = $link.GetIconLocation([ref]$icon)
        return [pscustomobject]@{ Path = $lnk.FullName; Target = $link.Path; Icon = $icon }
      }
    } catch {
      # unreadable shortcut - try the next one
    }
  }
  return $null
}

function Get-AppIcon($launcher) {
  Add-Type -AssemblyName System.Drawing
  foreach ($f in @($launcher.Icon, $launcher.Target)) {
    if (-not $f -or -not (Test-Path -LiteralPath $f)) { continue }
    try {
      if ($f -like '*.ico') { return New-Object System.Drawing.Icon $f }
      return [System.Drawing.Icon]::ExtractAssociatedIcon($f)
    } catch {
      # try the next one
    }
  }
  return $null
}

# The dialog's native helpers: DPI awareness (crisp, right-sized text on a scaled display) and the shell's
# stock icons. Call it BEFORE anything touches the UI - Find-Launcher's shell COM object included: once the
# process has made a window, Windows keeps it DPI-unaware and stretches its windows as bitmaps.
function Initialize-Native {
  $script:nativeOk = $false
  try {
    Add-Type -Namespace AlarmsWatchdog -Name Native -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
public struct SHSTOCKICONINFO {
  public uint cbSize; public IntPtr hIcon; public int iSysImageIndex; public int iIcon;
  [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szPath;
}
[DllImport("shell32.dll")] public static extern int SHGetStockIconInfo(uint siid, uint flags, ref SHSTOCKICONINFO info);
[DllImport("user32.dll")] public static extern bool DestroyIcon(IntPtr hIcon);
'@
    $null = [AlarmsWatchdog.Native]::SetProcessDPIAware()
    $script:nativeOk = $true
  } catch {
    # blurry and with the legacy warning sign, but it works
  }
}

# A small dialog: the message, a warning sign, and the given buttons ('Yes','No' or 'OK'). Always on
# top (it pops from the background), with the app's icon. Returns 'yes', 'no' (No, or closed),
# 'timeout' (nobody answered within $timeoutSecs; 0 = no timeout) or 'moot' ($mootWhen, checked every
# $RECHECK_MS while it waits, turned true: the app came back - the question no longer applies).
function Show-Dialog([string]$message, [string[]]$buttons, [int]$timeoutSecs, [scriptblock]$mootWhen = $null) {
  Add-Type -AssemblyName System.Windows.Forms, System.Drawing
  # Sizes in pixels at 100%, scaled to the display (the process is DPI-aware - Initialize-Native - so
  # nothing scales them for us; the font is in points, which already follow the display).
  $scale = [System.Drawing.Graphics]::FromHwnd([IntPtr]::Zero).DpiX / 96
  function px([int]$n) { [int][Math]::Round($n * $scale) }
  # The warning sign: the shell's stock icon (the current, flat one, at the display's size -
  # SystemIcons.Warning is the legacy one, kept as the fallback).
  $warning = $null
  if ($script:nativeOk) {
    try {
      $info = New-Object AlarmsWatchdog.Native+SHSTOCKICONINFO
      $info.cbSize = [System.Runtime.InteropServices.Marshal]::SizeOf($info)
      # SIID_WARNING = 78, SHGSI_ICON = 0x100 (the large size)
      if ([AlarmsWatchdog.Native]::SHGetStockIconInfo(78, 0x100, [ref]$info) -eq 0 -and $info.hIcon -ne [IntPtr]::Zero) {
        $warning = [System.Drawing.Icon]::FromHandle($info.hIcon).ToBitmap()
        $null = [AlarmsWatchdog.Native]::DestroyIcon($info.hIcon)
      }
    } catch {
      # the legacy one below
    }
  }
  if (-not $warning) { $warning = [System.Drawing.SystemIcons]::Warning.ToBitmap() }
  [System.Windows.Forms.Application]::EnableVisualStyles()

  $form = New-Object System.Windows.Forms.Form
  $form.Text = $title
  # Not SystemFonts.MessageBoxFont: it can come back already scaled to the display, then get scaled again.
  $form.Font = New-Object System.Drawing.Font 'Segoe UI', 9
  $form.AutoScaleMode = [System.Windows.Forms.AutoScaleMode]::None
  $form.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedDialog
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen
  $form.TopMost = $true
  $form.ShowInTaskbar = $true
  $form.AutoSize = $true
  $form.AutoSizeMode = [System.Windows.Forms.AutoSizeMode]::GrowAndShrink
  $form.Padding = New-Object System.Windows.Forms.Padding (px 12)
  if ($script:appIcon) { $form.Icon = $script:appIcon }
  else { $form.Icon = [System.Drawing.SystemIcons]::Warning }

  $grid = New-Object System.Windows.Forms.TableLayoutPanel
  $grid.AutoSize = $true
  $grid.ColumnCount = 2
  $grid.RowCount = 2

  $sign = New-Object System.Windows.Forms.PictureBox
  $sign.Image = $warning
  $sign.SizeMode = [System.Windows.Forms.PictureBoxSizeMode]::AutoSize
  $sign.Margin = New-Object System.Windows.Forms.Padding 0, 0, (px 12), 0
  $grid.Controls.Add($sign, 0, 0)

  $label = New-Object System.Windows.Forms.Label
  $label.Text = $message
  $label.AutoSize = $true
  $label.MaximumSize = New-Object System.Drawing.Size (px 440), 0
  $label.Margin = New-Object System.Windows.Forms.Padding 0, (px 4), 0, (px 16)
  $grid.Controls.Add($label, 1, 0)

  $row = New-Object System.Windows.Forms.FlowLayoutPanel
  $row.AutoSize = $true
  $row.FlowDirection = [System.Windows.Forms.FlowDirection]::RightToLeft
  $row.Dock = [System.Windows.Forms.DockStyle]::Fill
  $results = @{
    Yes = [System.Windows.Forms.DialogResult]::Yes
    No  = [System.Windows.Forms.DialogResult]::No
    OK  = [System.Windows.Forms.DialogResult]::OK
  }
  # $buttons are the keys above; the text shown is in the dialogs' language.
  $labels = @{
    Yes = (T 'Yes' 'Oui' 'Ja' 'Sí' 'はい')
    No  = (T 'No' 'Non' 'Nein' 'No' 'いいえ')
    OK  = 'OK'
  }
  # RightToLeft: add the last button first so they read in the given order.
  for ($i = $buttons.Count - 1; $i -ge 0; $i--) {
    $b = New-Object System.Windows.Forms.Button
    $b.Text = $labels[$buttons[$i]]
    $b.DialogResult = $results[$buttons[$i]]
    $b.AutoSize = $true
    $b.MinimumSize = New-Object System.Drawing.Size (px 80), (px 26)
    $row.Controls.Add($b)
    if ($i -eq 0) { $form.AcceptButton = $b }
  }
  $grid.Controls.Add($row, 0, 1)
  $grid.SetColumnSpan($row, 2)
  $form.Controls.Add($grid)

  if ($timeoutSecs -gt 0) {
    $timer = New-Object System.Windows.Forms.Timer
    $timer.Interval = $timeoutSecs * 1000
    $timer.add_Tick({ $form.DialogResult = [System.Windows.Forms.DialogResult]::Abort })
    $timer.Start()
  }
  if ($mootWhen) {
    $recheck = New-Object System.Windows.Forms.Timer
    $recheck.Interval = $RECHECK_MS
    $recheck.add_Tick({
      $recheck.Stop() # one check at a time (a check can take a moment)
      if (& $mootWhen) { $form.DialogResult = [System.Windows.Forms.DialogResult]::Ignore }
      else { $recheck.Start() }
    })
    $recheck.Start()
  }
  # Popped from the background: Windows may refuse it the focus, TopMost keeps it in view anyway.
  $form.add_Shown({ $form.Activate() })
  $result = $form.ShowDialog()
  if ($timeoutSecs -gt 0) { $timer.Stop() }
  if ($mootWhen) { $recheck.Stop() }
  $form.Dispose()
  switch ($result) {
    ([System.Windows.Forms.DialogResult]::Yes) { return 'yes' }
    ([System.Windows.Forms.DialogResult]::OK) { return 'yes' }
    ([System.Windows.Forms.DialogResult]::Abort) { return 'timeout' }
    ([System.Windows.Forms.DialogResult]::Ignore) { return 'moot' }
    default { return 'no' }
  }
}

function Start-App {
  if (-not $script:launcher) {
    $message = T ("Cannot relaunch: no Start-menu shortcut for the app was found.`n`n" +
      'Is Tweakable Alarms installed through Tweakable?') `
      ("Impossible de relancer : aucun raccourci du menu Démarrer n'a été trouvé pour l'application.`n`n" +
      'Tweakable Alarms est-elle installée avec Tweakable ?') `
      ("Die App kann nicht neu gestartet werden: Es wurde keine Startmenü-Verknüpfung für sie gefunden.`n`n" +
      'Ist Tweakable Alarms über Tweakable installiert?') `
      ("No se puede volver a abrir la app: no se encontró ningún acceso directo del menú Inicio para ella.`n`n" +
      '¿Tweakable Alarms está instalada con Tweakable?') `
      ("再起動できません：アプリのスタートメニューのショートカットが見つかりませんでした。`n`n" +
      'Tweakable AlarmsはTweakableでインストールされていますか？')
    $null = Show-Dialog $message @('OK') 0
    return
  }
  # Through Explorer, like a click on the shortcut: the app is then the desktop's child, not this
  # scheduled task's (whose processes Task Scheduler may end with the task).
  Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') -ArgumentList ('"{0}"' -f $script:launcher.Path)
  $null = New-Item -ItemType File -Force -Path $relaunched
}

function Stop-AppThenStart {
  # Stop the app AND its core (a wedged app's core would otherwise keep its single-instance lock):
  # the core's whole tree (the app, its backend), then the app itself in case it was re-parented.
  $appPid = [int]$appProc.ProcessId
  $pids = @($appPid)
  if ($corePid) {
    $core = Get-Process -Id $corePid -ErrorAction SilentlyContinue
    if ($core -and $core.Path -and $core.Path -eq $appProc.ExecutablePath) {
      $pids += $corePid
      $null = & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $corePid /T /F 2>&1
    }
  }
  Stop-Process -Id $appPid -Force -ErrorAction SilentlyContinue
  for ($i = 0; $i -lt 10; $i++) { # up to 5s for the processes to be gone
    if (-not (Get-Process -Id $pids -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 500
  }
  Start-Sleep -Seconds 1
  Start-App
}

function Remove-Watchdog {
  # The app is uninstalled: remove this watchdog (what electron/watchdog.cjs installed).
  $null = & (Join-Path $env:SystemRoot 'System32\schtasks.exe') /Delete /TN "tweakable-app-$AppId-watchdog" /F 2>&1
  Remove-Item -LiteralPath $PSScriptRoot -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $stateDir -Recurse -Force -ErrorAction SilentlyContinue
}

function Lock-Dialog {
  # Don't stack a second dialog beside a manual run's.
  $script:mutex = New-Object System.Threading.Mutex($false, 'Local\tweakable-alarms-watchdog-dialog')
  try {
    if (-not $script:mutex.WaitOne(0)) { exit 0 }
  } catch [System.Threading.AbandonedMutexException] {
    # the previous holder died - the lock is ours now
  }
}

if ($appProc) {
  if (Test-Healthy) {
    # healthy: forget previous No's
    Remove-Item -LiteralPath $declinedDead, $declinedStuck, $relaunched -Force -ErrorAction SilentlyContinue
    exit 0
  }

  # A just-started app may not have written its heartbeats yet (its first launch also builds it):
  # give a young process a pass.
  if ($appProc.CreationDate -and ((Get-Date) - $appProc.CreationDate).TotalSeconds -lt 60) { exit 0 }
  if (Test-JustRelaunched) { exit 0 }

  # Running but not working (a heartbeat is stale or missing).
  if (Test-ThisSession $declinedStuck) { exit 0 }
  Lock-Dialog
  Initialize-Native
  $script:launcher = Find-Launcher
  $script:appIcon = if ($script:launcher) { Get-AppIcon $script:launcher } else { $null }
  $message = T ("Tweakable Alarms is running but NOT responding - alarms may not ring.`n`n" +
    'Kill it and relaunch now?') `
    ("Tweakable Alarms est lancée mais NE RÉPOND PAS - les alarmes risquent de ne pas sonner.`n`n" +
    "Forcer son arrêt et la relancer maintenant ?") `
    ("Tweakable Alarms läuft, REAGIERT aber NICHT - die Wecker klingeln möglicherweise nicht.`n`n" +
    'Jetzt beenden und neu starten?') `
    ("Tweakable Alarms se está ejecutando, pero NO RESPONDE; es posible que las alarmas no suenen.`n`n" +
    '¿Forzar su cierre y volver a abrirla ahora?') `
    ("Tweakable Alarmsは実行中ですが、応答していません。アラームが鳴らない可能性があります。`n`n" +
    '強制終了して今すぐ再起動しますか？')
  # Responding again meanwhile (or gone - the next tick asks the right question): no question left.
  $answer = Show-Dialog $message @('Yes', 'No') $ASK_TIMEOUT_SECS { (Test-Healthy) -or -not (Find-App) }
  switch ($answer) {
    'yes' { Stop-AppThenStart }
    'no' { $null = New-Item -ItemType File -Force -Path $declinedStuck } # once per outage
    default { } # ignored, or moot: ask again next tick if still needed
  }
  exit 0
}

# Not running at all. Quiet when the user exited it (this session), already said No, or we just
# relaunched it (still starting).
if (Test-ThisSession (Join-Path $HeartbeatDir 'exited')) { exit 0 }
if (Test-ThisSession $declinedDead) { exit 0 }
if (Test-JustRelaunched) { exit 0 }
Initialize-Native
$script:launcher = Find-Launcher
if (-not $script:launcher) {
  # No Start-menu shortcut: uninstalled (twice in a row - not a Kit update rewriting its shortcuts).
  if (Test-Path -LiteralPath $launcherGone) { Remove-Watchdog }
  else { $null = New-Item -ItemType File -Force -Path $launcherGone }
  exit 0
}
Remove-Item -LiteralPath $launcherGone -Force -ErrorAction SilentlyContinue
Lock-Dialog
$script:appIcon = if ($script:launcher) { Get-AppIcon $script:launcher } else { $null }
# Finding the shortcut takes a moment: the app may have started meanwhile.
if (Find-App) { exit 0 }
$message = T ("Tweakable Alarms is NOT running - alarms will not ring.`n`n" +
  'Relaunch it now?') `
  ("Tweakable Alarms N'EST PAS lancée - les alarmes ne sonneront pas.`n`n" +
  'La relancer maintenant ?') `
  ("Tweakable Alarms läuft NICHT - die Wecker werden nicht klingeln.`n`n" +
  'Jetzt neu starten?') `
  ("Tweakable Alarms NO se está ejecutando; las alarmas no sonarán.`n`n" +
  '¿Volver a abrirla ahora?') `
  ("Tweakable Alarmsは実行されていません。このままではアラームが鳴りません。`n`n" +
  '今すぐ再起動しますか？')
# Running again meanwhile (relaunched by the user, or a slow start): no question left.
$answer = Show-Dialog $message @('Yes', 'No') $ASK_TIMEOUT_SECS { [bool](Find-App) }
switch ($answer) {
  'yes' { Start-App }
  'no' { $null = New-Item -ItemType File -Force -Path $declinedDead } # once per outage
  default { } # ignored, or moot: ask again next tick if still needed
}
