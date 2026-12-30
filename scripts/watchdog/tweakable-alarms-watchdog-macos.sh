#!/bin/bash
# SPDX-License-Identifier: LicenseRef-Tweakable
# Copyright (c) Tweakable - https://tweakable.app/license

#
# Tweakable Alarms watchdog: detects the app NOT RUNNING and also RUNNING BUT NOT WORKING,
# and asks (an osascript dialog) whether to (re)launch it. Meant to be run every minute by its
# per-user LaunchAgent (com.tweakable.app.<id>.watchdog); harmless to run by hand. macOS (twins:
# tweakable-alarms-watchdog.sh on Linux, tweakable-alarms-watchdog.ps1 on Windows). Written
# for the stock /bin/bash 3.2: no mapfile, no timeout(1), no flock, no /proc.
#
# How it knows (all written by the app's main process - electron/alarms.cjs - under
# $TMPDIR/tweakable-alarms/, which survives a logout - see "this login session" below):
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
#   2. The process is there but a heartbeat is older than STALE_SECS -> "running but not
#      responding - kill and relaunch?" (the app AND its core are stopped, then relaunched).
# A relaunch opens the app's own launcher: the wrapper ~/Applications/<App name>.app the Tweakable core
# wrote when the app was installed, whose Contents/MacOS/launch runs the core with --app=<id>. <id> is
# the app's identity in the core (its folder under the core's apps/ folder): ALARMS_APP_ID, which the
# app sets in the LaunchAgent it installs, with the heartbeat folder (ALARMS_HEARTBEAT_DIR).
#
# Behaviour (both dialogs):
#   - Yes            -> (kill if wedged, then) relaunch, then quiet for RELAUNCH_GRACE_SECS while it
#                       starts (after a Kit update its first launch rebuilds it first).
#   - No             -> stay quiet until the app is seen HEALTHY again, or the next login (one
#                       outage = one question).
#   - Ignored 5 min  -> the dialog closes; the next tick asks again (a dead alarm app must not go
#                       unnoticed).
#   - The app is back meanwhile (running again / responding again) -> the dialog closes by itself.
#
# This login session: nothing to check during the first LOGIN_GRACE_SECS after login (the start-at-login
# entry launches the app meanwhile), and a marker (exited, a No) older than the session belongs to an
# earlier one - $TMPDIR is not cleared at logout.
#
# Uninstalled app (its launcher gone, two checks in a row): the watchdog removes itself (its
# LaunchAgent and this script's folder) instead of asking to relaunch an app that is not installed.
#
# The app installs it by itself (electron/watchdog.cjs - Settings > General > Watchdog): this script
# goes to ~/Library/Application Support/tweakable-alarms-watchdog/, as "<App name> watchdog" in the
# app's language (the name macOS shows for the login item), the LaunchAgent to
# ~/Library/LaunchAgents/com.tweakable.app.<id>.watchdog.plist.

set -euo pipefail

app_id="${ALARMS_APP_ID:-tweakable-alarms}"
hb_dir="${ALARMS_HEARTBEAT_DIR:-${TMPDIR:-/tmp}/tweakable-alarms}" # written by the app
hb_dir="${hb_dir%/}"
state_dir="${hb_dir%/*}/tweakable-alarms-watchdog"
declined_dead="$state_dir/declined-dead"   # said No to "not running"
declined_stuck="$state_dir/declined-stuck" # said No to "not responding"
lock_dir="$state_dir/dialog.lock"
launcher_gone="$state_dir/launcher-gone" # no launcher at the previous check
relaunched="$state_dir/relaunched"       # when we last relaunched the app
answer_file="$state_dir/answer"          # the dialog's answer (it runs in the background)
apps_dir="$HOME/Applications"
install_dir="$HOME/Library/Application Support/tweakable-alarms-watchdog" # where the app copies this script
label="com.tweakable.app.${app_id}.watchdog"
STALE_SECS=45 # heartbeats are rewritten every ~5s; 45 shrugs off load spikes
LOGIN_GRACE_SECS=120 # after login, give the start-at-login entry time to launch the app
RELAUNCH_GRACE_SECS=180 # after our relaunch, the app's time to start (and rebuild) before we ask again
RECHECK_SECS=3 # while a dialog waits: how often to look whether the app came back
title="Tweakable Alarms"
# The dialogs follow the computer's language: the first of the user's preferred languages (System
# Settings > General > Language & Region): en, fr, de, es or ja, English for any other.
case "$(defaults read -g AppleLanguages 2>/dev/null | sed -n '2s/[^A-Za-z_-]//gp')" in
  fr*) ui_lang=fr ;;
  de*) ui_lang=de ;;
  es*) ui_lang=es ;;
  ja*) ui_lang=ja ;;
  *) ui_lang=en ;;
