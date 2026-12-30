#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Tweakable
# Copyright (c) Tweakable - https://tweakable.app/license

#
# Tweakable Alarms watchdog: detects the app NOT RUNNING and also RUNNING BUT NOT WORKING,
# and asks (kdialog) whether to (re)launch it. Meant to be run every minute by the systemd user
# timer (tweakable-alarms-watchdog.timer); harmless to run by hand. Linux (twins:
# tweakable-alarms-watchdog-macos.sh on macOS, tweakable-alarms-watchdog.ps1 on Windows).
#
# How it knows (all written by the app's main process - electron/alarms.cjs - under
# $XDG_RUNTIME_DIR/tweakable-alarms/, which is cleared at logout):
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
# A relaunch runs the app's own Start-menu launcher: the .desktop entry the Tweakable core wrote,
# ~/.local/share/applications/tweakable-app-<id>-<major>.desktop, whose Exec has --app=<id>. <id> is
# the app's identity in the core (its folder under the core's apps/ folder): ALARMS_APP_ID, which the
# app sets in the service unit it installs ("tweakable-alarms" when unset - the app installed as itself).
#
# Behaviour (both dialogs):
#   - Yes            -> (kill if wedged, then) relaunch, then quiet for RELAUNCH_GRACE_SECS while it
#                       starts (after a Kit update its first launch rebuilds it first).
#   - No             -> stay quiet until the app is seen HEALTHY again (one outage = one question).
#   - Ignored 5 min  -> the dialog closes; the next tick asks again (a dead alarm app must not go
#                       unnoticed).
#   - The app is back meanwhile (running again / responding again) -> the dialog closes by itself.
#
# Uninstalled app (its Start-menu entry gone, two checks in a row): the watchdog removes itself (its
# timer, units and this script) instead of asking to relaunch an app that is not installed.
#
# The app installs it by itself (electron/watchdog.cjs - Settings > General > Watchdog): this script
# goes to ~/.local/bin/, the .service + .timer to ~/.config/systemd/user/.

set -euo pipefail

app_id="${ALARMS_APP_ID:-tweakable-alarms}"
hb_dir="${XDG_RUNTIME_DIR:-/tmp}/tweakable-alarms" # written by the app
state_dir="${XDG_RUNTIME_DIR:-/tmp}/tweakable-alarms-watchdog"
declined_dead="$state_dir/declined-dead"   # said No to "not running"
declined_stuck="$state_dir/declined-stuck" # said No to "not responding"
lock_file="$state_dir/dialog.lock"
launcher_gone="$state_dir/launcher-gone" # no Start-menu entry at the previous check
relaunched="$state_dir/relaunched"       # when we last relaunched the app
apps_dir="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
STALE_SECS=45 # heartbeats are rewritten every ~5s; 45 shrugs off load spikes
RELAUNCH_GRACE_SECS=180 # after our relaunch, the app's time to start (and rebuild) before we ask again
RECHECK_SECS=3 # while a dialog waits: how often to look whether the app came back
title="Tweakable Alarms"
# The dialogs follow the computer's language (LANGUAGE, LC_ALL, LC_MESSAGES, LANG: the first one set,
# the order gettext reads them in): en, fr, de, es or ja, English for any other.
case "${LANGUAGE:-${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}}" in
  fr*) ui_lang=fr ;;
  de*) ui_lang=de ;;
  es*) ui_lang=es ;;
  ja*) ui_lang=ja ;;
  *) ui_lang=en ;;
esac

# t EN FR DE ES JA: the text in the dialogs' language, as the app's t() (every language is given).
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

# systemd user units don't always inherit the session's display variables; default to the usual
# first display of each kind.
export DISPLAY="${DISPLAY:-:0}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-wayland-0}"

# The app's Start-menu launcher (the highest Kit major when several are installed).
launcher="$(grep -lE -- "^Exec=.*--app=${app_id}([[:space:]]|$)" "$apps_dir"/tweakable-app-*.desktop 2>/dev/null | sort -V | tail -1 || true)"
icon="$(sed -n 's/^Icon=//p' "$launcher" 2>/dev/null | head -1 || true)"
icon="${icon:-alarm}"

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

