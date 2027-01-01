#!/bin/bash
# bash tests/session_install.sh  -- install.sh and uninstall.sh against throwaway homes.
# Nothing of the real session is used: gsettings, dconf and dbus-send are stand-ins.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
unset GLASS_HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME DBUS_SESSION_BUS_ADDRESS
PASS=0 FAIL=0
check() {                                 # check "what" command...
    local what=$1; shift
    if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "FAIL $what"; fi
}
snapshot() {                              # every file, link and folder of a home, without our state folder
    (cd "$1" && { find . -path ./.local/state -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum
                  find . -path ./.local/state -prune -o ! -type f -printf '%y %p\n' | sort; })
}

# ---- stand-ins --------------------------------------------------------------------------------------
mkdir -p "$T/shim"
cat > "$T/shim/gsettings" <<'S'
#!/bin/bash
list=$HOME/.fake-enabled
height=$HOME/.fake-height
[ -f "$height" ] || echo "['1:40', '2:32']" > "$height"
case "$1 ${3:-}" in
    "list-recursively ") echo "org.cinnamon enabled-extensions $(cat "$list")"
                         echo "org.cinnamon panels-height $(cat "$height")" ;;
    "get panels-enabled") echo "['1:0:bottom', '2:0:top']" ;;
    "get panels-height") cat "$height" ;;
    "set panels-height") echo "$4" > "$height" ;;
    "writable enabled-extensions") [ ! -f "$HOME/.fake-no-cinnamon" ] && echo true ;;
    "get enabled-extensions") cat "$list" ;;
    "set enabled-extensions") echo "$4" > "$list"; echo "set $4" >> "$HOME/.fake-log" ;;
    "get name") echo "${GSETTINGS_BACKEND:-session}" >> "${FAKE_READS:-/dev/null}"; echo "'Mint-Y'" ;;
    *) exit 1 ;;
esac
S
printf '#!/bin/sh\necho "[/]"\n' > "$T/shim/dconf"
printf '#!/bin/sh\nexit 0\n' > "$T/shim/dbus-send"
chmod 755 "$T"/shim/*

# ---- a home like the one before the first install ---------------------------------------------------
EXT=.local/share/cinnamon/extensions
DOCK=$EXT/centered-cinnamon-dock@mostlynick3/6.4
LAMP=$EXT/CinnamonMagicLamp@klangman/5.6
BLUR=$EXT/BlurCinnamon@klangman
MARK='/* ===== Liquid Glass overrides (liquid-glass-project) ====='

mkhome() {                                # mkhome NAME: a fresh home below the scratch folder
    local h=$T/${1:?} v
    mkdir -p "$h"/.config/{autostart,gtk-3.0,cinnamon/spices} "$h/.local/bin" "$h/$DOCK" "$h/$LAMP" "$h/.themes"
    for v in Dark Light; do
        mkdir -p "$h/.themes/MacTahoe-$v/cinnamon/assets"
        echo "base $v { }" > "$h/.themes/MacTahoe-$v/cinnamon/cinnamon.css"
        echo "<svg/>" > "$h/.themes/MacTahoe-$v/cinnamon/assets/a.svg"
    done
    mkdir -p "$h/.themes/LiquidGlass-Dark/cinnamon"
    printf 'old base kept { }\n\n%s\n */\nold rule { }\n' "$MARK" > "$h/.themes/LiquidGlass-Dark/cinnamon/cinnamon.css"
    echo "somebody's newer dock" > "$h/$DOCK/extension.js"
    echo '{"schema-version": {"type": "generic", "default": 1}, "panel-settings": {"type": "generic", "default": {}}}' \
        > "$h/$DOCK/settings-schema.json"
    echo "// liquid-glass patch: an earlier build of ours" > "$h/$LAMP/extension.js"
    for n in glass-idle glass-localsend-drop; do
        printf '[Desktop Entry]\nExec=%s/.local/bin/%s\n' "$h" $n > "$h/.config/autostart/$n.desktop"
    done
    printf '[Desktop Entry]\nExec=other-program\n' > "$h/.config/autostart/other.desktop"
    echo "/* my own css */" > "$h/.config/gtk-3.0/gtk.css"
    echo "old script" > "$h/.local/bin/glass-idle"
    echo "['BlurCinnamon@klangman', 'somebody@else', 'windows-keys@liquid-glass']" > "$h/.fake-enabled"
    echo "['1:40', '2:32']" > "$h/.fake-height"
}

