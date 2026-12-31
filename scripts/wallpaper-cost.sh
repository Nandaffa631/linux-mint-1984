#!/bin/bash
# wallpaper-cost.sh: what the live wallpapers cost on this desktop, right now. About a minute; leave the
# mouse alone meanwhile. It works on an empty workspace of its own, changes no setting, and puts your
# wallpaper and workspace back when it ends (also after Ctrl+C).
#   bash scripts/wallpaper-cost.sh [SECONDS per row, default 8]
#
# "glass still": the same scene while the glass shows only the still picture. The difference to the row
# above it is the price of glass that moves with the wallpaper. The last line says that price, and whether
# the glass really kept up: it must be painted at least once for every frame of the scene.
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
frames() {                                 # how many frames the scene has drawn so far
    gdbus call --session --timeout 5 --dest org.Cinnamon --object-path /org/liquidglass/Wallpaper \
        --method org.liquidglass.Wallpaper.Status 2>/dev/null | sed -n 's/.*"frames":\([0-9]*\).*/\1/p'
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
    js "let c = global.lgCost; if (c) { let t = global.get_current_time(); global.stage.disconnect(c.id); if (c.glass) c.glass.disconnect(c.paint); c.hidden.forEach(a => { try { a.show(); } catch (e) {} }); c.home.activate(t); global.workspace_manager.remove_workspace(c.ws, t); delete global.lgCost; } 0" >/dev/null
    cp "$KEEP" "$STATE.cost" && mv "$STATE.cost" "$STATE"
    reload
    rm -f "$KEEP"
}
trap restore EXIT
trap 'exit 130' INT TERM

js "let w = global.workspace_manager, t = global.get_current_time(); let c = global.lgCost = { n: 0, m: 0, at: '', hidden: [], home: w.get_active_workspace(), ws: w.append_new_workspace(false, t) }; c.ws.activate(t); c.id = global.stage.connect('after-paint', () => { c.n++; let at = global.get_pointer().slice(0, 2).join(); if (at !== c.at) { c.at = at; c.m++; } }); 0" >/dev/null

ticks() { awk '{sub(/.*\) /, ""); print $12 + $13}' "/proc/$PID/stat"; }
row() {                                    # row NAME: measure for SECS seconds
    local n0 n1 m0 m1 c0 c1 t0 t1 gpu=0 k=0
    n0=$(js "global.lgCost.n"); m0=$(js "global.lgCost.m"); c0=$(ticks); t0=$(date +%s%N)
    while [ $(( ($(date +%s%N) - t0) / 1000000 )) -lt $((SECS * 1000)) ]; do
        [ -n "$GPU" ] && gpu=$((gpu + $(cat "$GPU"))) && k=$((k + 1))
        sleep 0.2
    done
    c1=$(ticks); t1=$(date +%s%N); n1=$(js "global.lgCost.n"); m1=$(js "global.lgCost.m")
    CPU=$(awk -v c=$((c1 - c0)) -v hz="$(getconf CLK_TCK)" -v ns=$((t1 - t0)) 'BEGIN { print 100 * c / hz / (ns / 1e9) }')
    awk -v name="$1" -v cpu="$CPU" -v ns=$((t1 - t0)) -v n=$((n1 - n0)) -v g=$gpu -v k=$k \
        -v pss="$(awk '/^Pss:/ {print $2}' "/proc/$PID/smaps_rollup")" 'BEGIN {
            f = n / (ns / 1e9)
            each = "-"; if (f > 1) each = sprintf("%.1f ms", cpu * 10 / f)
            busy = "-"; if (k > 0) busy = sprintf("%.0f %%", g / k)
            printf "%-26s %6.1f %% %9.1f %10s %8s %7.0f MB\n", name, cpu, f, each, busy, pss / 1024 }'
    # the eyes and the glass answer the mouse, which costs frames of its own
    [ $((m1 - m0)) -lt 5 ] || echo "    the mouse moved in $((m1 - m0)) frames of that row, so it counts for more than the wallpaper"
}
# glass hide|show: does it show the moving picture? watch|count: how often one of them is painted
glass() {
    js "let c = global.lgCost, M = imports.gi.Meta, C = imports.gi.Clutter, found = []; let walk = (a, d) => { if (a instanceof M.X11BackgroundActor && a !== global.background_actor && a._blurCinnamonGroup) a.get_children().forEach(k => { if (k instanceof C.Clone && k.get_source() && k.get_source().get_parent() === global.background_actor) found.push(k); }); if (d < 40) a.get_children().forEach(k => walk(k, d + 1)); }; switch ('$1') { case 'hide': walk(global.stage, 0); found.forEach(k => k.hide()); c.hidden = found; break; case 'show': c.hidden.forEach(k => k.show()); c.hidden = []; break; case 'watch': walk(global.stage, 0); c.glass = found.find(k => k.mapped) || null; c.painted = 0; if (c.glass) c.paint = c.glass.connect('paint', () => { c.painted++; }); break; case 'count': if (c.glass) c.glass.disconnect(c.paint); c.glass = null; } c.painted || 0"
}

echo "Glass Wallpaper $(sha256sum "$HOME"/.local/share/cinnamon/extensions/glass-wallpaper@liquid-glass/players.js | cut -c1-8), $(date '+%F %H:%M'), $SECS s per row"
printf '%-26s %8s %9s %10s %8s %10s\n' "" "CPU" "frames/s" "per frame" "GPU" "memory"
for id in searchlights iris smoke; do
    scene $id; sleep 2
    if [ $id = searchlights ]; then
        glass watch >/dev/null; drawn=$(frames)
        row "$id"
        drawn=$(($(frames) - drawn)); painted=$(glass count); moving=$CPU
        glass hide >/dev/null; sleep 0.5; row "$id, glass still"; glass show >/dev/null
        price=$(awk -v a="$moving" -v b="$CPU" 'BEGIN { printf "%.1f", a - b }')
    else
        row "$id"
    fi
done
scene; sleep 6; row "still picture"        # last, when everything else has settled
echo "Glass that moves with the searchlights: $price % of a core, painted $painted times for $drawn frames"
