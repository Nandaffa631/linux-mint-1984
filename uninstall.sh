#!/bin/bash
# Undo install.sh with the backups it made in ~/.local/state/mint1984/.
#
#   ./uninstall.sh                  back to how it was before the first install
#   ./uninstall.sh --to NAME        only undo the installs from backup NAME on (one step back: the newest)
#   ./uninstall.sh --list           the backups there are
#   ./uninstall.sh --dry-run        only say what would be restored
#   ./uninstall.sh --files-only     files only; no dconf. GLASS_HOME=/some/home works on another home.
#
# Used backups are kept, renamed to restored-*. Cinnamon is not restarted.
# A file that was changed after the install is copied to <backup>/changed-since/ before it is touched; a
# third-party extension that changed (an update, say) is left alone altogether.
set -euo pipefail
shopt -s nullglob
export LC_ALL=C.UTF-8

die() { echo "uninstall.sh: $*" >&2; exit 1; }

DRY=0 FILES_ONLY=0 LIST=0 TO=""
while [ $# -gt 0 ]; do
    case $1 in
        --dry-run) DRY=1 ;;
        --files-only) FILES_ONLY=1 ;;
        --list) LIST=1 ;;
        --to) [ $# -gt 1 ] || die "--to needs a backup name (see --list)"; TO=$(basename "$2"); shift ;;
        -h|--help) sed -n '2,12s/^# \{0,1\}//p' "$0"; exit 0 ;;
        *) die "unknown option $1 (see --help)" ;;
    esac
    shift
done
[ "$(id -u)" != 0 ] || die "do not run as root"

H=$(realpath -m "${GLASS_HOME:-$HOME}")
[ "$H" = "$(realpath -m "$HOME")" ] || FILES_ONLY=1      # dconf belongs to the running session only
STATE=$H/.local/state/mint1984