install_full() { HOME=$1 PATH="$T/shim:$PATH" FAKE_READS=$T/reads.log bash "$REPO/install.sh" "${@:2}"; }
uninstall_full() { HOME=$1 PATH="$T/shim:$PATH" bash "$REPO/uninstall.sh" "${@:2}"; }
files_only() { GLASS_HOME=$H bash "$REPO/install.sh" --files-only "$@"; }
undo() { GLASS_HOME=$H bash "$REPO/uninstall.sh" "$@"; }

# ---- --files-only into another home -----------------------------------------------------------------
mkhome files; H=$T/files
snapshot "$H" > "$T/before"
out=$(GLASS_HOME=$H bash "$REPO/install.sh" --dry-run)
check "dry run lists changes" grep -q "would update  ~/.local/bin/glass-idle" <<< "$out"
check "dry run lists removals" grep -q "would remove  ~/.config/autostart/glass-idle.desktop" <<< "$out"
check "dry run writes nothing" diff <(snapshot "$H") "$T/before"
check "dry run makes no state" test ! -e "$H/.local/state/mint1984"
if GLASS_HOME=$H bash "$REPO/install.sh" >/dev/null 2>&1; then refused=no; else refused=yes; fi
check "another home needs --files-only" test $refused = yes

out=$(files_only)
check "first run succeeds" grep -q "change(s) made" <<< "$out"
check "extension installed" cmp "$REPO/extensions/glass-session@liquid-glass/extension.js" "$H/$EXT/glass-session@liquid-glass/extension.js"
for f in "$REPO"/scripts/glass-*; do check "$(basename "$f") installed, executable" test -x "$H/.local/bin/$(basename "$f")"; done
check "idle autostart gone" test ! -e "$H/.config/autostart/glass-idle.desktop"
check "drop autostart gone" test ! -e "$H/.config/autostart/glass-localsend-drop.desktop"
check "other autostart kept" test -f "$H/.config/autostart/other.desktop"
check "fallback autostart not installed" test ! -e "$H/.config/autostart/glass-idle-autostart.desktop"
check "Exec= points into this home" grep -qx "Exec=$H/.local/bin/glass-standby" "$H/.local/share/applications/glass-standby.desktop"
check "glass panel installed, executable" test -x "$H/.local/bin/glass-control"
check "with its launcher into this home" grep -qx "Exec=$H/.local/bin/glass-control" "$H/.local/share/applications/glass-control.desktop"
for f in glass-control.svg glass-control-symbolic.svg; do check "and $f" test -f "$H/.local/share/icons/hicolor/scalable/apps/$f"; done
foreign=$(grep -rh '^Exec=' "$H/.local/share/applications" | grep -v "$H" | grep -c /home/)
check "no foreign home in launchers" test "$foreign" = 0
check "own gtk.css kept" grep -q "my own css" "$H/.config/gtk-3.0/gtk.css"
check "unknown dock left alone" grep -q "somebody's newer dock" "$H/$DOCK/extension.js"
check "and said so" grep -q "Centered Cinnamon Dock: 6.4/extension.js is a version this installer does not know" <<< "$out"
check "older patch of ours updated" cmp "$REPO/extensions/magic-lamp-patched.js" "$H/$LAMP/extension.js"
CSS=$H/.themes/LiquidGlass-Dark/cinnamon/cinnamon.css
check "theme keeps the part above the marker" grep -q "old base kept" "$CSS"
old=$(grep -c 'old rule' "$CSS")
check "theme drops the old part below it" test "$old" = 0
check "light theme built from MacTahoe" grep -q "base Light" "$H/.themes/LiquidGlass-Light/cinnamon/cinnamon.css"
check "no dconf in --files-only" test ! -e "$H/.fake-log"

