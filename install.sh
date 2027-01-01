#!/bin/bash
# Linux Mint 1984 installer. User level only, no sudo, safe to run again: a run that finds everything in
# place changes nothing. Whatever it replaces goes to ~/.local/state/mint1984/backup-<time>/ first, and
# uninstall.sh puts it back.
#
#   ./install.sh                install or update
#   ./install.sh --dry-run      only say what would change
#   ./install.sh --files-only   copy files and build the themes; no dconf, no D-Bus, no running session
#                               needed. GLASS_HOME=/some/home installs into another home this way.
#   ./install.sh --blur         also replace another version of Blur Cinnamon with the 2.7.1 in this package
#
# It copies whatever is in the folders of this repository; new files there need no change here.
set -euo pipefail
shopt -s nullglob
export LC_ALL=C.UTF-8

die() { echo "install.sh: $*" >&2; exit 1; }

DRY=0 FILES_ONLY=0 WITH_BLUR=0
for arg in "$@"; do
    case $arg in
        --dry-run) DRY=1 ;;
        --files-only) FILES_ONLY=1 ;;
        --blur) WITH_BLUR=1 ;;
        -h|--help) sed -n '2,12s/^# \{0,1\}//p' "$0"; exit 0 ;;
        *) die "unknown option $arg (see --help)" ;;
    esac
done
[ "$(id -u)" != 0 ] || die "do not run as root; everything goes into your own home"

REPO=$(cd "$(dirname "$(readlink -f "$0")")" && pwd)
H=$(realpath -m "${GLASS_HOME:-$HOME}")
OTHER_HOME=0
[ "$H" = "$(realpath -m "$HOME")" ] || OTHER_HOME=1
if [ $OTHER_HOME = 1 ] && [ $FILES_ONLY = 0 ] && [ $DRY = 0 ]; then
    die "GLASS_HOME needs --files-only: dconf and D-Bus belong to the session you are in"
fi
[ $OTHER_HOME = 0 ] || FILES_ONLY=1
[ -d "$H" ] || die "no such home: $H"

STATE=$H/.local/state/mint1984
RECORD=$STATE/installed.sha256          # checksums of the third-party files we patched
TMP=$(mktemp -d)
trap 'rm -rf -- "${TMP:?}"' EXIT

BIN=.local/bin
APPS=.local/share/applications
DATA=.local/share
CINNAMON=.local/share/cinnamon
ICONS=.local/share/icons/hicolor/scalable/apps
SPICES=.config/cinnamon/spices
EXT=$CINNAMON/extensions

CHANGES=0
BACKUP=""
NOTES=()
note() { NOTES+=("$*"); }

# ---- backup and writing ---------------------------------------------------------------------------

# Settings as they were before this run; kept only if a backup turns out to be needed.
[ -d "$H/$SPICES" ] && cp -a "$H/$SPICES" "$TMP/spices"
if [ $FILES_ONLY = 0 ] && command -v dconf >/dev/null; then
    dconf dump /org/cinnamon/ > "$TMP/dconf.ini" 2>/dev/null || rm -f "$TMP/dconf.ini"
fi

ensure_backup() {
    [ -z "$BACKUP" ] || return 0
    local base n=1
    base=$STATE/backup-$(date +%Y%m%d-%H%M%S)
    BACKUP=$base
    while [ -e "$BACKUP" ] || [ -e "${BACKUP/backup-/restored-}" ]; do n=$((n + 1)); BACKUP=$base-$n; done
    mkdir -p "$BACKUP/files"
    : > "$BACKUP/manifest"
    [ -d "$TMP/spices" ] && cp -a "$TMP/spices" "$BACKUP/spices"
    if [ -f "$TMP/dconf.ini" ]; then
        cp "$TMP/dconf.ini" "$BACKUP/dconf-org-cinnamon.ini"
    elif [ $FILES_ONLY = 0 ]; then
        note "dconf dump failed; the whole settings tree is not backed up"
    fi
}

record() { local IFS=$'\t'; printf '%s\n' "$*" >> "$BACKUP/manifest"; }

sha() { sha256sum "$1" | cut -d' ' -f1; }