# newest first: the name carries the time, a -2, -3 suffix breaks ties within one second
mapfile -t BACKUPS < <(cd "$STATE" 2>/dev/null && printf '%s\n' backup-*/ | sed 's#/$##' | grep . | sort -rV)
[ ${#BACKUPS[@]} -gt 0 ] || { echo "Nothing to undo: no backup in $STATE"; exit 0; }
if [ $LIST = 1 ]; then
    for name in "${BACKUPS[@]}"; do echo "$name  ($(grep -vc '^dir' "$STATE/$name/manifest") changes)"; done
    exit 0
fi
[ -z "$TO" ] || [ -d "$STATE/$TO" ] || die "no backup called $TO (see --list)"

UNDO=()
for name in "${BACKUPS[@]}"; do
    UNDO+=("$name")
    [ "$name" != "$TO" ] || break
done

# ---- what changed since the install ---------------------------------------------------------------

# checksum of what is at $H/$1 now; "-" for nothing
state_of() {
    if [ -f "$H/$1" ]; then sha256sum < "$H/$1" | cut -d' ' -f1
    elif [ -e "$H/$1" ] || [ -L "$H/$1" ]; then echo other
    else echo -
    fi
}

# sets UUID when $1 lies in one of the third-party extensions the installer patches
third_party() {
    UUID=${1#.local/share/cinnamon/extensions/}
    [ "$UUID" != "$1" ] || return 1
    UUID=${UUID%%/*}
    case $UUID in
        centered-cinnamon-dock@mostlynick3|CinnamonMagicLamp@klangman|BlurCinnamon@klangman) return 0 ;;
    esac
    return 1
}

# What should be at each path now: what the newest of the installs being undone wrote there.
declare -A EXPECT=() HANDS_OFF=() SEEN=()
for name in "${UNDO[@]}"; do
    while IFS=$'\t' read -r kind rel value; do
        case $kind in replaced|created) [ -n "${EXPECT[$rel]+x}" ] || EXPECT[$rel]=$value ;; esac
    done < <(tac "$STATE/$name/manifest")
done

# Putting old files among an updated extension's new ones would mix two versions: all or nothing.
for rel in "${!EXPECT[@]}"; do
    third_party "$rel" || continue
    [ -z "${HANDS_OFF[$UUID]+x}" ] || continue
    [ "$(state_of "$rel")" != "${EXPECT[$rel]}" ] || continue
    HANDS_OFF[$UUID]=1
    echo "note: $UUID has changed since the install (${rel#*"$UUID/"}), so none of its files are touched;" \
         "what was there before the install is in ~/.local/state/mint1984/restored-*/files"
done

# A file that was changed since the install is not thrown away: a copy goes next to the backup first.
keep_changed() {                          # keep_changed KIND REL
    local rel=$2 now
    [ -z "${SEEN[$rel]+x}" ] || return 0   # only the newest backup knows what should be there
    SEEN[$rel]=1
    now=$(state_of "$rel")
    { [ "$now" != - ] && [ "$now" != "${EXPECT[$rel]}" ]; } || return 0
    if [ "$1" = replaced ] && cmp -s "$H/$rel" "$dir/files/$rel"; then return 0; fi   # already as before
    if [ $DRY = 1 ]; then echo "would keep a copy of ~/$rel (changed since the install)"; return 0; fi
    mkdir -p "$dir/changed-since/$(dirname "$rel")"
    cp -a "$H/$rel" "$dir/changed-since/$rel"
    echo "note: ~/$rel was changed after the install; your version is kept in" \
         "~/.local/state/mint1984/${name/backup-/restored-}/changed-since/$rel"
}

# ---- undo -----------------------------------------------------------------------------------------

DISABLE=()
for name in "${UNDO[@]}"; do
    dir=$STATE/$name
    echo "Undoing $name"
    while IFS=$'\t' read -r kind rel value; do
        case $rel in /*|*..*) die "bad path in $name/manifest: $rel" ;; esac
        case $kind in replaced|created|dir)
            if third_party "$rel" && [ -n "${HANDS_OFF[$UUID]+x}" ]; then continue; fi ;;
        esac
        case $kind in replaced|created) keep_changed "$kind" "$rel" ;; esac
        case $kind in
            replaced)
                if [ $DRY = 1 ]; then echo "would restore  ~/$rel"; continue; fi
                mkdir -p "$H/$(dirname "$rel")"
                cp -a "$dir/files/$rel" "$H/$rel.mint1984-new"
                mv -f "$H/$rel.mint1984-new" "$H/$rel" ;;
            created)
                if [ $DRY = 1 ]; then echo "would delete   ~/$rel"; continue; fi
                rm -f "$H/$rel" ;;
            dir)                        # a folder we made: gone again, if nothing else moved in
                [ $DRY = 1 ] || rmdir "$H/$rel" 2>/dev/null || true ;;
            enabled) DISABLE+=("$rel") ;;
            setting)                    # a Cinnamon key the installer changed, back to its old value
                read -r schema key <<< "$rel"
                [ -n "$key" ] || { key=$schema; schema=org.cinnamon; }
                if [ $DRY = 1 ]; then echo "would set      $schema $key $value"; continue; fi
                [ $FILES_ONLY = 1 ] || gsettings set "$schema" "$key" "$value" ||
                    echo "note: could not put back $schema $key $value" ;;
        esac
    done < <(tac "$dir/manifest")
    [ $DRY = 1 ] || mv "$dir" "$STATE/${name/backup-/restored-}"
done

# Take only our own entries out of the enabled list; whatever you changed since stays.
if [ ${#DISABLE[@]} -gt 0 ] && [ $FILES_ONLY = 0 ]; then
    if [ $DRY = 1 ]; then
        echo "would disable  ${DISABLE[*]}"
    else
        current=$(gsettings get org.cinnamon enabled-extensions)
        new=$(python3 -I - "$current" "${DISABLE[@]}" <<'PY'
import ast, sys
enabled = ast.literal_eval(sys.argv[1].replace('@as ', ''))
print([u for u in enabled if u not in sys.argv[2:]] or '@as []')
PY
)
        gsettings set org.cinnamon enabled-extensions "$new"
    fi
fi

# the settings scripts keep copies of their own, and the Liquid Glass panel your look; no manifest lists them
own=()
for d in .local/state/glass-preset .local/state/mint1984/dock-settings .config/liquid-glass; do
    [ ! -d "$H/$d" ] || own+=("~/$d")
done
[ ${#own[@]} -eq 0 ] ||
    echo "note: the glass panel's and the settings scripts' own saved values stay in ${own[*]}; delete them if you want nothing left"

if [ $DRY = 0 ]; then
    left=("$STATE"/backup-*/)
    [ ${#left[@]} -gt 0 ] || rm -f "$STATE/installed.sha256"
    if [ $FILES_ONLY = 0 ]; then
        theme=$(gsettings get org.cinnamon.theme name | tr -d "'")
        case $theme in
            LiquidGlass-*) [ -d "$H/.themes/$theme" ] ||
                echo "note: the theme $theme is gone; pick another in System Settings > Themes" ;;
        esac
        echo "To finish, restart Cinnamon:"
        echo "  dbus-send --session --dest=org.Cinnamon --type=method_call /org/Cinnamon org.Cinnamon.RestartCinnamon boolean:false"
    fi
fi