stat_all() { find "$H" -type f -printf '%p %T@ %m\n' | sort; }
stat_all > "$T/stat"
out=$(files_only)
check "second run says nothing to change" grep -q "Nothing to change" <<< "$out"
check "second run touches no file" diff <(stat_all) "$T/stat"
backups() { ls -d "$H"/.local/state/mint1984/backup-* 2>/dev/null | wc -l; }
check "one backup only" test "$(backups)" = 1

# an update on top, then one step back, then all the way
echo "local edit" >> "$H/.local/bin/glass-idle"
files_only >/dev/null
check "a later change makes a second backup" test "$(backups)" = 2
newest=$(ls -d "$H"/.local/state/mint1984/backup-* | sort -V | tail -1)
undo --to "${newest##*/}" >/dev/null
check "one step back" grep -q "local edit" "$H/.local/bin/glass-idle"
files_only >/dev/null
out=$(undo --dry-run)
check "uninstall dry run" grep -q "would restore" <<< "$out"
undo >/dev/null
check "uninstall restores files and folders" diff <(snapshot "$H") "$T/before"
out=$(undo)
check "nothing left to undo" grep -q "Nothing to undo" <<< "$out"

check "no copies kept when nothing was changed" test -z "$(find "$H/.local/state" -path '*changed-since*')"

# changes made after the install are never thrown away
mkhome edited; H=$T/edited
rm "$H/.config/gtk-3.0/gtk.css"          # so the installer creates one
files_only >/dev/null
echo "my css line" >> "$H/.config/gtk-3.0/gtk.css"
echo "my profile line" >> "$H/.local/bin/glass-profile"       # a file the install created
echo "my idle line" >> "$H/.local/bin/glass-idle"             # one it replaced
echo "my own entry" > "$H/.config/autostart/glass-idle.desktop"   # one it removed
out=$(undo --dry-run)
check "dry run announces the copies" grep -q "would keep a copy of ~/.config/gtk-3.0/gtk.css" <<< "$out"
out=$(undo)
kept=$(echo "$H"/.local/state/mint1984/restored-*/changed-since)
check "edited gtk.css kept" grep -q "my css line" "$kept/.config/gtk-3.0/gtk.css"
check "edited new script kept" grep -q "my profile line" "$kept/.local/bin/glass-profile"
check "edited replaced script kept" grep -q "my idle line" "$kept/.local/bin/glass-idle"
check "re-made autostart entry kept" grep -q "my own entry" "$kept/.config/autostart/glass-idle.desktop"
check "only those four" test "$(find "$kept" -type f | wc -l)" = 4
check "and said so" grep -q "note: ~/.local/bin/glass-profile was changed after the install" <<< "$out"
check "edited files are undone" grep -qx "old script" "$H/.local/bin/glass-idle"
check "created files are gone" test ! -e "$H/.local/bin/glass-profile"

# an updated third-party extension is left alone as a whole
mkhome updated; H=$T/updated
files_only >/dev/null
echo "Magic Lamp 5.7" > "$H/$LAMP/extension.js"
out=$(undo)
check "updated Magic Lamp stays" grep -qx "Magic Lamp 5.7" "$H/$LAMP/extension.js"
check "and said so" grep -q "note: CinnamonMagicLamp@klangman has changed since the install" <<< "$out"
check "our own files still go" test ! -e "$H/.local/bin/glass-profile"

# folders that are links out of a test home must not be written through
mkhome links; H=$T/links
mkdir -p "$T/outside" "$H/.local/share"
ln -s "$T/outside" "$H/.local/share/icons"
files_only >/dev/null
check "nothing written through an outside link" test -z "$(ls -A "$T/outside")"