# Remember what is at $H/$1 now, so uninstall.sh can put it back (or remove it again). $2 is the checksum
# of what is about to be written there ("-": nothing), which is how uninstall.sh notices later changes.
save() {
    ensure_backup
    if [ -e "$H/$1" ] || [ -L "$H/$1" ]; then
        mkdir -p "$BACKUP/files/$(dirname "$1")"
        cp -a "$H/$1" "$BACKUP/files/$1"
        record replaced "$1" "$2"
    else
        record created "$1" "$2"
    fi
}

# In a test home some folders are links into the real one: never write through those.
inside_home() {
    [ $OTHER_HOME = 0 ] && return 0
    case $(realpath -m "$H/$1") in
        "$H"/*) return 0 ;;
    esac
    note "left alone, it leads outside $H: $(dirname "$1")"
    return 1
}

make_parent() {                          # create missing folders one by one, remembering them
    local dir missing=()
    dir=$(dirname "$1")
    while [ "$dir" != . ] && [ ! -d "$H/$dir" ]; do missing=("$dir" "${missing[@]}"); dir=$(dirname "$dir"); done
    for dir in "${missing[@]}"; do mkdir "$H/$dir"; record dir "$dir"; done
}

# put SOURCE TARGET-BELOW-HOME [MODE]: write it if it differs.
put() {
    local src=$1 rel=$2 mode=${3:-644} verb=add
    inside_home "$rel" || return 0
    if [ -f "$H/$rel" ]; then
        verb=update
        if cmp -s "$src" "$H/$rel" && { [ "$mode" != 755 ] || [ -x "$H/$rel" ]; }; then return 0; fi
    fi
    CHANGES=$((CHANGES + 1))
    if [ $DRY = 1 ]; then echo "would $verb  ~/$rel"; return 0; fi
    ensure_backup
    make_parent "$rel"                   # before save: uninstall replays backwards, files before folders
    save "$rel" "$(sha "$src")"
    cp "$src" "$H/$rel.mint1984-new"     # then rename, so nothing ever reads a half-written file
    chmod "$mode" "$H/$rel.mint1984-new"
    mv -f "$H/$rel.mint1984-new" "$H/$rel"
}

remove() {
    local rel=$1
    [ -e "$H/$rel" ] || [ -L "$H/$rel" ] || return 0
    inside_home "$rel" || return 0
    CHANGES=$((CHANGES + 1))
    if [ $DRY = 1 ]; then echo "would remove  ~/$rel"; return 0; fi
    save "$rel" -
    rm -f "$H/$rel"
}

files_in() {                             # relative paths of the real files below $1
    [ -d "$1" ] || return 0
    (cd "$1" && find . \( -name '.?*' -o -name __pycache__ \) -prune -o -type f ! -name '*.pyc' -printf '%P\n' | sort)
}

# A folder that is wholly ours (an extension, applet or desklet): mirror it, dropping files we no longer ship.
mirror() {
    local src=$1 rel=$2 file mode
    while IFS= read -r file; do
        mode=644; [ -x "$src/$file" ] && mode=755
        put "$src/$file" "$rel/$file" $mode
    done < <(files_in "$src")
    while IFS= read -r file; do
        [ -f "$src/$file" ] || remove "$rel/$file"
    done < <(files_in "$H/$rel")
}

# ---- programs, apps, launchers --------------------------------------------------------------------

PROGRAMS=()                              # names we put in ~/.local/bin, for Exec= lines
program() {
    put "$1" "$BIN/$(basename "$1")" 755
    PROGRAMS+=("$(basename "$1")")
}

# Exec= lines must not depend on PATH or on the author's home: point them at this home's ~/.local/bin.
launcher() {
    local src=$1 rel=$2 name bin expr=()
    bin=$(printf '%s' "$H/$BIN" | sed 's/[&#\\]/\\&/g')
    for name in "${PROGRAMS[@]}"; do
        expr+=(-e "/^Exec=/ s#(^Exec=|[\"' <])(/[^\"' <>]*/\\.local/bin/)?${name}([\"' >;]|\$)#\\1${bin}/${name}\\3#g")
    done
    expr+=(-e '/^Exec=</ s#^Exec=<(/.*)>[[:space:]]*$#Exec=\1#')   # nemo: <x> means "next to the action"
    sed -E "${expr[@]}" "$src" > "$TMP/launcher"
    put "$TMP/launcher" "$rel"
}

