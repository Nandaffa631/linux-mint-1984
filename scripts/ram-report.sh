#!/bin/bash
# ram-report.sh: what our setup costs in memory right now, and how much is in use altogether.
# Read-only. PSS counts shared pages once across the processes that share them, so the rows add up.
#   bash scripts/ram-report.sh
set -u
export LC_ALL=C
PROC=${RAM_REPORT_PROC:-/proc}             # the tests point this at a made-up /proc

# What a process is to us, from its command line; nothing for processes that are not ours.
ours() {
    local pid=$1 args=() i=1 name parent
    mapfile -d '' -t args < "$PROC/$pid/cmdline" 2>/dev/null || return 1
    [ ${#args[@]} -gt 0 ] || return 1
    name=${args[0]##*/}
    case $name in
        cinnamon) echo "cinnamon (desktop, with our extensions)"; return ;;
        ollama*) echo "ollama (model server)"; return ;;
        python3*|bash|sh)                  # a script: its name is the first argument that is not an option
            while [[ ${args[i]:-} == -* ]]; do i=$((i + 1)); done
            name=${args[i]:-}; name=${name##*/} ;;
    esac
    case $name in
        ram-report.sh) return 1 ;;
        glass-*|glasscam|ministry-of-truth) echo "$name"; return ;;
    esac
    # the video decoder of a live wallpaper is a child of its feeder
    parent=$(awk '/^PPid:/ {print $2}' "$PROC/$pid/status" 2>/dev/null)
    if [ -n "$parent" ] && grep -qa 'glass-wallpaper-feed' "$PROC/$parent/cmdline" 2>/dev/null; then
        echo "wallpaper video decoder"
        return
    fi
    return 1
}

rows=() total=0 rss_used=0
for dir in "$PROC"/[0-9]*; do
    pid=${dir##*/}
    what=$(ours "$pid") || continue
    kib=$(awk '/^Pss:/ {print $2}' "$dir/smaps_rollup" 2>/dev/null)
    mark=""
    if [ -z "$kib" ]; then                 # another user's process (ollama): only RSS can be read
        kib=$(awk '/^VmRSS:/ {print $2}' "$dir/status" 2>/dev/null)
        [ -n "$kib" ] || continue
        mark=" *" rss_used=1
    fi
    rows+=("$kib"$'\t'"$pid"$'\t'"$what$mark")
    total=$((total + kib))
done

mib() { awk -v k="$1" 'BEGIN {printf "%.1f", k / 1024}'; }
printf '%-44s %7s %9s\n' process pid "PSS MiB"
if [ ${#rows[@]} -gt 0 ]; then
    printf '%s\n' "${rows[@]}" | sort -rn | while IFS=$'\t' read -r kib pid what; do
        printf '%-44s %7s %9s\n' "$what" "$pid" "$(mib "$kib")"
    done
fi
printf '%-44s %7s %9s\n' "all of the above" "" "$(mib "$total")"
[ $rss_used = 0 ] || echo "* RSS, not PSS: the process belongs to another user"
awk '/^MemTotal:/ {t = $2} /^MemAvailable:/ {a = $2} /^SwapTotal:/ {st = $2} /^SwapFree:/ {sf = $2}
     END {printf "memory in use: %.2f of %.2f GiB, swap in use: %.0f MiB\n", (t - a) / 1048576, t / 1048576, (st - sf) / 1024}' \
    "$PROC/meminfo"
