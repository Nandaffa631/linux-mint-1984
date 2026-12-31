#!/bin/bash
# Who makes the desktop draw frames? Counts for a few seconds with a live wallpaper and with a still picture
# where every redraw began. Works on an empty workspace of its own and puts wallpaper and workspace back.
#   bash scripts/checks/who-redraws.sh [SECONDS, default 6] [--short] [--moving]
# Leave the mouse alone meanwhile: half of the rows move it by themselves, in a circle over empty desktop.
# --short leaves out who asked for the frames, --moving the rows in which the mouse rests.
set -uo pipefail
export LC_ALL=C
SECS=6 LINES_EACH=99 REST=1
for arg in "$@"; do case $arg in --short) LINES_EACH=2 ;; --moving) REST=0 ;; *) SECS=$arg ;; esac; done
JS=$(dirname "$0")/js/who-redraws.js
STATE=${XDG_CONFIG_HOME:-$HOME/.config}/glass-wallpaper/state.json
call() { gdbus call --session --timeout 5 --dest org.Cinnamon --object-path "$1" --method "$2" "${@:3}" 2>/dev/null; }
js() { call /org/Cinnamon org.Cinnamon.Eval "$1" | sed -n "s/^(true, ['\"]\(.*\)['\"])$/\1/p"; }
[ "$(js 1+1)" = 2 ] || { echo "Cinnamon does not answer" >&2; exit 1; }
[ -f "$STATE" ] || { echo "no $STATE: is Glass Wallpaper installed?" >&2; exit 1; }
KEEP=$(mktemp); cp "$STATE" "$KEEP"
show() { printf '%s\n' "$1" > "$STATE.who"; mv "$STATE.who" "$STATE"; call /org/liquidglass/Wallpaper org.liquidglass.Wallpaper.Reload >/dev/null; }
restore() {
    trap - EXIT INT TERM
    js "if (global.lgWho) global.lgWho.stop(); let c = global.lgWhoHome; if (c) { let t = global.get_current_time(); c.home.activate(t); global.workspace_manager.remove_workspace(c.ws, t); delete global.lgWhoHome; } 0" >/dev/null
    show "$(cat "$KEEP")"; rm -f "$KEEP"
}
trap restore EXIT; trap 'exit 130' INT TERM
js "let w = global.workspace_manager, t = global.get_current_time(); let c = global.lgWhoHome = { home: w.get_active_workspace(), ws: w.append_new_workspace(false, t) }; c.ws.activate(t); 0" >/dev/null
PID=$(gdbus call --session --dest org.freedesktop.DBus --object-path / \
    --method org.freedesktop.DBus.GetConnectionUnixProcessID org.Cinnamon 2>/dev/null | tr -dc '0-9 ' | awk '{print $NF}')
PID=${PID#uint32}
ticks() { awk '{sub(/.*\) /, ""); print $12 + $13}' "/proc/$PID/stat" 2>/dev/null || echo 0; }
count() {
    echo "== $1"
    [ "$(js "$(cat "$JS")" | tr -d '"\\')" = on ] || { echo "could not count"; return; }
    [ -z "${2:-}" ] || js "global.lgWho.$2()" >/dev/null
    local before; before=$(ticks); sleep "$SECS"
    awk -v t=$(($(ticks) - before)) -v hz="$(getconf CLK_TCK)" -v s="$SECS" 'BEGIN { printf "%.1f %% of a core\n", 100 * t / hz / s }'
    js "global.lgWho.stop()" | sed 's/^\\*"//; s/\\*"$//' | tr '|' '\n' | head -n $LINES_EACH
}
for id in searchlights iris; do
    show "{\"version\": 1, \"kind\": \"shader\", \"id\": \"$id\", \"paused\": false}"; sleep 3
    [ $REST = 0 ] || count "$id, the mouse rests"
    count "$id, the mouse moves" glide
done
show '{"version": 1, "kind": "static", "id": null, "paused": false}'; sleep 5
[ $REST = 0 ] || count "still picture, the mouse rests"
count "still picture, the mouse moves" glide