# ---- Blur Cinnamon, from the upstream zip in the package ----------------------------------------------
zip=$REPO/third-party/BlurCinnamon@klangman-2.7.1.zip
PATCH=$REPO/extensions/blur-cinnamon-patched
if [ -f "$zip" ] && [ -f "$PATCH/6.0/refraction.js" ]; then
    blurhome() { mkhome "$1"; H=$T/$1; unzip -q "$zip" -d "$H/$EXT"; }
    blurhome blur-mine
    echo "my change" >> "$H/$BLUR/6.0/refraction.js"
    out=$(files_only)
    check "one unknown file: it stays" grep -q "my change" "$H/$BLUR/6.0/refraction.js"
    patched=0
    while read -r f; do cmp -s "$PATCH/$f" "$H/$BLUR/$f" && patched=$((patched + 1)); done \
        < <(cd "$PATCH" && find . -name '*.js' -o -name '*.glsl' | sed 's#^\./##' | while read -r f; do
                unzip -p "$zip" "BlurCinnamon@klangman/$f" 2>/dev/null | cmp -s - "$f" || echo "$f"; done)
    check "and no other Blur file was patched" test $patched = 0
    check "and said so" grep -q "Blur Cinnamon: 6.0/refraction.js is a version" <<< "$out"
    blurhome blur-clean
    files_only >/dev/null
    wrong=$(cd "$PATCH" && find . -type f ! -path '*/.*' ! -name LICENSE | while read -r f; do cmp -s "$f" "$H/$BLUR/$f" || echo "$f"; done)
    check "upstream Blur 2.7.1 is patched" test -z "$wrong"
    live_there() { test -f "$H/$BLUR/6.0/follow.js" && cmp "$PATCH/6.0/live.js" "$H/$BLUR/6.0/live.js"; }
    check "live.js is next to follow.js" live_there
    echo "// liquid-glass patch: an earlier live.js" > "$H/$BLUR/6.0/live.js"
    rm "$H/.local/state/mint1984/installed.sha256"
    files_only >/dev/null
    check "an earlier live.js of ours is updated" live_there
    blurhome blur-updated
    files_only >/dev/null
    sed -i 's/2\.7\.1/2.8.0/' "$H/$BLUR/metadata.json"
    echo "Blur 2.8.0" > "$H/$BLUR/6.0/extension.js"
    snapshot "$H/$BLUR" > "$T/blur-updated.list"
    out=$(undo)
    check "an updated Blur Cinnamon is not mixed with the old one" diff <(snapshot "$H/$BLUR") "$T/blur-updated.list"
    check "and said so" grep -q "note: BlurCinnamon@klangman has changed since the install" <<< "$out"
    blurhome blur-newer
    sed -i 's/2\.7\.1/2.8.0/' "$H/$BLUR/metadata.json"
    out=$(files_only)
    check "another Blur version is left alone" grep -q "not version 2.7.1" <<< "$out"
    check "and the note says what to do" grep -q "install.sh --blur" <<< "$out"

    is_patched() { test -z "$(cd "$PATCH" && find . -type f ! -path '*/.*' ! -name LICENSE | while read -r f; do cmp -s "$f" "$H/$BLUR/$f" || echo "$f"; done)"; }
    mkhome blur-none; H=$T/blur-none             # a newcomer: the package brings it
    snapshot "$H" > "$T/blur-none.list"
    out=$(files_only --dry-run)
    check "no Blur Cinnamon: the dry run would add it" grep -q "would add  ~/$BLUR/metadata.json" <<< "$out"
    check "and writes nothing" test ! -e "$H/$BLUR"
    out=$(files_only)
    check "no Blur Cinnamon: 2.7.1 is installed and patched" is_patched
    check "live.js comes with it" live_there
    check "with its licence" test -s "$H/$BLUR/LICENSE"
    check "and nothing to complain about" test -z "$(grep 'note: Blur' <<< "$out")"
    out=$(files_only)
    check "a second run changes nothing" grep -q "Nothing to change" <<< "$out"
    undo >/dev/null
    check "uninstall takes it away again" diff <(snapshot "$H") "$T/blur-none.list"

    blurhome blur-swap                           # somebody took the update to a newer version
    sed -i 's/2\.7\.1/2.8.0/' "$H/$BLUR/metadata.json"
    echo "Blur 2.8.0" > "$H/$BLUR/6.0/extension.js"; echo "new in 2.8.0" > "$H/$BLUR/6.0/newer.js"
    snapshot "$H" > "$T/blur-swap.list"
    files_only --blur >/dev/null
    check "--blur: 2.7.1 replaces it, patched" is_patched
    check "--blur: live.js comes with it" live_there
    check "--blur: nothing of the other version stays" test ! -e "$H/$BLUR/6.0/newer.js"
    out=$(files_only)
    check "--blur: afterwards a plain run changes nothing" grep -q "Nothing to change" <<< "$out"
    undo >/dev/null
    check "--blur: uninstall brings the other version back" diff <(snapshot "$H") "$T/blur-swap.list"
