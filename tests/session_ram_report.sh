#!/bin/bash
# bash tests/session_ram_report.sh  -- scripts/ram-report.sh against a made-up /proc.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
PASS=0 FAIL=0
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "FAIL $what"; fi; }

fake() {                                  # fake PID PPID PSS-KIB|- ARG...
    local d=$T/$1; mkdir -p "$d"
    printf 'PPid:\t%s\nVmRSS:\t%s kB\n' "$2" 4096 > "$d/status"
    [ "$3" = - ] || printf 'Rss: 999999 kB\nPss: %s kB\n' "$3" > "$d/smaps_rollup"
    shift 3; printf '%s\0' "$@" > "$d/cmdline"
}
printf 'MemTotal: 16777216 kB\nMemAvailable: 12582912 kB\nSwapTotal: 2048 kB\nSwapFree: 1024 kB\n' > "$T/meminfo"
fake 10 1 204800 cinnamon --replace
fake 11 1 30720 /usr/bin/python3 -I /home/x/.local/bin/glass-idle
fake 12 1 2048 /usr/bin/python3 -S /home/x/.local/bin/glass-wallpaper-feed 1366 768 /run/frames
fake 13 12 10240 gst-launch-1.0 -q filesrc
fake 14 1 - /usr/local/bin/ollama serve
fake 15 1 5000 nano scripts/glass-idle
fake 16 1 5000 cinnamon-session --session cinnamon
fake 17 1 5000 /bin/bash /home/x/liquid-glass-project/scripts/ram-report.sh

out=$(RAM_REPORT_PROC=$T bash "$REPO/scripts/ram-report.sh")
echo "$out"
check "cinnamon, PSS not RSS" grep -qE '^cinnamon \(desktop, with our extensions\) +10 +200\.0$' <<< "$out"
check "python helper by script name" grep -qE '^glass-idle +11 +30\.0$' <<< "$out"
check "decoder belongs to the wallpaper" grep -qE '^wallpaper video decoder +13 +10\.0$' <<< "$out"
check "unreadable PSS marked as RSS" grep -qE '^ollama \(model server\) \* +14 +4\.0$' <<< "$out"
check "other programs are not listed" test "$(grep -cE ' 1[567] ' <<< "$out")" = 0
check "rows add up" grep -qE '^all of the above +246\.0$' <<< "$out"
check "memory in use" grep -qx 'memory in use: 4.00 of 16.00 GiB, swap in use: 1 MiB' <<< "$out"
check "largest first" test "$(sed -n 2p <<< "$out" | cut -d' ' -f1)" = cinnamon
echo "$PASS passed, $FAIL failed"
[ $FAIL = 0 ]
