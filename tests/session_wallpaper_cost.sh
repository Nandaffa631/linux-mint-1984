#!/bin/bash
# bash tests/session_wallpaper_cost.sh  -- wallpaper-cost.sh against a stand-in for Cinnamon.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
PASS=0 FAIL=0
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "FAIL $what"; fi; }

mkdir -p "$T"/{shim,.config/glass-wallpaper,.local/share/cinnamon/extensions/glass-wallpaper@liquid-glass}
echo x > "$T/.local/share/cinnamon/extensions/glass-wallpaper@liquid-glass/players.js"
echo '{"version": 1, "kind": "frames", "id": "mine", "paused": true}' > "$T/.config/glass-wallpaper/state.json"
cp "$T/.config/glass-wallpaper/state.json" "$T/before"
cat > "$T/shim/gdbus" <<'S'
#!/bin/bash
all="$*"; last=${all##*Eval }
echo "$last" >> "$FAKE/calls"
case $all in
    *GetConnectionUnixProcessID*) echo "(uint32 $FAKE_PID,)" ;;
    *Status*) n=$(( $(cat "$FAKE/drawn" 2>/dev/null || echo 100) + 20 )); echo $n > "$FAKE/drawn"
        echo "('{\"kind\":\"shader\",\"ticking\":0,\"frames\":$n,\"decoder\":null}',)" ;;
    *Reload*) cat "$HOME/.config/glass-wallpaper/state.json" >> "$FAKE/states"; echo "()" ;;
    *"Eval 1+1") echo "(true, '2')" ;;
    *"Eval global.lgCost.n") n=$(( $(cat "$FAKE/n" 2>/dev/null || echo 0) + 20 )); echo $n > "$FAKE/n"; echo "(true, '$n')" ;;
    *"switch ('count')"*) echo "(true, '21')" ;;
    *) echo "(true, '0')" ;;
esac
S
printf '#!/bin/sh\nexec /bin/sleep 0.05\n' > "$T/shim/sleep"      # the settling time is not under test
chmod 755 "$T"/shim/*
sh -c 'while :; do :; done' & BUSY=$!
out=$(HOME=$T XDG_CONFIG_HOME='' FAKE=$T FAKE_PID=$BUSY PATH="$T/shim:$PATH" bash "$REPO/scripts/wallpaper-cost.sh" 1 2>&1)
kill $BUSY
echo "$out"
for name in 'still picture' 'searchlights' 'searchlights, glass still' 'iris' 'smoke'; do
    check "a row for $name" grep -Eq "^$name +[0-9.]+ % +[0-9.]+ +[0-9.]+ ms .* MB$" <<< "$out"
done
check "the price of moving glass, and that it kept up" \
    grep -Eq '^Glass that moves with the searchlights: -?[0-9.]+ % of a core, painted 21 times for 20 frames$' <<< "$out"
for what in hide show watch count; do check "the glass: $what" [ "$(grep -c "switch ('$what')" "$T/calls")" = 1 ]; done
grep "^let \|^js " "$T/calls" > "$T/code.js"
check "what it runs in Cinnamon parses" cjs -c "imports.byteArray.toString(imports.gi.GLib.file_get_contents('$T/code.js')[1]).trim().split('\n').forEach(l => new Function(l))"
check "no error on the way" [ "$(grep -ci 'error\|denied\|not found' <<< "$out")" = 0 ]
check "the wallpaper is put back" cmp "$T/before" "$T/.config/glass-wallpaper/state.json"
check "every scene was shown" [ "$(grep -c '"shader"' "$T/states")" = 3 ]
check "the extra workspace is removed" grep -q remove_workspace "$T/calls"
echo "$PASS passed, $FAIL failed"
[ $FAIL = 0 ]
