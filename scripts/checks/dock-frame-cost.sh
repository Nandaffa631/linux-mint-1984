#!/bin/bash
# What drops frames while the pointer glides along the dock. Moves the pointer for about 23 s.
#   bash scripts/checks/dock-frame-cost.sh
cd "$(dirname "$0")/../.." || exit 1
ev() { gdbus call --session --timeout 5 --dest org.Cinnamon --object-path /org/Cinnamon --method org.Cinnamon.Eval "$1"; }
ev "eval(imports.byteArray.toString(imports.gi.GLib.file_get_contents('$PWD/scripts/checks/js/dock-frame-cost.js')[1]))" | grep -q started || { echo "it did not start"; exit 1; }
sleep 21
for _ in $(seq 40); do [ "$(ev 'global.__lgFC.done')" = "(true, 'true')" ] && break; sleep 0.5; done
ev "global.__lgFC.error || global.__lgFC.result" | python3 -c '
import json, sys
t = sys.stdin.read()
try:
    rows = json.loads(json.loads(t[t.index(chr(39)) + 1:t.rindex(chr(39))].replace("\\\\", "\\")))
except Exception:
    sys.exit("no result: " + t)
print("%-26s %6s %6s %9s %8s %11s %11s %6s %6s %8s %6s" % ("", "fps", "late", "gap p95", "worst", "paint p50", "paint p95", "CPU", "GPU", "clock", "swell"))
for r in rows:
    print("%-26s %6.1f %6d %6.1f ms %5.0f ms %8.1f ms %8.1f ms %5d%% %5d%% %4d MHz %6.2f" % (r["name"], r["fps"], r["late"], r["gap95"], r["worst"], r["paint50"], r["paint95"], r["cpu"], r["gpu"], r["mhz"], r["swell"]))
'