install_programs() {
    local f app name
    for f in "$REPO"/scripts/glass-*; do [ -f "$f" ] && program "$f"; done
    for app in "$REPO"/apps/*/; do
        name=$(basename "$app")
        [ -f "$app$name" ] && program "$app$name"
    done
    for app in "$REPO"/apps/*/; do
        name=$(basename "$app")
        for f in "$app"*; do
            [ -f "$f" ] || continue
            case $(basename "$f") in
                "$name") ;;
                *.desktop) launcher "$f" "$APPS/$(basename "$f")" ;;
                *.svg) put "$f" "$ICONS/$(basename "$f")" ;;
                *) put "$f" "$DATA/${name%-editor}/$(basename "$f")" ;;
            esac
        done
    done
    for f in "$REPO"/standby/*; do
        case $(basename "$f") in
            *autostart*) ;;              # the glass-session extension took over; kept in the repo as a fallback
            *.desktop) launcher "$f" "$APPS/$(basename "$f")" ;;
            *) put "$f" "$DATA/glass-standby/$(basename "$f")" ;;
        esac
    done
    for f in "$REPO"/actions/*; do
        [ -f "$f" ] && launcher "$f" "$DATA/nemo/actions/$(basename "$f")"
    done
    for f in "$REPO"/theme/icons/*; do put "$f" "$ICONS/$(basename "$f")"; done
    # lock screen look: only where there is no gtk.css of the user's own
    local css=.config/gtk-3.0/gtk.css
    if [ -f "$REPO/theme/lockscreen-gtk.css" ]; then
        if [ ! -f "$H/$css" ] || grep -qE 'Liquid Glass lock screen|mint1984' "$H/$css"; then
            put "$REPO/theme/lockscreen-gtk.css" "$css"
        else
            note "~/$css is your own file, so the lock screen keeps its look (ours: theme/lockscreen-gtk.css)"
        fi
    fi
}

install_xlets() {
    local kind dir
    for kind in extensions applets desklets; do
        for dir in "$REPO/$kind"/*@*/; do
            mirror "${dir%/}" "$CINNAMON/$kind/$(basename "$dir")"
        done
    done
}

# ---- themes ---------------------------------------------------------------------------------------

# LiquidGlass-Dark/Light = the installed MacTahoe theme plus our rules appended below a marker.
# In a theme that already has the marker only the part below it is replaced.
build_theme() {
    local variant=$1 lower=${1,,} base="" dir rel f suffix
    rel=.themes/LiquidGlass-$variant
    for dir in "$H/.themes/MacTahoe-$variant" "/usr/share/themes/MacTahoe-$variant"; do
        [ -f "$dir/cinnamon/cinnamon.css" ] && { base=$dir; break; }
    done
    local current=$H/$rel/cinnamon/cinnamon.css head=""
    local marker='mint1984-overrides|===== Liquid Glass overrides \(liquid-glass-project\)'
    if [ -f "$current" ] && grep -qE "$marker" "$current"; then
        head=$current
    elif [ -n "$base" ]; then
        head=$base/cinnamon/cinnamon.css
    else
        note "MacTahoe-$variant is not installed (https://github.com/vinceliuice/MacTahoe-gtk-theme), so LiquidGlass-$variant was not built"
        return 0
    fi
    {
        printf '%s\n\n' "$(awk -v marker="$marker" '$0 ~ marker {exit} {print}' "$head")"
        echo "/* mint1984-overrides: written by install.sh, change theme/ in the repository instead */"
        for f in "$REPO"/theme/liquidglass-overrides.css "$REPO"/theme/liquidglass-overrides-*.css; do
            [ -f "$f" ] || continue
            suffix=$(basename "$f" .css); suffix=${suffix#liquidglass-overrides}; suffix=${suffix#-}
            case $suffix in
                dark) [ $lower = dark ] || continue ;;
                light) [ $lower = light ] || continue ;;
            esac
            sed '/./,$!d' "$f"           # without its leading blank lines, so a second build is identical
        done
    } > "$TMP/cinnamon-$variant.css"
    put "$TMP/cinnamon-$variant.css" "$rel/cinnamon/cinnamon.css"
    if [ -n "$base" ]; then
        while IFS= read -r f; do
            [ "$f" = cinnamon.css ] || put "$base/cinnamon/$f" "$rel/cinnamon/$f"
        done < <(files_in "$base/cinnamon")
    fi
    while IFS= read -r f; do put "$REPO/theme/assets/$f" "$rel/cinnamon/assets/$f"; done < <(files_in "$REPO/theme/assets")
    if [ ! -f "$H/$rel/index.theme" ] || grep -q 'liquid-glass-project' "$H/$rel/index.theme"; then
        local icons=WhiteSur-dark
        [ $variant = Light ] && icons=WhiteSur
        cat > "$TMP/index.theme" <<EOF