esac

# t EN FR DE ES JA: the text in the dialogs' language, as the app's t() (every language is given).
# The texts reach the AppleScript as arguments (dialog below): no quoting needed.
t() {
  case "$ui_lang" in
    fr) printf '%s' "$2" ;;
    de) printf '%s' "$3" ;;
    es) printf '%s' "$4" ;;
    ja) printf '%s' "$5" ;;
    *) printf '%s' "$1" ;;
  esac
}
yes_label="$(t "Yes" "Oui" "Ja" "Sí" "はい")"
no_label="$(t "No" "Non" "Nein" "No" "いいえ")"

mkdir -p "$state_dir"
now="$(date +%s)"

# The launchd log (StandardErrorPath, in the install folder): keep it small.
log="$install_dir/watchdog.log"
if [[ -f "$log" ]] && (( $(stat -f %z "$log") > 65536 )); then : > "$log"; fi

secs() { # ps's elapsed time ([[dd-]hh:]mm:ss) -> seconds
  local t="$1" d=0 h=0 m=0 s=0
  if [[ "$t" == *-* ]]; then d="${t%%-*}"; t="${t#*-}"; fi
  IFS=: read -r a b c <<< "$t"
  if [[ -n "${c:-}" ]]; then h="$a"; m="$b"; s="$c"; else m="$a"; s="${b:-0}"; fi
  echo $(( 10#$d * 86400 + 10#$h * 3600 + 10#$m * 60 + 10#$s ))
}

age_of() { # $1 = pid -> its age in seconds, or empty
  local t
  t="$(ps -o etime= -p "$1" 2>/dev/null | tr -d ' ' || true)"
  [[ -n "$t" ]] && secs "$t"
}

# The login session's start = when this user's Dock started (it runs once per GUI login; loginwindow
# already runs before the login).
session_age=""
dock="$(pgrep -u "$(id -u)" -x Dock 2>/dev/null | head -1 || true)"
[[ -n "$dock" ]] && session_age="$(age_of "$dock" || true)"
if [[ "$session_age" =~ ^[0-9]+$ ]] && (( session_age < LOGIN_GRACE_SECS )); then exit 0; fi
session_start=0
[[ "$session_age" =~ ^[0-9]+$ ]] && session_start=$(( now - session_age ))

this_session() { # $1 = file; true if it exists and was written during this login session
  [[ -e "$1" ]] || return 1
  (( $(stat -f %m "$1") >= session_start )) && return 0
  rm -f "$1" 2>/dev/null || true # an earlier session's
  return 1
}

# The app's launcher (sorted by name; the core keeps one per app and Kit major).
launcher=""
for b in "$apps_dir"/*.app; do
  f="$b/Contents/MacOS/launch"
  [[ -f "$f" ]] || continue
  if grep -qE -- "--app=${app_id}([[:space:]\"']|$)" "$f" 2>/dev/null; then launcher="$b"; fi
done
icon=""
[[ -n "$launcher" && -f "$launcher/Contents/Resources/icon.icns" ]] && icon="$launcher/Contents/Resources/icon.icns"

fresh() { # $1 = heartbeat file; fresh if it exists and is recent enough (also re-checked while a
  # dialog waits: the time now)
  local ts
  ts="$(cat "$1" 2>/dev/null)" || return 1
  [[ "$ts" =~ ^[0-9]+$ ]] || return 1
  (( $(date +%s) - ts < STALE_SECS ))
}

healthy() { # both heartbeats fresh: the app runs and works
  fresh "$hb_dir/heartbeat-fire" && fresh "$hb_dir/heartbeat-main"
}

# Sets app_pid if the app's process is alive (and really is this app: the pid file's code folder is
# on its command line), else empty. Also sets core_pid: the pid file's core pid, when it still is the
# app's PARENT (the core spawned it; a reused pid is not). Not by program name: the core starts the
# app from the app's own bundle, so the two run different executables.
find_app() {
  app_pid=""
  core_pid=""
  [[ -r "$hb_dir/pid" ]] || return 0
  local pid cpid dist cmd
  { IFS= read -r pid || true; IFS= read -r cpid || true; IFS= read -r dist || true; } < "$hb_dir/pid"
  pid="${pid:-}"; cpid="${cpid:-}"; dist="${dist:-}"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    cmd="$(ps -ww -o command= -p "$pid" 2>/dev/null || true)"
    if [[ -z "$dist" || "$cmd" == *"$dist"* ]]; then
      app_pid="$pid"
      if [[ "$cpid" =~ ^[0-9]+$ ]] && kill -0 "$cpid" 2>/dev/null &&
        [[ "$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')" == "$cpid" ]]; then
        core_pid="$cpid"
      fi
    fi
  fi
}

running_again() { # the "not running" question no longer applies
  find_app
  [[ -n "$app_pid" ]]
}

responding_again() { # the "not responding" question no longer applies (or the app is gone - the
  # next tick asks the right question)
  local pid="$app_pid" core="$core_pid"
  healthy && return 0
  find_app
  local gone=0
  [[ -z "$app_pid" ]] && gone=1
  app_pid="$pid" core_pid="$core"
  (( gone ))
}

just_relaunched() { # we relaunched the app moments ago: it is still starting (or rebuilding)
  [[ -e "$relaunched" ]] || return 1
  (( $(date +%s) - $(stat -f %m "$relaunched") < RELAUNCH_GRACE_SECS ))
}

find_app

dialog() { # $1 = kind (ask|error), $2 = message; prints Yes / No / gave-up (ask) in any language
  osascript - "$1" "$2" "$title" "$icon" "$yes_label" "$no_label" <<'EOF' 2>>"$log" # a failure: in watchdog.log
on run argv
  set {dlgKind, dlgText, dlgTitle, dlgIcon, yesLabel, noLabel} to argv
  if dlgKind is "error" then
    set btns to {"OK"}
  else
    set btns to {noLabel, yesLabel}
  end if
  activate
  set r to missing value
  if dlgIcon is not "" then
    try -- the app's own icon; the stock caution icon if it cannot be read
      set r to display dialog dlgText with title dlgTitle buttons btns default button (last item of btns) with icon (POSIX file dlgIcon) giving up after 300
    end try
  end if
  if r is missing value then set r to display dialog dlgText with title dlgTitle buttons btns default button (last item of btns) with icon caution giving up after 300
  if gave up of r then return "gave-up"
  if button returned of r is yesLabel then return "Yes"
  if button returned of r is noLabel then return "No"
  return button returned of r
end run
EOF
}

relaunch() {
  if [[ -z "$launcher" ]]; then
    msg="$(t "Cannot relaunch: no launcher for the app was found in ${apps_dir}.
Is Tweakable Alarms installed through Tweakable?" \
      "Impossible de relancer : aucun lanceur de l'application n'a été trouvé dans ${apps_dir}.
Tweakable Alarms est-elle installée avec Tweakable ?" \
      "Die App kann nicht neu gestartet werden: In ${apps_dir} wurde kein Starter für sie gefunden.
Ist Tweakable Alarms über Tweakable installiert?" \
      "No se puede volver a abrir la app: no se encontró ningún lanzador para ella en ${apps_dir}.
¿Tweakable Alarms está instalada con Tweakable?" \
      "再起動できません：${apps_dir}にアプリのランチャーが見つかりませんでした。
Tweakable AlarmsはTweakableでインストールされていますか？")"
    dialog error "$msg" >/dev/null || true
    return
  fi
  # Through LaunchServices, as if the user opened it: the app is not a child of this job.
  open "$launcher" >/dev/null 2>&1 || true
  touch "$relaunched"
}

kill_then_relaunch() {
  # Stop the app AND its core (a wedged app's core would otherwise keep its single-instance lock).
  local pids="$app_pid${core_pid:+ $core_pid}"
  # shellcheck disable=SC2086 # word splitting wanted: the pid list
  kill $pids 2>/dev/null || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do # up to 5s of grace for a clean exit
    # shellcheck disable=SC2086
    kill -0 $pids 2>/dev/null || break
    sleep 0.5
  done
  # A stopped (SIGSTOP) process ignores SIGTERM until it runs again: SIGKILL does it.
  # shellcheck disable=SC2086
  kill -9 $pids 2>/dev/null || true
  sleep 1
  relaunch
}

ask() { # $1 = message, $2 = the check that makes the question moot (the app came back); prints Yes /
  # No / gave-up like `dialog ask`, or moot (the dialog is closed: its osascript is ended)
  rm -f "$answer_file"
  dialog ask "$1" > "$answer_file" &
  local dlg=$!
  while kill -0 "$dlg" 2>/dev/null; do
    sleep "$RECHECK_SECS"
    if kill -0 "$dlg" 2>/dev/null && "$2"; then
      pkill -TERM -P "$dlg" 2>/dev/null || true
      kill "$dlg" 2>/dev/null || true
      wait "$dlg" 2>/dev/null || true
      echo moot
      return 0
    fi
  done
  wait "$dlg" 2>/dev/null || true
  cat "$answer_file" 2>/dev/null || true
}

dialog_guard() { # don't stack a second dialog beside a manual run's (launchd never runs two at once)
  if ! mkdir "$lock_dir" 2>/dev/null; then
    local holder
    holder="$(cat "$lock_dir/pid" 2>/dev/null || true)"
    if [[ "$holder" =~ ^[0-9]+$ ]] && kill -0 "$holder" 2>/dev/null; then exit 0; fi
    rm -rf "$lock_dir" # the previous holder died - the lock is ours now
    mkdir "$lock_dir" 2>/dev/null || exit 0
  fi
  echo $$ > "$lock_dir/pid"
  trap 'rm -rf "$lock_dir"' EXIT
}

if [[ -n "$app_pid" ]]; then
  if healthy; then
    rm -f "$declined_dead" "$declined_stuck" "$relaunched" # healthy: forget previous No's
    exit 0
  fi

  # A just-started app may not have written its heartbeats yet (its first launch also builds it):
  # give a young process a pass.
  age="$(age_of "$app_pid" || true)"
  if [[ "${age:-}" =~ ^[0-9]+$ ]] && (( age < 60 )); then
    exit 0
  fi
  just_relaunched && exit 0

  # Running but not working (a heartbeat is stale or missing).
  this_session "$declined_stuck" && exit 0
  dialog_guard
  msg="$(t "Tweakable Alarms is running but NOT responding - alarms may not ring.

Kill it and relaunch now?" "Tweakable Alarms est lancée mais NE RÉPOND PAS - les alarmes risquent de ne pas sonner.

Forcer son arrêt et la relancer maintenant ?" "Tweakable Alarms läuft, REAGIERT aber NICHT - die Wecker klingeln möglicherweise nicht.

Jetzt beenden und neu starten?" "Tweakable Alarms se está ejecutando, pero NO RESPONDE; es posible que las alarmas no suenen.

¿Forzar su cierre y volver a abrirla ahora?" "Tweakable Alarmsは実行中ですが、応答していません。アラームが鳴らない可能性があります。

強制終了して今すぐ再起動しますか？")"
  answer="$(ask "$msg" responding_again || true)"
  case "$answer" in
    Yes) kill_then_relaunch ;;
    No) touch "$declined_stuck" ;; # explicit No: once per outage
    *) : ;;                        # ignored/timeout/failure/moot: ask again next tick if needed
  esac
  exit 0
fi

# Not running at all. Quiet when the user exited it (this session), already said No, or we just
# relaunched it (still starting).
this_session "$hb_dir/exited" && exit 0
this_session "$declined_dead" && exit 0
just_relaunched && exit 0
if [[ -z "$launcher" ]]; then
  # No launcher: uninstalled (twice in a row - not a Kit update rewriting its launchers).
  # Remove this watchdog (what electron/watchdog.cjs installed); unloading the LaunchAgent stops this
  # very run, so it comes last.
  if [[ -e "$launcher_gone" ]]; then
    rm -f "$HOME/Library/LaunchAgents/$label.plist"
    rm -rf "$state_dir" "$install_dir"
    launchctl bootout "gui/$(id -u)/$label" >/dev/null 2>&1 || true
  else
    touch "$launcher_gone"
  fi
  exit 0
fi
rm -f "$launcher_gone"
dialog_guard
msg="$(t "Tweakable Alarms is NOT running - alarms will not ring.

Relaunch it now?" "Tweakable Alarms N'EST PAS lancée - les alarmes ne sonneront pas.

La relancer maintenant ?" "Tweakable Alarms läuft NICHT - die Wecker werden nicht klingeln.

Jetzt neu starten?" "Tweakable Alarms NO se está ejecutando; las alarmas no sonarán.

¿Volver a abrirla ahora?" "Tweakable Alarmsは実行されていません。このままではアラームが鳴りません。

今すぐ再起動しますか？")"
answer="$(ask "$msg" running_again || true)"
case "$answer" in
  Yes) relaunch ;;
  No) touch "$declined_dead" ;; # explicit No: once per outage
  *) : ;;                       # ignored/timeout/failure/moot: ask again next tick if needed
esac