find_app() { # sets app_pid if the app's process is alive (and really is this app: the pid file's
  # code folder is on its command line), else empty; also sets core_pid
  app_pid=""
  core_pid=""
  [[ -r "$hb_dir/pid" ]] || return 0
  local lines pid dist cmd
  mapfile -t lines < "$hb_dir/pid"
  pid="${lines[0]:-}"
  dist="${lines[2]:-}"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
    if [[ -z "$dist" || "$cmd" == *"$dist"* ]]; then
      app_pid="$pid"
      core_pid="${lines[1]:-}"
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
  (( $(date +%s) - $(stat -c %Y "$relaunched") < RELAUNCH_GRACE_SECS ))
}

find_app

relaunch() {
  if [[ -z "$launcher" ]]; then
    msg="$(t "Cannot relaunch: no Start-menu entry for the app was found in ${apps_dir}.
Is Tweakable Alarms installed through Tweakable?" \
      "Impossible de relancer : aucune entrée de menu pour l'application n'a été trouvée dans ${apps_dir}.
Tweakable Alarms est-elle installée avec Tweakable ?" \
      "Die App kann nicht neu gestartet werden: In ${apps_dir} wurde kein Startmenü-Eintrag für sie gefunden.
Ist Tweakable Alarms über Tweakable installiert?" \
      "No se puede volver a abrir la app: no se encontró ninguna entrada del menú de inicio para ella en ${apps_dir}.
¿Tweakable Alarms está instalada con Tweakable?" \
      "再起動できません：${apps_dir}にアプリのスタートメニューの項目が見つかりませんでした。
Tweakable AlarmsはTweakableでインストールされていますか？")"
    kdialog --icon "$icon" --title "$title" --error "$msg" 2>/dev/null || true
    return
  fi
  # The launcher's command line, without the desktop field codes (%U, %F, ...).
  local exec
  exec="$(sed -n 's/^Exec=//p' "$launcher" | head -1 | sed -E 's/[[:space:]]+%[a-zA-Z]//g')"
  # Detach into its own transient unit: launched as a plain child of this oneshot service, the app
  # would be killed when the service's cgroup is cleaned up right after the script exits.
  if ! systemd-run --user --collect /bin/sh -c "exec $exec" >/dev/null 2>&1; then
    setsid nohup /bin/sh -c "exec $exec" >/dev/null 2>&1 & # manual-run fallback
  fi
  touch "$relaunched"
}

kill_then_relaunch() {
  # Stop the app AND its core (a wedged app's core would otherwise keep its single-instance lock).
  local pids=("$app_pid")
  [[ "$core_pid" =~ ^[0-9]+$ ]] && pids+=("$core_pid")
  kill "${pids[@]}" 2>/dev/null || true
  for _ in {1..10}; do # up to 5s of grace for a clean exit
    kill -0 "${pids[@]}" 2>/dev/null || break
    sleep 0.5
  done
  kill -9 "${pids[@]}" 2>/dev/null || true
  sleep 1
  relaunch
}

ask() { # $1 = message, $2 = the check that makes the question moot (the app came back);
  # kdialog --warningyesno: 0 = Yes, 1 = No; timeout(1) turns an ignored dialog into 124 after
  # 5 min; 125 = moot (the dialog is closed: timeout passes our TERM on to kdialog).
  timeout --foreground 300 kdialog --icon "$icon" --title "$title" --warningyesno "$1" \
    --yes-label "$yes_label" --no-label "$no_label" &
  local dlg=$! rc=0
  while kill -0 "$dlg" 2>/dev/null; do
    sleep "$RECHECK_SECS"
    if kill -0 "$dlg" 2>/dev/null && "$2"; then
      kill "$dlg" 2>/dev/null || true
      wait "$dlg" 2>/dev/null || true
      return 125
    fi
  done
  wait "$dlg" || rc=$?
  return "$rc"
}

notify_fallback() { # no kdialog (non-KDE box): a persistent notification, once
  msg="$(t "Alarms will not ring. Relaunch it." "Les alarmes ne sonneront pas. Relancez l'application." \
    "Die Wecker werden nicht klingeln. Starte die App neu." "Las alarmas no sonarán. Vuelve a abrir la app." \
    "このままではアラームが鳴りません。アプリを再起動してください。")"
  notify-send -u critical -a "$title" "$1" "$msg" 2>/dev/null || true
}

dialog_guard() { # don't stack a second dialog beside a manual run's
  exec 9>"$lock_file"
  flock -n 9 || exit 0
}