[Desktop Entry]
Type=X-GNOME-Metatheme
Name=LiquidGlass-$variant
Comment=MacTahoe-$variant Cinnamon theme + liquid-glass-project overrides
Encoding=UTF-8

[X-GNOME-Metatheme]
GtkTheme=MacTahoe-$variant
MetacityTheme=MacTahoe-$variant
IconTheme=$icons
CursorTheme=WhiteSur-cursors
ButtonLayout=close,minimize,maximize:
EOF
        put "$TMP/index.theme" "$rel/index.theme"
    fi
}

# ---- patched third-party files --------------------------------------------------------------------

DOCK_UUID=centered-cinnamon-dock@mostlynick3
LAMP_UUID=CinnamonMagicLamp@klangman
BLUR_UUID=BlurCinnamon@klangman

# Upstream files we patch over (centered dock 1.2, Magic Lamp 5.6, Blur Cinnamon 2.7.1), then
# patched versions published earlier. Anything else is somebody's newer or own version.
declare -A ORIGINAL=(
    [$DOCK_UUID/6.4/extension.js]=acf58c68c0a1acb45c2c38aace4e9c632738436a15eb752629e7c375319c5cd8
    [$LAMP_UUID/5.6/extension.js]=53ed6b519f37ccacc13d87aa788953f376d5400af9d599e86cc6ceb00eb4e37c
    [$BLUR_UUID/6.0/CustomWidgets.py]=110bbbfe265d4d6fe5e6d78b12c9c5eb81d25684a2447d52dccb1e834620874a
    [$BLUR_UUID/6.0/corner.glsl]=9408d68845ca87dfe0aab8482c6231105adbc204a3dd9e4ceed9a56f7895789b
    [$BLUR_UUID/6.0/corner.js]=eface49402c527ddab6910c961a2a4c214c4cce877d0a6c11b7bf5988b648603
    [$BLUR_UUID/6.0/dual_filtering_down.glsl]=eae5b6e5354b789e66cc9c90474b69b5717a17254da420bc777db70a565e0202
    [$BLUR_UUID/6.0/dual_filtering_up.glsl]=2e579d611f081c4d602ab5038075b46b14976cb71972d2748eb1d4f0afed3668
    [$BLUR_UUID/6.0/dual_kawase_blur.js]=077b60bd4166a3265a3a900197f3374d4e7079fa354bf16e75828d62472e7537
    [$BLUR_UUID/6.0/effect_base.js]=2debc8b154684cad3a8c6b4b4b110236053b0bb6139f7015d1ceaab4f2f6101d
    [$BLUR_UUID/6.0/extension.js]=c68aaea71a9b4195133af2d64080099ccf3f62cf27c97d88b7fff9c4be9f1510
    [$BLUR_UUID/6.0/gaussian_blur.glsl]=2a624d524730f6f5a2c7d1982c9a68a96776720219f2d6509ddd613cada19c59
    [$BLUR_UUID/6.0/gaussian_blur.js]=299e104e6e8e41f8bba56eeb28f8d0e506f80a33bc6e1d2fcc51450382fa0f1b
    [$BLUR_UUID/6.0/monte_carlo_blur.glsl]=ab71bc1850d4fe61993f629e8026103846ac75b5226af684955865adad8de578
    [$BLUR_UUID/6.0/monte_carlo_blur.js]=7df2ea994eae805d31cd0f2baeaecc1dfb7ff4aba24e2e712165a816576683b2
    [$BLUR_UUID/6.0/refraction.glsl]=2fa32d5333d3e02cb06bc8b29428a7b9fb45da49b6327e0c1f526f7f4a37687a
    [$BLUR_UUID/6.0/refraction.js]=950c610e71a4e5c3886df1cff09dfd0a40ca71fd61922d4df7071a40d6294194
    [$BLUR_UUID/6.0/settings-schema.json]=766876dbfa38aeaf43d54ed765e47b8995c254c6db3c3dee6aba179fa05e2046
    [$BLUR_UUID/6.0/utils.js]=2d477ba26866feb02e48f524049d8cbb7f87d989a1537ff803dbdb18c26ed94f
    [$BLUR_UUID/metadata.json]=58bce674fedf9e2b9fb9fb2499a6313fc285c20ef0b3616745595239a03b0048
)
declare -A EARLIER=(
    [$DOCK_UUID/6.4/extension.js]=6f0f34a3db75b59db2a2c1b9370af1378c976cd341b5c407e17ac10fc797bdea
    [$LAMP_UUID/5.6/extension.js]=e9a594c1367ad2d8651291c643e37a638e8054de9c2a4233bd64f19a7fa92c4d
)

