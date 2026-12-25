#!/bin/bash
# Make Linux skip the SATA port of a broken disk, so booting and waking up do not wait for it.
#
# On the reference machine a Seagate ST9500325AS reports 0 sectors. The kernel retries its port for about
# a minute at every boot. This adds one kernel option, ahci.mask_port_map, which leaves that single port
# out; every other disk stays as it is. It works from the next boot on.
#
#   scripts/skip-dead-disk.sh --dry-run   show what would be done, change nothing
#   scripts/skip-dead-disk.sh             do it (asks for your sudo password)
#   scripts/skip-dead-disk.sh --check     after a reboot: is it active, and how long did the boot take
#   scripts/skip-dead-disk.sh --undo      take it back out
#
# MODEL=... picks another disk model. Move the disks to other SATA sockets? Run --undo first.
set -euo pipefail
export LC_ALL=C

MODEL=${MODEL:-ST9500325AS}
CFG=/etc/default/grub.d/60-skip-dead-disk.cfg
die() { echo "skip-dead-disk: $*" >&2; exit 1; }

case ${1:-} in
    --dry-run|"") ;;
    --check)
        echo "option in this boot: $(grep -o 'ahci.mask_port_map=[^ ]*' /proc/cmdline || echo none)"
        echo "used by the driver:  $(cat /sys/module/ahci/parameters/mask_port_map 2>/dev/null || echo unknown)"
        journalctl -k -b --no-pager -o cat | grep -i 'masking port_map' || true
        systemd-analyze 2>/dev/null | head -n 1 || true
        lsblk -d -o NAME,SIZE,MODEL
        echo
        if grep -q 'ahci.mask_port_map=' /proc/cmdline; then
            [ -e "$CFG" ] && echo "RESULT: active." || echo "RESULT: active now, but taken out again from the next boot on."
        elif [ -e "$CFG" ]; then
            echo "RESULT: installed, but this boot started before that. Restart, then check again."
        else
            echo "RESULT: not installed. Run scripts/skip-dead-disk.sh first, then restart."
        fi
        exit 0 ;;
    --undo)
        [ -e "$CFG" ] || die "nothing to undo, $CFG does not exist"
        sudo rm "$CFG"
        sudo update-grub
        echo "Removed. The disk is looked for again from the next boot on."
        exit 0 ;;
    *) die "unknown option $1" ;;
esac

[ -e "$CFG" ] && die "$CFG exists already; use --check or --undo"
modinfo -F parm ahci 2>/dev/null | grep -q '^mask_port_map:' || die "this kernel has no ahci.mask_port_map option"

# Which port? The kernel names it when it finally reads the disk's model.
log=$(journalctl -k -b --no-pager -o cat)
ports=$(grep -oE "^ata[0-9]+\.[0-9]+: ATA-[0-9]+: $MODEL," <<< "$log" | grep -oE '^ata[0-9]+' | sort -u || true)
[ -n "$ports" ] || die "no $MODEL found in this boot's kernel log"
[ "$(wc -l <<< "$ports")" = 1 ] || die "more than one $MODEL: $(tr '\n' ' ' <<< "$ports")"
port=$ports
grep -qE "^$port\.[0-9]+: 0 sectors" <<< "$log" || die "$MODEL on $port reports a size, so it is not dead; nothing done"

path=$(readlink -f "/sys/class/ata_port/$port")
pci=$(grep -oE '[0-9a-f]{4}:[0-9a-f]{2}:[0-9a-f]{2}\.[0-9]/ata' <<< "$path" | tail -n 1 | cut -d/ -f1)
number=$(cat "/sys/class/ata_port/$port/port_no")          # counts from 1 on each controller
[ -n "$pci" ] && [[ $number =~ ^[0-9]+$ ]] && [ "$number" -ge 1 ] && [ "$number" -le 32 ] || die "cannot place $port"
[ "$(basename "$(readlink -f "/sys/bus/pci/devices/$pci/driver")")" = ahci ] || die "$port is not on an AHCI controller"

# No usable disk may sit on that port.
while read -r name size; do
    disk=$(readlink -f "/sys/block/$name")
    if [[ $disk == *"/$port/"* ]] && [ "$size" != 0 ]; then
        die "/dev/$name works and is on $port; nothing done"
    fi
done < <(lsblk -d -b -n -o NAME,SIZE)

mask=$(printf '0x%08x' $(( 0xffffffff & ~(1 << (number - 1)) )))     # a set bit keeps a port
option="ahci.mask_port_map=$pci=$mask"

echo "broken disk:  $MODEL on $port (socket $number of controller $pci), 0 sectors"
echo "stays usable:"
while read -r name size model; do
    where=$(readlink -f "/sys/block/$name" | grep -oE '/ata[0-9]+/' | tr -d / || true)
    echo "  /dev/$name  $size  $model  ${where:-(not SATA)}"
done < <(lsblk -d -n -o NAME,SIZE,MODEL)
echo "kernel option: $option"

line="GRUB_CMDLINE_LINUX_DEFAULT=\"\$GRUB_CMDLINE_LINUX_DEFAULT $option\""
if [ "${1:-}" = --dry-run ]; then
    echo "would write $CFG:"
    echo "  $line"
    echo "would run update-grub. Nothing was changed."
    exit 0
fi

printf '%s\n' "# Written by skip-dead-disk.sh: leaves out the SATA port of a broken $MODEL ($port)." \
    "# Undo: scripts/skip-dead-disk.sh --undo" "$line" | sudo tee "$CFG" > /dev/null
if ! sudo update-grub; then
    sudo rm -f "$CFG"
    die "update-grub failed; the change was taken back"
fi
if sudo grep -qF "$option" /boot/grub/grub.cfg; then
    echo "Done. Restart the computer when it suits you, then run: scripts/skip-dead-disk.sh --check"
else
    sudo rm -f "$CFG"
    sudo update-grub
    die "the option did not reach /boot/grub/grub.cfg; the change was taken back"
fi