else
    echo "skipped: Blur Cinnamon cases (no upstream zip or no patch in the tree)"
fi

# ---- the full install, with stand-in session tools --------------------------------------------------
mkhome full; H=$T/full
snapshot "$H" > "$T/before"
out=$(install_full "$H" --dry-run)
check "full dry run writes nothing" diff <(snapshot "$H") "$T/before"
check "full dry run shows the extensions" grep -q "would enable .*glass-session@liquid-glass" <<< "$out"
check "full dry run shows the top bar height" grep -qF "would set  org.cinnamon panels-height ['1:40', '2:34']" <<< "$out"
check "full dry run shows the removals" grep -q "would remove  ~/.config/autostart/glass-idle.desktop" <<< "$out"
out=$(install_full "$H")
check "full run succeeds" grep -q "RestartCinnamon" <<< "$out"
enabled=$(cat "$H/.fake-enabled")
if [ -f "$REPO/extensions/glass-wallpaper@liquid-glass/extension.js" ]; then
    check "Blur first, wallpaper right after it" grep -q "^\['BlurCinnamon@klangman', 'glass-wallpaper@liquid-glass', " <<< "$enabled"
fi
check "Blur stays first" grep -q "^\['BlurCinnamon@klangman'" <<< "$enabled"
check "others keep their order" grep -q "'somebody@else', 'windows-keys@liquid-glass'" <<< "$enabled"
check "session extension enabled" grep -q "glass-session@liquid-glass" <<< "$enabled"
check "so the old autostart entries are gone" test ! -e "$H/.config/autostart/glass-idle.desktop" -a ! -e "$H/.config/autostart/glass-localsend-drop.desktop"
backup=$(ls -d "$H"/.local/state/mint1984/backup-*)
check "dconf dump kept" test -f "$backup/dconf-org-cinnamon.ini"
check "the top bar got its height" grep -qx "\['1:40', '2:34'\]" "$H/.fake-height"
check "and the old height is on record" grep -qF "$(printf 'setting\torg.cinnamon panels-height\t')['1:40', '2:32']" "$backup/manifest"
snapshot "$H" > "$T/installed"
out=$(install_full "$H")
check "second full run changes nothing" grep -q "Nothing to change" <<< "$out"
check "second full run, same files" diff <(snapshot "$H") "$T/installed"
echo "['1:40', '2:32']" > "$H/.fake-height"
out=$(install_full "$H" --dry-run)
check "only the height differs: dry run says so" grep -qF "would set  org.cinnamon panels-height ['1:40', '2:34']" <<< "$out"
check "as one change" grep -q "^1 change(s) would be made" <<< "$out"
check "and does not set it" grep -qx "\['1:40', '2:32'\]" "$H/.fake-height"
echo "['1:40', '2:34']" > "$H/.fake-height"
# someone enables another extension after installing; uninstall must keep it
sed -i "s/]$/, 'later@else']/" "$H/.fake-enabled"
mkdir -p "$H/.local/state/glass-preset"      # what the glass preset keeps for itself
out=$(uninstall_full "$H")
check "uninstall names what the settings scripts leave" grep -qF "own saved values stay in ~/.local/state/glass-preset" <<< "$out"
check "uninstall puts the panel height back" grep -qx "\['1:40', '2:32'\]" "$H/.fake-height"
enabled=$(cat "$H/.fake-enabled")
check "uninstall removes only our entries" test "$enabled" = "['BlurCinnamon@klangman', 'somebody@else', 'windows-keys@liquid-glass', 'later@else']"
check "uninstall restores the full install" diff <(snapshot "$H" | grep -v fake) <(grep -v fake "$T/before")
check "settings files compare as unchanged" test -z "$(find "$H/.local/state" -path '*changed-since*')"

