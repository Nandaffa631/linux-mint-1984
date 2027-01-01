# Changelog

## 1984.3 (2027-01-01)

- The glass is new. It is clear now, like a marble: it magnifies what is behind it, folds the picture over at its edge and splits the colours there, and the light it gathers comes out at the far corner with an orange and a blue side. Before, a widget was a grey slab with a thin lens around it.
- The glass is reactive. It bends where the pointer comes in, swells under it, sinks when pressed, its light leans after the pointer, and a bright spot passing behind it lights it up.
- Liquid Glass, a panel for the look of the glass: five presets, and nine sliders for its shape, bending, clearness, light, colours and how much it reacts. The desktop follows while you drag. Open it from Control Center or the menu.
- `glass-preset` knows the same five looks: `1984`, `marble`, `bubble`, `water` and `frosted`. If you had chosen `liquid` or `classic`, you now get `water` or `frosted`, which look different from before.
- The Liquid Glass sliders in the settings of Blur Cinnamon no longer do anything. Use the Liquid Glass panel.
- Live wallpapers: the glass shows the same moment as the wallpaper beside it, in every frame. Before, it followed only a few times a second, so a searchlight inside a widget trailed the one outside. This needs more of the processor; the README has the numbers.
- Day and night, a change of wallpaper, pausing and going back to a still picture look the same through the glass as next to it.
- Only the widget of the Ministry of Truth ripples now, where the pointer goes in and where you press. Everything else bends a little when it opens, is pressed or the pointer comes in, without a ripple. The dock bends only when pressed: its icons already rise to the pointer.
- Each glass surface is drawn in one pass instead of four.
- The eye in the menu button, the one on the Ministry of Truth card and the live wallpaper's eye draw in the same frames while the pointer is far from them, 30 times a second. Near the pointer the first two still move at 60.
- White and black text on the glass keeps a contrast of 4.5:1 or better over white, black, grey and orange, in every setting of the panel. Over a strong red or magenta in dark mode it can fall to about 3:1.
- Widgets app: what you move, add or remove right after Save is kept. The answer from the desktop, a moment later, used to put it back.
- Widgets app: the screen preview gets smaller again with the window.
- Widgets app: "Two columns (right)" starts two more columns when both are full, so many widgets no longer lie on top of each other.

## 1984.2.1 (2026-12-27)

- Dock: coming back while it sinks, it turns round from where it is. Before, it leapt up in one frame.
- Dock: its rise and sink count the frames they get, so a late frame no longer makes it skip part of the way.
- Dock: the name of an icon stays until the next one shows. It used to blink out on the way between two icons.
- Dock: uneven mouse events no longer show in the size of the icons, and the wave comes to rest softly when the pointer stops.
- Windows: pressing F11 or maximise again while the window still moves goes on from there. Before, the window leapt.
- Windows: full screen takes a little longer and lands softly, the contents no longer slide sideways on the way, and edges that meet the screen edge arrive with the rest of the window.
- Menus close on the same clock as they open.
- Widgets app: a plain click no longer redraws the glass of a widget, a dropped widget stays on top until it has settled, and "Left column" and "Right column" start a second column when the first is full.
- StandBy: the clock no longer moves on leaving when reduced motion is on.
- The project has a licence: MIT. The three patched extensions stay under the GPL-3.0; `NOTICE` names the files.

## 1984.2 (2026-12-27)

- The live wallpapers are painted again. London has fluted chimneys, columns under the dome of St Paul's, two rows of terraced houses and a Ministry of Truth with floodlit ledges. The eye has finer fibres, a real eyelid and lower lashes. The smoke piles up and catches the light instead of smearing.
- Live wallpapers cost less: a steady 15 to 20 frames a second (30 while the eye turns or blinks) instead of 30 and more, and the glass above them blurs a small copy that changes a few times a second.
- They also stand still when two tiled windows hide them, and move again when "show desktop" puts a maximised window away.
- Dock: no more stutter. Each time the pointer went from one icon to the next, the icons beside it leapt sideways for a frame and back. The swell is now one wave that stays under the pointer, after the dock of SmoothUI.
- Dock: the icons follow the pointer along the very bottom edge of the screen too. Before, they froze in the gap under the floating dock, stayed big after the pointer had gone, and jumped at the next touch. A click at the edge opens the icon above it.
- Dock: over a maximised window it turns round when you come back while it sinks, stays while the pointer rests just under it, and starts to swell as soon as it is up.
- Dock: the first window preview and the first name grow in; going on to the next icon shows its own at once.
- Dock: fewer lost frames. The eye on the Ministry of Truth card follows the pointer, and each of its movements made the glass of the dock and the top bar blur again, although the card is not behind them.
- Dock: it no longer stays invisible after you switch to a workspace without a maximised window.
- Notifications come in from the right on a spring and leave faster. A late frame no longer makes them, or a window that opens, closes or changes size, leap ahead.
- Going full screen shows no gap at the screen edges, and the animation is no longer cut off half way.
- The memory clean-up that could freeze the desktop for a moment after the dock came up waits until you pause.
- Buttons in the Control Center and on the widgets answer a press.
- Widgets app: widgets grow in, shrink away and glide to their places instead of jumping. Ministry of Truth, StandBy and the wallpaper picker move at the same calm tempo.
- A zip to download with every release. It brings Blur Cinnamon 2.7.1, because System Settings now only offers a newer version that the glass does not fit. `install.sh --blur` puts 2.7.1 back after an update.
- `scripts/wallpaper-cost.sh` measures what a live wallpaper costs on your machine.

## 1984.1 (2026-12-25)

The project is now called Linux Mint 1984. File names under `extensions/` and the `@liquid-glass` UUIDs are unchanged.

- The menu eye is redrawn. It has moods (watching, angry while the menu is open, half-lidded during a game, happy on the Ministry of Truth card) and follows the pointer on the screen's frame clock.
- Every blurred surface uses one glass recipe, `glass-preset 1984`. Tooltips and dialogs get glass too.
- The glass sways and ripples when you click or when something opens or lands.
- The top bar floats below the screen edge.
- Live wallpapers (searchlights, the eye, smoke), GIF and video wallpapers, and a picker. Your own pictures are copied to a safe place, so they survive a restart.
- A session extension starts StandBy, sleep and the LocalSend drop target, replacing two programs that waited in the background.
- `install.sh` and `uninstall.sh`, with backups and a dry run.
- Glass keeps text readable over bright windows, in dark and light mode.
- Minimizing or restoring a tiny helper window no longer keeps the screen redrawing for minutes.
- Tests in `tests/` that run without touching the desktop.

## Before 1984.1

Everything built from 26 November 2026 on, under the name Liquid Glass for Linux Mint Cinnamon, is recorded in [docs/build-journal.md](docs/build-journal.md).