if [[ -n "$app_pid" ]]; then
  if healthy; then
    rm -f "$declined_dead" "$declined_stuck" "$relaunched" # healthy: forget previous No's
    exit 0
  fi

  # A just-started app may not have written its heartbeats yet (its first launch also builds it):
  # give a young process a pass.
  age="$(ps -o etimes= -p "$app_pid" 2>/dev/null | tr -d ' ' || true)"
  if [[ "${age:-}" =~ ^[0-9]+$ ]] && (( age < 60 )); then
    exit 0
  fi
  just_relaunched && exit 0

  # Running but not working (a heartbeat is stale or missing).
  [[ -e "$declined_stuck" ]] && exit 0
  dialog_guard
  if command -v kdialog >/dev/null 2>&1; then
    rc=0
    msg="$(t "Tweakable Alarms is running but NOT responding - alarms may not ring.

Kill it and relaunch now?" "Tweakable Alarms est lancée mais NE RÉPOND PAS - les alarmes risquent de ne pas sonner.

Forcer son arrêt et la relancer maintenant ?" "Tweakable Alarms läuft, REAGIERT aber NICHT - die Wecker klingeln möglicherweise nicht.

Jetzt beenden und neu starten?" "Tweakable Alarms se está ejecutando, pero NO RESPONDE; es posible que las alarmas no suenen.

¿Forzar su cierre y volver a abrirla ahora?" "Tweakable Alarmsは実行中ですが、応答していません。アラームが鳴らない可能性があります。

強制終了して今すぐ再起動しますか？")"
    ask "$msg" responding_again || rc=$?
    case "$rc" in
      0) kill_then_relaunch ;;
      1) touch "$declined_stuck" ;; # explicit No: once per outage
      *) : ;;                      # ignored/timeout/failure/moot: ask again next tick if needed
    esac
  else
    msg="$(t "Tweakable Alarms is running but not responding" "Tweakable Alarms est lancée mais ne répond pas" \
      "Tweakable Alarms läuft, reagiert aber nicht" "Tweakable Alarms se está ejecutando, pero no responde" \
      "Tweakable Alarmsは実行中ですが、応答していません")"
    notify_fallback "$msg"
    touch "$declined_stuck"
  fi
  exit 0
fi

# Not running at all. Quiet when the user exited it, already said No, or we just relaunched it
# (still starting).
[[ -e "$hb_dir/exited" ]] && exit 0
[[ -e "$declined_dead" ]] && exit 0
just_relaunched && exit 0
if [[ -z "$launcher" ]]; then
  # No Start-menu entry: uninstalled (twice in a row - not a Kit update rewriting its entries).
  # Remove this watchdog (what electron/watchdog.cjs installed).
  if [[ -e "$launcher_gone" ]]; then
    unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    systemctl --user disable --now tweakable-alarms-watchdog.timer >/dev/null 2>&1 || true
    rm -f "$unit_dir/tweakable-alarms-watchdog.service" "$unit_dir/tweakable-alarms-watchdog.timer"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    rm -rf "$state_dir"
    rm -f "$0"
  else
    touch "$launcher_gone"
  fi
  exit 0
fi
rm -f "$launcher_gone"
dialog_guard
if command -v kdialog >/dev/null 2>&1; then
  rc=0
  msg="$(t "Tweakable Alarms is NOT running - alarms will not ring.

Relaunch it now?" "Tweakable Alarms N'EST PAS lancée - les alarmes ne sonneront pas.

La relancer maintenant ?" "Tweakable Alarms läuft NICHT - die Wecker werden nicht klingeln.

Jetzt neu starten?" "Tweakable Alarms NO se está ejecutando; las alarmas no sonarán.

¿Volver a abrirla ahora?" "Tweakable Alarmsは実行されていません。このままではアラームが鳴りません。

今すぐ再起動しますか？")"
  ask "$msg" running_again || rc=$?
  case "$rc" in
    0) relaunch ;;
    1) touch "$declined_dead" ;; # explicit No: once per outage
    *) : ;;                     # ignored/timeout/failure/moot: ask again next tick if needed
  esac
else
  msg="$(t "Tweakable Alarms is not running" "Tweakable Alarms n'est pas lancée" "Tweakable Alarms läuft nicht" \
    "Tweakable Alarms no se está ejecutando" "Tweakable Alarmsは実行されていません")"
  notify_fallback "$msg"
  touch "$declined_dead"
fi