# May $H/$EXT/$1 be replaced by $2?
known_version() {
    local key=$1 src=$2 target=$H/$EXT/$1 have
    [ -f "$target" ] || return 0
    cmp -s "$src" "$target" && return 0
    have=$(sha "$target")
    [ "$have" = "${ORIGINAL[$key]:-}" ] && return 0
    [[ " ${EARLIER[$key]:-} " == *" $have "* ]] && return 0
    [ -f "$RECORD" ] && grep -qxF "$have  $EXT/$key" "$RECORD" && return 0
    grep -q 'liquid-glass patch' "$target"      # carries our own patch marker: an older build of ours
}

: > "$TMP/record"
# patch NAME UUID "relative paths" SOURCE...: all files of one extension or none of them.
patch_files() {
    local name=$1 uuid=$2 i rel src
    shift 2
    local rels=() sources=()
    while [ $# -gt 0 ]; do rels+=("$1"); sources+=("$2"); shift 2; done
    for i in "${!rels[@]}"; do
        if ! known_version "$uuid/${rels[$i]}" "${sources[$i]}"; then
            note "$name: ${rels[$i]} is a version this installer does not know, so nothing of $name was changed"
            return 0
        fi
    done
    for i in "${!rels[@]}"; do
        rel=$EXT/$uuid/${rels[$i]} src=${sources[$i]}
        put "$src" "$rel"
        printf '%s  %s\n' "$(sha "$src")" "$rel" >> "$TMP/record"
    done
}

# Blur Cinnamon 2.7.1 as its author published it (GPL-3.0), already patched, in $TMP/blur. System Settings
# only has the newest version, which the patch does not fit.
ADD_BLUR=0                                # 1: this run brings Blur Cinnamon, so it also enables it
unpack_blur() {
    local file
    python3 -I -m zipfile -e "$REPO/third-party/$BLUR_UUID-2.7.1.zip" "$TMP/blur" 2>/dev/null || return 1
    [ -f "$TMP/blur/$BLUR_UUID/metadata.json" ] || return 1
    while IFS= read -r file; do
        case $file in *LICENSE*) ;; *) cp "$1/$file" "$TMP/blur/$BLUR_UUID/${file#"$BLUR_UUID/"}" ;; esac
    done < <(files_in "$1")
}

