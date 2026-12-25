# Changelog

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
