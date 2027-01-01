# Linux Mint 1984: inventory

Components, versions, sources and licences as of 2027-01-01. Versions of this project's parts come from the repository; versions of third-party parts are the ones on the reference machine.

Reference machine: Linux Mint 22.3, Cinnamon 6.6.9, X11, AMD RX 580, 1366x768 screen. Install and removal are described in [README.md](README.md). File names under `extensions/` and the `@liquid-glass` UUIDs keep the project's earlier name.

## Parts of this project

| Name | Version | In the repository | Installed to |
|---|---|---|---|
| Big Brother Eye (extension) | 1.4 | `extensions/big-brother-eye@liquid-glass` | `~/.local/share/cinnamon/extensions/` |
| Glass Motion (extension) | 1.3 | `extensions/glass-motion@liquid-glass` | same |
| Glass Session (extension) | 1.0 | `extensions/glass-session@liquid-glass` | same |
| Glass Wallpaper (extension) | 1.2 | `extensions/glass-wallpaper@liquid-glass` | same |
| Mac Dock FX (extension) | 1.15 | `extensions/mac-dock-fx@liquid-glass` | same |
| Windows Keys (extension) | 1.0 | `extensions/windows-keys@liquid-glass` | same |
| Control Center (applet) | 1.2 | `applets/control-center@liquid-glass` | `~/.local/share/cinnamon/applets/` |
| Glass Widgets (desklet) | 1.5 | `desklets/glass-widgets@liquid-glass` | `~/.local/share/cinnamon/desklets/` |
| Liquid Glass panel | | `apps/glass-control` | `~/.local/bin`; the look is in `~/.config/liquid-glass/look.json` |
| Widgets app | | `apps/glass-widgets-editor` | `~/.local/bin`, `~/.local/share/glass-widgets/` |
| Ministry of Truth | | `apps/ministry-of-truth` | `~/.local/bin` |
| StandBy | | `scripts/glass-standby`, `standby/` | `~/.local/bin`, `~/.local/share/glass-standby/` |
| Command line tools | | `scripts/glass-*` | `~/.local/bin` |
| Shell themes LiquidGlass-Dark and -Light | | `theme/liquidglass-overrides*.css` | `~/.themes/`, built from MacTahoe at install time |
| Lock screen style | | `theme/lockscreen-gtk.css` | `~/.config/gtk-3.0/gtk.css`, only if you have none |

## Third-party extensions

| Name | Version | Licence | Source | What the project does with it |
|---|---|---|---|---|
| Blur Cinnamon | 2.7.1 | GPL-3.0 (lens code partly from Blur My Shell) | https://github.com/klangman/BlurCinnamon | 2.7.1 unchanged in `third-party`; patched: `extensions/blur-cinnamon-patched` (changes listed in its `NOTICE`) |
| Centered Cinnamon Dock | 1.2 | GPL-3.0 | https://github.com/linuxmint/cinnamon-spices-extensions/tree/master/centered-cinnamon-dock@mostlynick3 | patched: `extensions/centered-cinnamon-dock-patched.js` |
| Magic Lamp Effect | 1.0.0 (commit `886a883`, folder `5.6`) | GPL-3.0 or later | https://github.com/klangman/CinnamonMagicLamp | patched: `extensions/magic-lamp-patched.js` |
| Rounded Corners | 1.0.2 | GPL-3.0 | https://github.com/klangman/CinnamonRoundedCorners | used as is, optional |
| Compiz windows effect | 2 | GPL-3.0 | https://github.com/linuxmint/cinnamon-spices-extensions | used as is, optional |

## Themes, icons, cursor, font

| Name | Version or commit | Licence | Source |
|---|---|---|---|
| MacTahoe GTK and window theme | `1e45e19` | MIT | https://github.com/vinceliuice/MacTahoe-gtk-theme |
| WhiteSur icon theme | `73d8040` | GPL-3.0 | https://github.com/vinceliuice/WhiteSur-icon-theme |
| WhiteSur cursors | `e190baf` | GPL-3.0 | https://github.com/vinceliuice/WhiteSur-cursors |
| Inter and Inter Display | 4.0 (`fonts-inter`) | OFL | https://rsms.me/inter |
| Menu eye and logo icons | written for this project | | `theme/icons/` |

## Programs the project calls

| Name | Version on the reference machine | Used by |
|---|---|---|
| ffmpeg | 6.1.1 | GIF and video wallpapers |
| GStreamer tools and good plugins | 1.24.2 | video wallpaper playback |
| zenity | 3.44.2 | the picker's file dialog |
| python3-xlib | 0.33 | `glass-idle` |
| WebKitGTK 4.1 (`gir1.2-webkit2-4.1`) | 2.52.6 | StandBy, Widgets app |
| GameMode | 1.8.1 | Gaming Mode |
| LocalSend | 1.19.0 | LocalSend card |
| Ollama | not recorded | Ministry of Truth |

## System changes on the reference machine only

These need sudo and are not made by `install.sh`.

| File | Purpose | Undo |
|---|---|---|
| `/etc/udev/rules.d/90-liquid-glass-ignore-dead-disk.rules` | ignores a dead disk that stopped suspend | remove the file, reboot |
| `/usr/lib/systemd/system-sleep/liquid-glass-gpu-fan` | restores automatic GPU fan control after sleep | remove the file |
| cups-browsed, touchegg, ModemManager, kerneloops off; cups started on demand | saves memory | `scripts/stage26-ram-trim-rollback.sh` |

## Backups

`install.sh` keeps them in `~/.local/state/mint1984/`, and `uninstall.sh` restores them. The older per-stage backups of the reference machine are in `backup/`, which is not in the repository; see [docs/build-journal.md](docs/build-journal.md).