# a newcomer's full install also enables the Blur Cinnamon it brings, at the front, and uninstall undoes it
mkhome newcomer; H=$T/newcomer
echo "['somebody@else']" > "$H/.fake-enabled"
snapshot "$H" > "$T/before"
out=$(install_full "$H")
check "newcomer: Blur first, wallpaper after it" grep -q "^\['BlurCinnamon@klangman', 'glass-wallpaper@liquid-glass', 'somebody@else'" "$H/.fake-enabled"
check "newcomer: told about PATH" grep -q "is not in your PATH yet" <<< "$out"
uninstall_full "$H" >/dev/null
check "newcomer: only the others stay enabled" grep -qx "\['somebody@else'\]" "$H/.fake-enabled"
check "newcomer: everything is as before" diff <(snapshot "$H" | grep -v fake) <(grep -v fake "$T/before")

# the writers of a dry run see the real theme, not the empty in-memory settings
mkhome themed; H=$T/themed
mkdir -p "$H/$BLUR/6.0"
echo '{"radius": {"type": "spinbutton", "default": 10}}' > "$H/$BLUR/6.0/settings-schema.json"
rm -f "$T/reads.log"
install_full "$H" --dry-run >/dev/null
check "dry run reads the real settings" grep -qx session "$T/reads.log"

# an update keeps the preset in use and the look made in the panel; a fresh install writes no look at all
mkhome tuned; H=$T/tuned
mkdir -p "$H/$BLUR/6.0" "$H/.local/state/glass-preset" "$H/.config/liquid-glass"
echo '{"radius": {"type": "spinbutton", "default": 10}, "windows-inclusion-list": {"type": "list", "default": []}}' > "$H/$BLUR/6.0/settings-schema.json"
echo liquid > "$H/.local/state/glass-preset/current"
echo '{"preset": "marble", "tint": 0.5}' > "$H/.config/liquid-glass/look.json"
install_full "$H" >/dev/null
SPICE=$H/.config/cinnamon/spices/BlurCinnamon@klangman/BlurCinnamon@klangman.json
check "update keeps the preset" grep -qx liquid "$H/.local/state/glass-preset/current"
check "and writes its values" python3 -c 'import json, sys; assert json.load(open(sys.argv[1]))["radius"]["value"] == 9' "$SPICE"
check "and keeps the look" grep -qx '{"preset": "marble", "tint": 0.5}' "$H/.config/liquid-glass/look.json"
check "the panel's window is glass" grep -q '"Glass-control"' "$SPICE"
rm "$H/.config/liquid-glass/look.json"                        # as after 1984.2, which had no looks yet
install_full "$H" >/dev/null
check "an old preset gets the look that goes with it" python3 -c 'import json, sys; assert json.load(open(sys.argv[1])) == {"preset": "water"}' "$H/.config/liquid-glass/look.json"
out=$(uninstall_full "$H")
check "uninstall names the look it leaves" grep -qF "~/.config/liquid-glass" <<< "$out"
check "uninstall takes the glass settings back" test ! -e "$SPICE"
mkhome untuned; H=$T/untuned
mkdir -p "$H/$BLUR/6.0"
echo '{"radius": {"type": "spinbutton", "default": 10}}' > "$H/$BLUR/6.0/settings-schema.json"
install_full "$H" >/dev/null
check "a fresh install writes no look" test ! -e "$H/.config/liquid-glass"

# the old autostart entries stay when the extension that replaces them does not get enabled
autostart_kept() { test -f "$H/.config/autostart/glass-idle.desktop" -a -f "$H/.config/autostart/glass-localsend-drop.desktop"; }
mkhome noshell; H=$T/noshell
touch "$H/.fake-no-cinnamon"
out=$(install_full "$H" --dry-run)
check "no Cinnamon: dry run removes nothing" test -z "$(grep 'would remove  ~/.config/autostart' <<< "$out")"
out=$(install_full "$H")
check "no Cinnamon: entries kept" autostart_kept
check "and said so" grep -q "note: kept ~/.config/autostart/glass-idle.desktop" <<< "$out"
mkhome ownfiles; H=$T/ownfiles
out=$(install_full "$H" --files-only)
check "--files-only in your own home: entries kept" autostart_kept
check "and said so" grep -q "note: kept ~/.config/autostart/glass-idle.desktop" <<< "$out"

echo "$PASS passed, $FAIL failed"
[ $FAIL = 0 ]