install_patches() {
    if [ -f "$H/$EXT/$DOCK_UUID/6.4/extension.js" ]; then
        patch_files "Centered Cinnamon Dock" $DOCK_UUID 6.4/extension.js "$REPO/extensions/centered-cinnamon-dock-patched.js"
    else
        note "Centered Cinnamon Dock (6.4) is not installed: add it in System Settings > Extensions, then run this again"
    fi
    if [ -f "$H/$EXT/$LAMP_UUID/5.6/extension.js" ]; then
        patch_files "Magic Lamp Effect" $LAMP_UUID 5.6/extension.js "$REPO/extensions/magic-lamp-patched.js"
    else
        note "Magic Lamp Effect (5.6) is not installed: add it in System Settings > Extensions, then run this again"
    fi

    local patch=$REPO/extensions/blur-cinnamon-patched file args=()
    [ -d "$patch" ] || return 0
    local meta=$H/$EXT/$BLUR_UUID/metadata.json have=none
    if [ -f "$meta" ]; then
        have=other
        grep -qE '"version"[[:space:]]*:[[:space:]]*"2\.7\.1"' "$meta" && have=fits
    fi
    if [ $have = none ] || [ $have$WITH_BLUR = other1 ]; then
        if unpack_blur "$patch"; then
            mirror "$TMP/blur/$BLUR_UUID" "$EXT/$BLUR_UUID"
            ADD_BLUR=1
            [ $DRY = 1 ] || have=fits     # now the usual check and record below; a dry run has nothing to check
        else
            note "Blur Cinnamon 2.7.1 could not be unpacked from third-party/, so there is no glass"
        fi
    elif [ $have = other ]; then
        note "Blur Cinnamon is not version 2.7.1, so it was left as it is and the glass is not installed. 2.7.1 is in this package: ./install.sh --blur puts it in place"
    fi
    if [ $have = fits ]; then
        while IFS= read -r file; do
            case $file in
                *LICENSE*) ;;            # the original folder has it already
                *NOTICE*|*README*) put "$patch/$file" "$EXT/$BLUR_UUID/${file#"$BLUR_UUID/"}" ;;
                *) args+=("${file#"$BLUR_UUID/"}" "$patch/$file") ;;
            esac
        done < <(files_in "$patch")
        patch_files "Blur Cinnamon" $BLUR_UUID "${args[@]}"
    fi
}

write_record() {
    [ $DRY = 0 ] && [ -s "$TMP/record" ] || return 0
    cmp -s "$TMP/record" "$RECORD" && return 0
    mkdir -p "$STATE"
    cp "$TMP/record" "$RECORD"
}

# ---- settings (needs the running session) ---------------------------------------------------------

# Cinnamon only creates an extension's settings file when it first loads it; on a fresh system make it
# from the schema so the presets have something to write into.
seed_settings() {                        # seed_settings HOME UUID SCHEMA
    local out=$1/$SPICES/$2/$2.json
    [ -f "$3" ] && [ ! -f "$out" ] || return 0
    mkdir -p "$(dirname "$out")"
    python3 -I - "$3" "$out" <<'EOF'
import json, sys
schema = json.load(open(sys.argv[1]))
for entry in schema.values():
    if isinstance(entry, dict) and 'default' in entry:
        entry['value'] = entry['default']
json.dump(schema, open(sys.argv[2], 'w'), indent=4)
EOF
}

run_writers() {                          # run_writers HOME
    local home=$1
    local blur=$home/$EXT/$BLUR_UUID
    if [ -f "$home/$EXT/$DOCK_UUID/6.4/settings-schema.json" ] && [ -f "$REPO/scripts/dock-settings.py" ]; then
        HOME=$home python3 -I "$REPO/scripts/dock-settings.py" > "$TMP/writer.log" 2>&1 ||
            note "dock settings were not written: $(tail -n 1 "$TMP/writer.log")"
    fi
    if [ -d "$blur" ] && [ -f "$REPO/scripts/glass-preset" ]; then
        seed_settings "$home" $BLUR_UUID "$(printf '%s\n' "$blur"/*/settings-schema.json | tail -n 1)"
        cp "$REPO/scripts/glass-preset" "$TMP/glass-preset"
        chmod 755 "$TMP/glass-preset"
        # an update keeps the preset chosen last ("original" is not remembered), and never touches a look made in the Liquid Glass panel
        local preset=1984 chosen=$H/.local/state/glass-preset/current
        [ ! -s "$chosen" ] || preset=$(head -n 1 "$chosen")
        HOME=$home "$TMP/glass-preset" "$preset" --keep-look > "$TMP/writer.log" 2>&1 ||
            note "the glass preset was not applied: $(tail -n 1 "$TMP/writer.log")"
    fi
}

changed_settings() {                     # settings files under $1 that differ from before the run
    local file
    while IFS= read -r file; do
        [[ $file == *.json ]] || continue
        cmp -s "$1/$file" "$TMP/spices/$file" 2>/dev/null || echo "$file"
    done < <(files_in "$1")
}

