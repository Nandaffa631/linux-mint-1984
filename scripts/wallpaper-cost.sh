#!/bin/bash
# wallpaper-cost.sh: what the live wallpapers cost on this desktop, right now. About a minute; leave the
# mouse alone meanwhile. It works on an empty workspace of its own, changes no setting, and puts your
# wallpaper and workspace back when it ends (also after Ctrl+C).
#   bash scripts/wallpaper-cost.sh [SECONDS per row, default 8]
#
# "glass still": the same scene while the glass keeps its old picture. The difference to the row above it
# is what blurring the moving picture again costs.
set -uo pipefail
export LC_ALL=C
SECS=${1:-8}
STATE=${XDG_CONFIG_HOME:-$HOME/.config}/glass-wallpaper/state.json
GPU=$(ls /sys/class/drm/card*/device/gpu_busy_percent 2>/dev/null | head -1)
KEEP=$(mktemp)

js() {                                     # run a line of JavaScript in Cinnamon and print its answer
    gdbus call --session --timeout 5 --dest org.Cinnamon --object-path /org/Cinnamon \
        --method org.Cinnamon.Eval "$1" 2>/dev/null | sed -n "s/^(true, '\(.*\)')$/\1/p"
}
reload() {
    gdbus call --session --timeout 5 --dest org.Cinnamon --object-path /org/liquidglass/Wallpaper \
        --method org.liquidglass.Wallpaper.Reload >/dev/null 2>&1
}
scene() {                                  # scene ID, or nothing for the still picture
    if [ -n "${1:-}" ]; then printf '{"version": 1, "kind": "shader", "id": "%s", "paused": false}\n' "$1"
    else printf '{"version": 1, "kind": "static", "id": null, "paused": false}\n'; fi > "$STATE.cost"
    mv "$STATE.cost" "$STATE"
    reload
}

PID=$(gdbus call --session --dest org.freedesktop.DBus --object-path / \
    --method org.freedesktop.DBus.GetConnectionUnixProcessID org.Cinnamon 2>/dev/null | tr -dc '0-9 ' | awk '{print $NF}')
[ -n "$PID" ] && [ "$(js 1+1)" = 2 ] || { echo "Cinnamon does not answer" >&2; exit 1; }
[ -f "$STATE" ] || { echo "no $STATE: is Glass Wallpaper installed?" >&2; exit 1; }
PID=${PID#uint32}
cp "$STATE" "$KEEP"

restore() {
    trap - EXIT INT TERM
    js "let c = global.lgCost; if (c) { let t = global.get_current_time(); global.stage.disconnect(c.id); c.hidden.forEach(a => { try { a.show(); } catch (e) {} }); c.home.activate(t); global.workspace_manager.remove_workspace(c.ws, t); delete global.lgCost; } 0" >/dev/null
    cp "$KEEP" "$STATE.cost" && mv "$STATE.cost" "$STATE"
    reload
    rm -f "$KEEP"
}
trap restore EXIT
trap 'exit 130' INT TERM

js "let w = global.workspace_manager, t = global.get_current_time(); let c = global.lgCost = { n: 0, hidden: [], home: w.get_active_workspace(), ws: w.append_new_workspace(false, t) }; c.ws.activate(t); c.id = global.stage.connect('after-paint', () => { c.n++; }); 0" >/dev/null

ticks() { awk '{sub(/.*\) /, ""); print $12 + $13}' "/proc/$PID/stat"; }
row() {                                    # row NAME: measure for SECS seconds
    local n0 n1 c0 c1 t0 t1 gpu=0 k=0
    n0=$(js "global.lgCost.n"); c0=$(ticks); t0=$(date +%s%N)
    while [ $(( ($(date +%s%N) - t0) / 1000000 )) -lt $((SECS * 1000)) ]; do
        [ -n "$GPU" ] && gpu=$((gpu + $(cat "$GPU"))) && k=$((k + 1))
        sleep 0.2
    done
    c1=$(ticks); t1=$(date +%s%N); n1=$(js "global.lgCost.n")
    awk -v name="$1" -v c=$((c1 - c0)) -v hz="$(getconf CLK_TCK)" -v ns=$((t1 - t0)) -v n=$((n1 - n0)) -v g=$gpu -v k=$k \
        -v pss="$(awk '/^Pss:/ {print $2}' "/proc/$PID/smaps_rollup")" 'BEGIN {
            s = ns / 1e9; f = n / s; cpu = 100 * c / hz / s
            each = "-"; if (f > 1) each = sprintf("%.1f ms", cpu * 10 / f)
            busy = "-"; if (k > 0) busy = sprintf("%.0f %%", g / k)
            printf "%-26s %6.1f %% %9.1f %10s %8s %7.0f MB\n", name, cpu, f, each, busy, pss / 1024 }'
}
glass() {                                  # glass hide|show: does it follow the moving picture?
    js "let c = global.lgCost, M = imports.gi.Meta, C = imports.gi.Clutter; if ('$1' === 'show') { c.hidden.forEach(a => a.show()); c.hidden = []; } else { let walk = (a, d) => { if (a instanceof M.X11BackgroundActor && a !== global.background_actor) a.get_children().forEach(k => { if (k instanceof C.Clone && k.get_source() && k.get_source().get_parent() === global.background_actor) { k.hide(); c.hidden.push(k); } }); if (d < 40) a.get_children().forEach(k => walk(k, d + 1)); }; walk(global.stage, 0); } c.hidden.length" >/dev/null
}

echo "Glass Wallpaper $(sha256sum "$HOME"/.local/share/cinnamon/extensions/glass-wallpaper@liquid-glass/players.js | cut -c1-8), $(date '+%F %H:%M'), $SECS s per row"
printf '%-26s %8s %9s %10s %8s %10s\n' "" "CPU" "frames/s" "per frame" "GPU" "memory"
for id in searchlights iris smoke; do
    scene $id; sleep 2; row "$id"
    if [ $id = searchlights ]; then
        glass hide; sleep 0.5; row "$id, glass still"; glass show
    fi
done
scene; sleep 6; row "still picture"        # last, when everything else has settled
