#!/bin/bash
# make-release.sh: pack the committed state for a GitHub release, and try the package out.
#   bash scripts/make-release.sh [OUT_DIR, default dist]
# It writes linux-mint-1984.zip, linux-mint-1984.tar.gz and SHA256SUMS. The names carry no version, so
# https://github.com/Nandaffa631/linux-mint-1984/releases/latest/download/linux-mint-1984.zip always works.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=${1:-dist}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT

[ -z "$(git status --porcelain --untracked-files=no)" ] || echo "note: uncommitted changes are not in the package" >&2
for kind in zip tar.gz; do
    git archive --format=$kind --prefix=linux-mint-1984/ -o "$OUT/linux-mint-1984.$kind" HEAD
done
(cd "$OUT" && sha256sum linux-mint-1984.zip linux-mint-1984.tar.gz > SHA256SUMS)

# what somebody who downloads it does first, in a home that is thrown away
for kind in zip tar.gz; do
    mkdir -p "$T/$kind/home"
    case $kind in
        zip) python3 -c 'import sys, zipfile; [z.extract(i, sys.argv[2]) for z in [zipfile.ZipFile(sys.argv[1])] for i in z.infolist()]' \
                 "$OUT/linux-mint-1984.zip" "$T/$kind" ;;
        *) tar -xf "$OUT/linux-mint-1984.$kind" -C "$T/$kind" ;;
    esac
    GLASS_HOME=$T/$kind/home bash "$T/$kind/linux-mint-1984/install.sh" --files-only > "$T/log" 2>&1 \
        || { cat "$T/log"; echo "the $kind package does not install" >&2; exit 1; }
    [ -f "$T/$kind/home/.local/share/cinnamon/extensions/glass-wallpaper@liquid-glass/extension.js" ] \
        || { echo "the $kind package installs no wallpaper extension" >&2; exit 1; }
    echo "ok  linux-mint-1984.$kind, $(du -h "$OUT/linux-mint-1984.$kind" | cut -f1), installs from a fresh download"
done