# A stand-in "gsettings", first in PATH for the writers of a dry run: reading goes to the real session, so
# they see the real theme and panel heights; writing is only noted in $TMP/dry-keys.
dry_gsettings() {
    local real name
    real=$(command -v gsettings) || return 0
    mkdir -p "$TMP/bin"
    {
        echo '#!/bin/bash'
        echo 'case ${1:-} in'
        printf '    set|reset|reset-recursively) shift; echo "$*" >> %q; exit 0 ;;\n' "$TMP/dry-keys"
        echo 'esac'
        for name in HOME XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME GSETTINGS_BACKEND DBUS_SESSION_BUS_ADDRESS; do
            if [ -n "${!name+x}" ]; then printf 'export %s=%q\n' "$name" "${!name}"; else echo "unset $name"; fi
        done
        printf 'exec %q "$@"\n' "$real"
    } > "$TMP/bin/gsettings"
    chmod 755 "$TMP/bin/gsettings"
}

write_settings() {
    local file schema key value
    if [ $DRY = 1 ]; then                # let the writers work on a copy, away from the session
        local copy=$TMP/dry
        mkdir -p "$copy/.config" "$copy/$EXT"
        [ -d "$TMP/spices" ] && mkdir -p "$copy/.config/cinnamon" && cp -a "$TMP/spices" "$copy/$SPICES"
        for file in $DOCK_UUID $BLUR_UUID; do
            [ -d "$H/$EXT/$file" ] && cp -a "$H/$EXT/$file" "$copy/$EXT/"
        done
        dry_gsettings                    # before the environment below, which it undoes for reading
        (export PATH="$TMP/bin:$PATH" GSETTINGS_BACKEND=memory DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent
         export XDG_CONFIG_HOME=$copy/.config XDG_DATA_HOME=$copy/.local/share XDG_STATE_HOME=$copy/.local/state
         NOTES=()
         run_writers "$copy"
         printf '%s\n' "${NOTES[@]}" > "$TMP/dry-notes")
        while IFS= read -r file; do [ -n "$file" ] && note "$file"; done < "$TMP/dry-notes"
        while IFS= read -r file; do
            CHANGES=$((CHANGES + 1))
            echo "would set  ~/$SPICES/$file"
        done < <(changed_settings "$copy/$SPICES")
        if [ -f "$TMP/dry-keys" ]; then
            while read -r schema key value; do
                CHANGES=$((CHANGES + 1))
                echo "would set  $schema $key $value"
            done < "$TMP/dry-keys"
        fi
        return 0
    fi
    gsettings list-recursively org.cinnamon > "$TMP/keys-before" 2>/dev/null || true
    run_writers "$H"
    gsettings list-recursively org.cinnamon > "$TMP/keys-after" 2>/dev/null || true
    # a writer may also set a Cinnamon key (the height of the top bar): remember what it was
    if [ -s "$TMP/keys-before" ] && [ -s "$TMP/keys-after" ]; then
        while read -r schema key value; do
            CHANGES=$((CHANGES + 1))
            ensure_backup
            record setting "$schema $key" "$value"
        done < <(grep -vxFf "$TMP/keys-after" "$TMP/keys-before")
    fi
    while IFS= read -r file; do
        CHANGES=$((CHANGES + 1))
        ensure_backup
        if [ -f "$TMP/spices/$file" ]; then
            mkdir -p "$BACKUP/files/$SPICES/$(dirname "$file")"
            cp -a "$TMP/spices/$file" "$BACKUP/files/$SPICES/$file"
            record replaced "$SPICES/$file" "$(sha "$H/$SPICES/$file")"
        else
            [ -d "$TMP/spices/$(dirname "$file")" ] || record dir "$SPICES/$(dirname "$file")"
            record created "$SPICES/$file" "$(sha "$H/$SPICES/$file")"
        fi
    done < <(changed_settings "$H/$SPICES")
}

SESSION=glass-session@liquid-glass
PLAN_SESSION=0                            # 1: the enabled list will hold $SESSION after this run

