#!/bin/bash
# bash tests/session_wallpaper.sh [KEEP_DIR]
# The live wallpapers in a private Cinnamon inside a Xephyr window: its own home, settings and bus. Your
# desktop is only read. About a minute; a window appears and closes by itself. Pictures and logs go to
# KEEP_DIR (default: a new folder in /tmp, which it names at the end).
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
KEEP=${1:-$(mktemp -d /tmp/glass-wallpaper-test.XXXXXX)}
mkdir -p "$KEEP"
KEEP=$(cd "$KEEP" && pwd)
export LC_ALL=C.UTF-8

if [ "${GLASS_NESTED:-}" = "" ]; then      # ---- outside: start everything, and sweep it up again ----
    : "${DISPLAY:?needs a running X session}"
    for tool in Xephyr cinnamon dbus-run-session gsettings ffmpeg xdpyinfo; do
        command -v $tool >/dev/null || { echo "missing: $tool"; exit 1; }
    done
    T=$(mktemp -d)
    TOKEN=glass-nested-$$-$RANDOM
    sweep() {                              # every process that inherited our mark, wherever it went
        trap - EXIT INT TERM
        local sig p
        for sig in TERM KILL; do
            for p in /proc/[0-9]*; do
                [ "${p#/proc/}" != $$ ] && [ -O "$p" ] || continue
                { tr '\0' '\n' < "$p/environ"; } 2>/dev/null | grep -qx "GLASS_NESTED=$TOKEN" \
                    && kill -$sig "${p#/proc/}" 2>/dev/null
            done
            sleep 1
        done
        rm -rf -- "${T:?}"
    }
    trap sweep EXIT
    trap 'exit 130' INT TERM
    n=90; while [ -e /tmp/.X11-unix/X$n ] || [ -e /tmp/.X$n-lock ]; do n=$((n + 1)); done

    EXT=.local/share/cinnamon/extensions
    mkdir -p "$T"/{run,.config/cinnamon,.config/glass-wallpaper} "$T/$EXT" "$T/.local/bin"
    chmod 700 "$T/run"
    cp -r "$REPO/extensions/glass-wallpaper@liquid-glass" "$T/$EXT/"
    cp "$REPO"/scripts/glass-wallpaper{,-feed} "$T/.local/bin/"
    chmod 755 "$T"/.local/bin/*
    [ -d "$HOME/$EXT/BlurCinnamon@klangman" ] && cp -r "$HOME/$EXT/BlurCinnamon@klangman" "$T/$EXT/"
    [ -d "$HOME/.config/cinnamon/spices" ] && cp -r "$HOME/.config/cinnamon/spices" "$T/.config/cinnamon/"
    echo '{"version": 1, "kind": "static", "id": null, "paused": false}' > "$T/.config/glass-wallpaper/state.json"

    GLASS_NESTED=$TOKEN Xephyr :$n -screen 1366x768 -nolisten tcp -title "Glass Wallpaper test" >"$KEEP/xephyr.log" 2>&1 &
    for _ in $(seq 50); do DISPLAY=:$n xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
    # no XDG_* or session variables of the real desktop may reach the private one
    env -i PATH="$PATH" HOME="$T" USER="${USER:-user}" LANG="${LANG:-C.UTF-8}" DISPLAY=:$n XDG_RUNTIME_DIR="$T/run" \
        XDG_CURRENT_DESKTOP=X-Cinnamon XDG_SESSION_TYPE=x11 GSETTINGS_BACKEND=keyfile LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 \
        GIO_USE_VFS=local GLASS_NESTED=$TOKEN \
        timeout 150 dbus-run-session -- bash "$REPO/tests/session_wallpaper.sh" "$KEEP" 2>"$KEEP/bus.log" | tee "$KEEP/result.txt"
    code=${PIPESTATUS[0]}
    echo "pictures and logs: $KEEP"
    exit $code
fi

# ---- inside: a home of its own, a bus of its own ------------------------------------------------------
PASS=0 FAIL=0
check() {                                  # check "what" GOT WANTED
    if [ "$2" = "$3" ]; then PASS=$((PASS + 1)); echo "ok    $1"
    else FAIL=$((FAIL + 1)); echo "FAIL  $1: $2, wanted $3"; fi
}
js() {
    gdbus call --session --timeout 10 --dest org.Cinnamon --object-path /org/Cinnamon \
        --method org.Cinnamon.Eval "$1" 2>/dev/null | sed -n "s/^(true, '\(.*\)')$/\1/p"
}
wall() { gdbus call --session --timeout 10 --dest org.Cinnamon --object-path /org/liquidglass/Wallpaper --method "org.liquidglass.Wallpaper.$1" 2>/dev/null; }
status() { wall Status | sed "s/^('//; s/',)$//" | python3 -c 'import json, sys; v = json.load(sys.stdin).get(sys.argv[1]); print(json.dumps(v) if not isinstance(v, str) else v)' "$1" 2>/dev/null; }
choose() {
    printf '{"version": 1, "kind": "%s", "id": "%s", "paused": false}\n' "$1" "$2" > "$HOME/.config/glass-wallpaper/new"
    mv "$HOME/.config/glass-wallpaper/new" "$HOME/.config/glass-wallpaper/state.json"
    wall Reload >/dev/null
}
# Muffin may choose another of Xephyr's sizes than the one asked for
photo() { ffmpeg -loglevel error -y -f x11grab -video_size "$(xdpyinfo | awk '/dimensions:/ {print $2}')" -i "$DISPLAY" -frames:v 1 "$KEEP/$1.png" </dev/null; }

gsettings set org.cinnamon enabled-extensions "['BlurCinnamon@klangman', 'glass-wallpaper@liquid-glass']"
gsettings set org.cinnamon.desktop.background picture-uri "file:///usr/share/backgrounds/linuxmint/default_background.jpg"
gsettings set org.cinnamon.desktop.interface enable-animations true
cinnamon >"$KEEP/cinnamon.log" 2>&1 &
SHELL_PID=$!
for _ in $(seq 80); do [ "$(js 1+1)" = 2 ] && break; sleep 0.5; done
check "the private Cinnamon runs" "$(js 1+1)" 2
sleep 4
check "a still picture: nothing of ours is drawn" "$(status showing)" null

for id in searchlights iris smoke; do
    choose shader $id; sleep 2.5
    check "$id plays" "$(status playing)" true
    check "$id has no error" "$(status error)" null
    a=$(status frames); sleep 3; b=$(status frames)
    echo "      $id: $(( (${b:-0} - ${a:-0}) / 3 )) frames a second (software rendering), $(status clones) backgrounds show it"
    check "$id moves" "$([ "${b:-0}" -gt "${a:-0}" ] && echo yes)" yes
    photo $id
done

window() {                                 # window maximize|fullscreen|half: a plain GTK window for a few seconds
    timeout 5 python3 - "$1" <<'P' >/dev/null 2>&1 &
import sys, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk
w = Gtk.Window(title='cover')
w.set_default_size(400, 300)
w.show_all()
if sys.argv[1] in ('maximize', 'fullscreen'): getattr(w, sys.argv[1])()
Gtk.main()
P
    sleep 2.5
}
window half;       check "an ordinary window: it plays on" "$(status playing)" true; wait $!
window maximize;   check "a maximised window: it stands still" "$(status playing)" false
js "global.workspace_manager.show_desktop(global.get_current_time()); 0" >/dev/null; sleep 1
check "show desktop: it plays again" "$(status playing)" true; wait $!; sleep 1
window fullscreen; check "full screen: it stands still" "$(status playing)" false
a=$(status frames); sleep 1; check "and draws nothing" "$(status frames)" "$a"; wait $!; sleep 1
check "the window is gone: it plays on" "$(status playing)" true

choose static ""; sleep 3
check "back to the still picture" "$(status showing)" null
check "no background keeps a clone" "$(status clones)" 0
photo still
check "no errors of ours in the log" "$(grep -ci 'glass-wallpaper.*\(error\|exception\)\|JS ERROR.*glass-wallpaper\|glass-wallpaper frame' "$KEEP/cinnamon.log")" 0
kill $SHELL_PID 2>/dev/null
echo "$PASS passed, $FAIL failed"
[ $FAIL = 0 ]
