#!/bin/bash
# How smoothly the desktop moves, on the real screen: frames per second, late frames and paint times of
# the dock, a notification and a window. About 35 s; leave mouse and keyboard alone meanwhile. It works on
# an empty workspace of its own and puts pointer, windows, notification and workspace back (also after
# Ctrl+C). It runs on older installed versions too, so two runs can be compared.
#   bash scripts/checks/motion-cost.sh
cd "$(dirname "$0")/../.." || exit 1
ev() { gdbus call --session --timeout 5 --dest org.Cinnamon --object-path /org/Cinnamon --method org.Cinnamon.Eval "$1"; }
stop() {                                   # does nothing once the run is over
    trap - EXIT INT TERM
    ev "global.__lgMC && global.__lgMC.abort()" >/dev/null 2>&1
}
trap stop EXIT
trap 'exit 130' INT TERM
answer=$(ev "eval(imports.byteArray.toString(imports.gi.GLib.file_get_contents('$PWD/scripts/checks/js/motion-cost.js')[1]))" 2>&1)
secs=$(sed -n 's/.*started \([0-9]*\).*/\1/p' <<< "$answer")
[ -n "$secs" ] || { echo "it did not start: $answer" >&2; exit 1; }
echo "measuring for $secs s, hands off..."
sleep $((secs + 1)) & wait $!             # no question to Cinnamon while it records; Ctrl+C still works
done=
for _ in $(seq 12); do
    [ "$(ev 'global.__lgMC.done')" = "(true, 'true')" ] && { done=1; break; }
    sleep 0.5
done
[ -n "$done" ] || { echo "it did not finish" >&2; exit 1; }
ev "global.__lgMC.result" | python3 -c '
import json, sys
from gi.repository import GLib
text = sys.stdin.read()
try:
    ok, value = GLib.Variant.parse(GLib.VariantType("(bs)"), text.strip(), None, None).unpack()
    data = json.loads(json.loads(value))
    rows, gc = data["rows"], data["gc"]
except Exception:
    sys.exit("no result: " + text)
def num(v, form="%.1f"):
    return "-" if v is None else form % v
line = "%-26s %6s %8s %10s %10s %10s"
print(line % ("", "fps", "late", "worst gap", "paint p50", "paint p95"))
for r in rows:
    print((line % (r["name"], num(r["fps"]), r["late"] if r["frames"] and r["fps"] is not None else "-", num(r["worst"], "%.0f ms"),
                   num(r["paint50"], "%.1f ms"), num(r["paint95"], "%.1f ms"))) + ("  " + r["note"] if r["note"] else ""))
print("late: frames more than 25 ms after the one before. In the dock, notification and window rows only movement")
print("counts: a gap is timed when the thing named changed in the frame before it and in the frame after it, and fps")
print("is over those gaps. A rest or a redraw of something else is left out, and so is a wait before the first")
print("movement or motion drawn by a shader alone. Paint times are of every frame.")
if gc is None:
    print("garbage collections: not recorded")
else:
    print("garbage collections: %d" % gc["count"] + (", longest %.1f ms" % gc["longest"] if gc["count"] else ""))
for r in rows:
    if r["glide"]:
        print("%s: the biggest icon was the one under the pointer in %s of frames" % (r["name"], num(r["share"], "%d %%")))
if data["error"]:
    sys.exit("error: " + data["error"])
'
