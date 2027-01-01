![Linux Mint 1984](docs/banner.png)

# Linux Mint 1984

A look for Linux Mint 22.3 (Cinnamon 6.6, X11), inspired by Orwell's *Nineteen Eighty-Four* and built on liquid glass. It adds a floating glass top bar and dock, glass menus, an eye on the menu button that watches the pointer, live wallpapers and a StandBy clock. Everything `install.sh` writes goes into your home folder, and `uninstall.sh` puts back what was there.

The project was first called Liquid Glass for Linux Mint Cinnamon. File names under `extensions/` and the `@liquid-glass` UUIDs keep that name, so existing installs keep working.

![The desktop](docs/images/desktop.png)

![Control Center on glass](docs/images/menu.png)

![The wallpaper picker](docs/images/wallpapers.png)

These three pictures are from 1984.2. Since 1984.3 the glass is clearer and bends what is behind it, see [Appearance](#appearance).

![The moods of the menu eye](docs/eye-sheet.png)

## Requirements

It was built on one machine (AMD RX 580, 1366x768 screen). Wayland is not supported.

| Needed | Version or note | Used for |
|---|---|---|
| Linux Mint, Cinnamon, X11 | 22.3, 6.6 | everything |
| [Blur Cinnamon](https://github.com/klangman/BlurCinnamon) | 2.7.1 exactly, comes with this package | the glass |
| Centered Cinnamon Dock (Spices) | 1.2 | the dock and the floating bar |
| Magic Lamp Effect (Spices) | 5.6 folder, version 1.0.0 | minimize into the dock |
| [MacTahoe GTK theme](https://github.com/vinceliuice/MacTahoe-gtk-theme) | Dark and Light, in `~/.themes` | app, window and shell themes |
| [WhiteSur icons](https://github.com/vinceliuice/WhiteSur-icon-theme) and [cursors](https://github.com/vinceliuice/WhiteSur-cursors) | `WhiteSur`, `WhiteSur-dark`, `WhiteSur-cursors` | icons and pointer |
| Rounded Corners, Compiz windows effect (Spices) | optional | window corners, wobbly windows |

Packages:

```bash
sudo apt install ffmpeg zenity gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
    python3-gi-cairo python3-xlib gir1.2-webkit2-4.1
```

ffmpeg and GStreamer are for GIF and video wallpapers, zenity for the file dialog, WebKit for StandBy and the Widgets app. Three parts need more:

| Part | Needs |
|---|---|
| Gaming Mode switching by itself | `gamemode` |
| LocalSend card | [LocalSend](https://localsend.org) unpacked in `~/.local/opt/localsend_app` |
| Ministry of Truth | [Ollama](https://ollama.com) with a model named `minitrue` |

## Install

1. In System Settings > Extensions, download and enable Centered Cinnamon Dock and Magic Lamp Effect. When the dock asks which panels to turn into a dock, press Skip. Leave Blur Cinnamon out: System Settings offers a newer version, and the one the glass needs is in this package.
2. Install the MacTahoe theme and the WhiteSur icons and cursors as their pages describe.
3. Set up two panels. The bottom one holds the grouped window list and becomes the dock. The top one holds the menu, the clock and the status icons. Turn panel auto-hide off.
4. Run the installer.

Download [linux-mint-1984.zip](https://github.com/Nandaffa631/linux-mint-1984/releases/latest/download/linux-mint-1984.zip), unpack it and open a terminal in the folder (or clone the repository):

```bash
bash install.sh --dry-run    # only says what would change
bash install.sh
```

5. Restart Cinnamon (Ctrl+Alt+Esc).
6. Run `~/.local/bin/glass-appearance dark` (or `light`) to select the themes and icons. Pick `WhiteSur-cursors` in System Settings > Themes.
7. Add the Control Center applet (System Settings > Applets) and the Glass Widgets desklet (System Settings > Desklets).
8. Log out and in once. From then on the `glass-*` commands work without the `~/.local/bin/` in front.

If you already have Blur Cinnamon in another version, `bash install.sh --blur` replaces it with 2.7.1, and `uninstall.sh` brings yours back. Do not update Blur Cinnamon in System Settings afterwards: the glass is a patch for 2.7.1. If it happened, run `bash install.sh --blur` again.

The installer copies the programs, extensions, applet and desklet, builds the `LiquidGlass-Dark` and `LiquidGlass-Light` shell themes, patches the three third-party extensions, writes the dock and glass settings and enables its own extensions. It can be run again at any time. A third-party file in a version it does not know is left alone, and it says so. It adds a lock screen style only if you have no `~/.config/gtk-3.0/gtk.css` of your own.

The installer does not set up panels, add the applet or desklet, or set Cinnamon's keyboard shortcuts.

After installing, the computer shows StandBy after 15 idle minutes and sleeps after 60. See [StandBy and sleep](#standby-and-sleep) to change that.

## Uninstall

```bash
./uninstall.sh --dry-run          # only says what would be restored
./uninstall.sh                    # back to how it was before the first install
./uninstall.sh --list             # the backups there are
./uninstall.sh --to backup-NAME   # undo from that backup on
```

Backups are in `~/.local/state/mint1984/`. A file you changed after installing is copied aside before it is restored. A third-party extension that changed since the install, for example through an update, is not touched. Your copied wallpapers stay in `~/.local/share/glass-wallpaper`. Restart Cinnamon afterwards.

## What is included

| Part | What it does | Where |
|---|---|---|
| Glass | One recipe for dock, bar, menus, tooltips, notifications, OSD, Alt+Tab, widgets and dialogs | `extensions/blur-cinnamon-patched`, `scripts/glass-preset` |
| Dock | Centered pill, icons grow under the pointer, launch hop, dots under open apps, hides over maximised windows | `extensions/mac-dock-fx@liquid-glass`, dock patch |
| Top bar | A pill that floats below the screen edge and leans towards the pointer | `extensions/mac-dock-fx@liquid-glass` |
| Motion | The glass gives a little when something opens, lands, is pressed or the pointer comes in. Only the Ministry of Truth widget ripples | `extensions/mac-dock-fx@liquid-glass` |
| Window animations | Open, close, maximize, tile; minimize into the dock icon | `extensions/glass-motion@liquid-glass`, Magic Lamp patch |
| Menu eye | An eye on the menu button, see below | `extensions/big-brother-eye@liquid-glass` |
| Wallpapers | Three live scenes, your own pictures, GIFs and videos, a picker | `extensions/glass-wallpaper@liquid-glass`, `scripts/glass-wallpaper` |
| Session | StandBy, sleep and the LocalSend drop target without waiting helper programs | `extensions/glass-session@liquid-glass` |
| Control Center | Quick switches and volume | `applets/control-center@liquid-glass` |
| Liquid Glass | The look of the glass, changed while you watch | `apps/glass-control`, `extensions/blur-cinnamon-patched/6.0/live.js` |
| Widgets | Clock, calendar, system, now playing, LocalSend, Ministry of Truth | `desklets/glass-widgets@liquid-glass`, `apps/glass-widgets-editor` |
| StandBy | Full screen clock with six faces | `scripts/glass-standby`, `standby/` |
| Ministry of Truth | A small local helper on Ollama | `apps/ministry-of-truth` |
| Windows shortcuts | A few keys Cinnamon has no setting for | `extensions/windows-keys@liquid-glass` |
| Themes | Light and dark | `theme/` |
| Tests | Run without touching the desktop | `tests/` |

### The menu eye

The pupil follows the pointer anywhere on the screen. It blinks, opens wider when the pointer is near, and looks around if the pointer stays still while you type. It turns red and frowns while the menu is open, and goes half-lidded while Gaming Mode is on. It stops after five seconds without input, when it is covered and on the lock screen.

### The glass

Every surface is one drop of clear glass, drawn by one shader (`extensions/blur-cinnamon-patched/6.0/refraction.glsl`). The body magnifies what is behind it a little. In the last pixels before the edge the picture folds over and its colours part. A lamp at the top left leaves a stroke of light in the rim, and the light it gathers comes out at the opposite corner, orange on one side and blue on the other. Its strength and colour come from the scene behind the glass, so a searchlight passing by lights it up.

The glass answers the pointer: it bends where the pointer comes in, swells under it, sinks when you press, and its light leans after it. The slider Reaction says how much. The dock does not bend for the pointer, its icons already rise to it. Only the widget of the Ministry of Truth is water, and ripples where you touch it.

Text stays readable over most pictures: under it the brightness is held on the readable side, at 4.5:1 or better over white, black, grey and orange in every setting (`tests/glass-shader-check.py`). Over a strong red or magenta in dark mode it can fall to about 3:1, and coloured labels such as the date can be lower too.

## Everyday use

### Keyboard

These work after installing. Super is the Windows key.

| Keys | Action |
|---|---|
| Super | App menu (Cinnamon default) |
| Super+D | Show the desktop (Cinnamon default) |
| Super+Down | Restore the window, or minimize it |
| Super+M / Super+Shift+M | Minimize all / bring them back |
| Super+A | Control Center (add the applet first) |
| Super+I | System Settings |
| Ctrl+Shift+Esc | System Monitor |
| Ctrl+Alt+Esc | Restart Cinnamon, for when the screen is stuck |

The reference machine also has the keys below. The installer does not set them. Set them in System Settings > Keyboard, or read and run `scripts/history/stage31-windows-keys.sh`, which expects the repository in `~/liquid-glass-project`.

| Keys | Action |
|---|---|
| Super+Space / Super+S | Search apps |
| Super+Shift+S / PrtSc | Screenshot of an area to the clipboard |
| Super+PrtSc / Alt+PrtSc | Whole screen to a file / window to the clipboard |
| Super+L | Lock the screen |
| Super+W | Show the desktop widgets |
| Super+R | Run dialog |
| Super+Up | Maximize |
| Super+Tab / Ctrl+Super+Left or Right | All windows / switch workspace |
| Super+Alt+L | Looking Glass, Cinnamon's debugger |

### Appearance

```bash
glass-appearance light | dark | toggle | status
```

For the glass itself open Liquid Glass, from its tile in Control Center or from the menu. Pick a preset or move one of the nine sliders, and the whole desktop follows while you drag. The panel is glass too, and what you leave it at is kept. Double-click a slider to put it back.

The same presets work from a terminal:

```bash
glass-preset 1984 | marble | bubble | water | frosted | original | status
```

![The five presets](docs/images/presets.png)

The five presets on one widget over the Searchlights wallpaper, drawn by the shader of the glass itself (`tests/glass-look.py`).

`1984` is the default, `marble` is the thickest and bends the most, `bubble` is clear, bends little and has soap colours, `water` swells the most under the pointer, `frosted` is milky. For the milkier glass of 1984.2, set Milkiness to 30 in the panel. `original` returns the values from before the first switch. `liquid` and `classic` from earlier versions still work and mean `water` and `frosted`.

### Wallpapers

Open the picker from the Wallpaper tile in Control Center, from "Choose Wallpaper…" in the desktop's right-click menu, or with `glass-wallpaper pick`. Add a file with the plus tile or drag it onto the picker. Left and Right move, Enter chooses, Delete removes one of your own, Esc closes.

```bash
glass-wallpaper set NAME|FILE    # a live scene, one of yours, or a new file
glass-wallpaper list
glass-wallpaper import FILE      # add without showing it
glass-wallpaper next
glass-wallpaper pause | resume
glass-wallpaper status
glass-wallpaper doctor           # why it is, or is not, showing
glass-wallpaper remove ID        # restore ID brings it back for a while
```

The live scenes are `searchlights`, `iris` and `smoke`, each with a day and a night version. A picture of yours that you set from anywhere (the picker, System Settings, the file manager) is copied to `~/.local/share/glass-wallpaper`, so it survives a restart, a moved file or an unplugged drive. Pictures that come with Mint are used where they are, and nothing is copied while the wallpaper slideshow is on. GIFs and videos are converted once; only the first 20 seconds are used, at 30 frames a second or less.

Live wallpapers stand still when windows hide them (one that is maximised or full screen, or two tiled halves), on the lock screen, in Gaming Mode and when animations are off. They run at 15 to 20 frames a second, and at 30 while the eye turns or blinks, and the glass above them shows the same moment in every frame. The login screen is not changed.

### StandBy and sleep

Start StandBy with `glass-standby`, the Control Center tile or the button in the power dialog. Left and Right or the scroll wheel change the face. Any other key, a click or moving the mouse leaves. The power dialog's Suspend button is renamed Sleep.

The automatic StandBy and sleep do not happen while a video or app blocks idle, a full screen window is focused or Gaming Mode is on. Sleep also waits for large downloads. The times are in `~/.config/glass-standby/config.json`:

```json
{ "standby_min": 15, "sleep_min": 60 }
```

0 means never. The same file holds `face` and `ignore_inhibitors`, a list of apps whose sleep blockers are ignored.

### Gaming Mode

Turns off blur, rounded corners and window animations and lets full screen games skip the compositor. Switch it in Control Center or with `glass-profile gaming | daily | status`.

To switch it by itself for GameMode games, put this in `~/.config/gamemode.ini` with your own home folder in place of `HOMEDIR`, and set the Steam launch option `gamemoderun %command%`:

```ini
[custom]
start=HOMEDIR/.local/bin/glass-profile gaming
end=HOMEDIR/.local/bin/glass-profile daily
```

### Widgets and Ministry of Truth

Arrange widgets in the Widgets app (`glass-widgets-editor`, or right-click a widget and choose "Edit widgets…"). Drop files on the LocalSend card to send them.

Ministry of Truth answers short questions with a local model. Give any Ollama model you have the name it looks for with `ollama cp MODEL minitrue`. Open it from its widget, from the menu or with `ministry-of-truth --bar`; bind that command to a key if you want one (the reference machine uses Super+G). Enter sends, Ctrl+Enter opens the full window, Esc closes. For project-sized requests it copies your prompt so you can paste it into another program. `ministry-of-truth --unload` frees the model's memory.

## Memory and CPU

Measured on the reference machine (Ryzen 5 2600, RX 580, 1366x768) for the Cinnamon process with everything on. Memory is its proportional share (PSS), CPU is the share of one core.

| State, 1984.2 | Memory | CPU |
|---|---|---|
| Idle, still wallpaper | 184 MB after a start, 226 MB after a long test session | 1 to 2% |
| Live wallpaper visible | 184 MB after a start | 12 to 16% |

In 1984.2 the glass followed a live wallpaper only a few times a second. It now follows every frame and is drawn in one pass instead of four, and a frame costs about the same as before: 7 ms of one core, 1 ms of it for the glass. That makes 17 to 25% with a live wallpaper while the mouse rests, at 20 to 30 frames a second. While it moves over the empty desktop the two eyes follow it, which makes 22% with a still picture and 34 to 40% with a live wallpaper. Over glass, or near an eye, everything there moves at 60 frames a second and it is more, up to about 60% with the main menu open.

Two background programs that older versions kept running (26 MB together) are gone; the session extension starts them only when they are needed. Windows that redraw all the time, such as a video or a spinner, cost more with glass on screen, because the glass above them is drawn again too. `bash scripts/ram-report.sh` and `bash scripts/wallpaper-cost.sh` show the numbers for your machine, and `bash scripts/checks/who-redraws.sh` says what asks for the frames.

## Troubleshooting

| Problem | What to do |
|---|---|
| Booting takes minutes because a broken SATA disk is still connected | Unplug it, or run `scripts/skip-dead-disk.sh` (try `--dry-run` first, `--undo` takes it back) |
| The desktop hangs or looks wrong | Ctrl+Alt+Esc restarts Cinnamon; windows stay open |
| No glass | Check that Blur Cinnamon 2.7.1 is enabled, and run `glass-profile status`. After an update of Blur Cinnamon run `bash install.sh --blur` and restart Cinnamon |
| The installer says a version is unknown | The extension was updated by Spices. The installer leaves it as it is, and the matching patch is missing until the project supports that version |
| Dock or bar effects are gone after a Spices update | Run `./install.sh` again and read its notes |
| The dock only fades instead of rising | Turn panel auto-hide off in the panel settings |
| Changed dock settings do nothing | Restart Cinnamon |
| Turn off the dock and bar effects | Disable Mac Dock FX in System Settings > Extensions |
| Turning off wobbly windows | After disabling it, press Ctrl+Alt+Esc at once; leaving it has crashed Cinnamon |
| The wallpaper is missing or does not move | `glass-wallpaper doctor` |
| The computer sleeps when it should not | Set `sleep_min` to 0, and see `~/.cache/glass-idle.log` |

## More documents

[CHANGELOG.md](CHANGELOG.md) lists what changed for users. [INVENTORY.md](INVENTORY.md) lists components and versions. Older material is kept in [docs/build-journal.md](docs/build-journal.md), [docs/SUMMARY.md](docs/SUMMARY.md) and [docs/PHASE2_DESIGN.md](docs/PHASE2_DESIGN.md).

## Credits and licences

Linux Mint 1984 is under the [MIT License](LICENSE). The three patched extensions below stay under the GPL-3.0 of the work they come from, changes included; [NOTICE](NOTICE) names the files.

| Work | Author | Licence | How it is used |
|---|---|---|---|
| [Blur Cinnamon](https://github.com/klangman/BlurCinnamon) | Kevin Langman (klangman); lens code partly from [Blur My Shell](https://github.com/aunetx/blur-my-shell) by Aurélien Hamy and contributors | GPL-3.0 | 2.7.1 unchanged in `third-party`, patched files in `extensions/blur-cinnamon-patched` |
| [Magic Lamp Effect](https://github.com/klangman/CinnamonMagicLamp) | Kevin Langman, port of [compiz-alike-magic-lamp-effect](https://github.com/hermes83/compiz-alike-magic-lamp-effect) by Mauro Pepe | GPL-3.0 | `extensions/magic-lamp-patched.js` |
| [Centered Cinnamon Dock](https://github.com/linuxmint/cinnamon-spices-extensions/tree/master/centered-cinnamon-dock@mostlynick3) | mostlynick3 | GPL-3.0 | `extensions/centered-cinnamon-dock-patched.js` |
| [MacTahoe GTK theme](https://github.com/vinceliuice/MacTahoe-gtk-theme) | vinceliuice | MIT | installed by you; the shell themes are built from it |
| [WhiteSur icons](https://github.com/vinceliuice/WhiteSur-icon-theme) and [cursors](https://github.com/vinceliuice/WhiteSur-cursors) | vinceliuice | GPL-3.0 | installed by you |
| [Rounded Corners](https://github.com/klangman/CinnamonRoundedCorners) | Kevin Langman | GPL-3.0 | optional |
| Compiz windows effect | hermes83 | GPL-3.0 | optional |
| [Inter](https://rsms.me/inter) | Rasmus Andersson | OFL | clock font |
| [SmoothUI](https://github.com/educlopez/smoothui) | Eduardo Calvo | MIT | the dock's wave and the tempo of the springs, ported to `extensions/mac-dock-fx@liquid-glass` (see its `NOTICE`) |
| [ziuus/liquid-glass](https://github.com/ziuus/liquid-glass) | ziuus | MIT | its shader recipe guided an early glass preset |
| [macos-tahoe-linux-mint](https://github.com/Sarthak-Cyb3r/macos-tahoe-linux-mint) | Sarthak-Cyb3r | MIT | widget style borrowed |