# Add our extensions to the enabled list. The order of the others stays; Blur Cinnamon keeps its place
# at the front and the wallpaper goes after it, so the glass is drawn over the moving picture.
enable_extensions() {
    command -v gsettings >/dev/null && gsettings writable org.cinnamon enabled-extensions >/dev/null 2>&1 ||
        { note "Cinnamon settings not found: enable the extensions yourself"; return 0; }
    local ours=() dir current result new added
    [ $ADD_BLUR = 0 ] || ours+=("$BLUR_UUID")
    for dir in "$REPO"/extensions/*@*/; do
        [ -f "${dir}extension.js" ] && ours+=("$(basename "$dir")")
    done
    current=$(gsettings get org.cinnamon enabled-extensions)
    result=$(python3 -I - "$current" "${ours[@]}" <<'EOF'
import ast, sys
enabled = ast.literal_eval(sys.argv[1].replace('@as ', ''))
result, added = list(enabled), []
blur, wall = 'BlurCinnamon@klangman', 'glass-wallpaper@liquid-glass'
for uuid in sys.argv[2:]:
    if uuid not in result:
        added.append(uuid)
        if uuid == blur:
            result.insert(0, uuid)
        elif uuid == wall and blur in result:
            result.insert(result.index(blur) + 1, uuid)
        else:
            result.append(uuid)
if wall in result and blur in result and result.index(wall) < result.index(blur):
    result.remove(wall)
    result.insert(result.index(blur) + 1, wall)
print(repr(result) if result != enabled else '')
print(' '.join(added))
EOF
)
    new=$(sed -n 1p <<< "$result")
    added=$(sed -n 2p <<< "$result")
    [[ ${new:-$current} != *"'$SESSION'"* ]] || PLAN_SESSION=1
    [ -n "$new" ] || return 0
    CHANGES=$((CHANGES + 1))
    if [ $DRY = 1 ]; then echo "would enable  ${added:-(reorder extensions)}"; return 0; fi
    ensure_backup
    local uuid
    for uuid in $added; do record enabled "$uuid"; done
    gsettings set org.cinnamon enabled-extensions "$new"
}

# ---- the two helpers that used to start at login ------------------------------------------------------

# Will glass-session be running in this home's Cinnamon? Without it the helpers are still needed, or
# standby, automatic sleep and the LocalSend drop would silently be gone from the next login.
session_will_run() {
    [ $FILES_ONLY = 0 ] || return 1
    if [ $DRY = 1 ]; then [ $PLAN_SESSION = 1 ]; return; fi
    [[ $(gsettings get org.cinnamon enabled-extensions 2>/dev/null) == *"'$SESSION'"* ]]
}

retire_autostart() {
    [ -f "$REPO/extensions/$SESSION/extension.js" ] || return 0
    local name entry
    for name in glass-idle glass-localsend-drop; do
        entry=.config/autostart/$name.desktop
        { [ -f "$H/$entry" ] && grep -qE "^Exec=.*$name" "$H/$entry"; } || continue
        # a test home has no session of its own to ask
        if [ $OTHER_HOME = 0 ] && ! session_will_run; then
            note "kept ~/$entry: glass-session is not known to be enabled, so its helper still starts at login"
            continue
        fi
        remove "$entry"
    done
}

# ---- run ------------------------------------------------------------------------------------------

[ $DRY = 1 ] && echo "Dry run: nothing is written."
install_programs
install_xlets
build_theme Dark
build_theme Light
install_patches
write_record

if [ $FILES_ONLY = 0 ]; then
    write_settings
    enable_extensions
fi
retire_autostart                          # last: it depends on what got enabled

if [ $CHANGES -gt 0 ] && [ $DRY = 0 ] && [ $OTHER_HOME = 0 ]; then
    [ -f "$H/.local/share/icons/hicolor/icon-theme.cache" ] &&
        gtk-update-icon-cache -f -t "$H/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

# A fresh account only gets ~/.local/bin into PATH at the next login, because the folder did not exist before
if [ $OTHER_HOME = 0 ] && [[ ":$PATH:" != *":$H/$BIN:"* ]]; then
    note "~/$BIN is not in your PATH yet: log out and in once, or write ~/$BIN/glass-appearance and so on"
fi

[ ${#NOTES[@]} -eq 0 ] || printf 'note: %s\n' "${NOTES[@]}" | awk '!seen[$0]++'
if [ $CHANGES = 0 ]; then
    echo "Nothing to change: everything is already in place."
elif [ $DRY = 1 ]; then
    echo "$CHANGES change(s) would be made."
else
    echo "$CHANGES change(s) made. What was there before: $BACKUP"
    if [ $FILES_ONLY = 0 ]; then
        echo "To load them, restart Cinnamon:"
        echo "  dbus-send --session --dest=org.Cinnamon --type=method_call /org/Cinnamon org.Cinnamon.RestartCinnamon boolean:false"
    fi
fi
