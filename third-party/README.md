# Third-party files in this package

`BlurCinnamon@klangman-2.7.1.zip` is [Blur Cinnamon](https://github.com/klangman/BlurCinnamon) 2.7.1 by Kevin Langman, exactly as it was published on Cinnamon Spices, under the GPL-3.0 (its `LICENSE` is in the archive).

It is here because the glass of this project is a patch for that version, and System Settings offers only the newest one. `install.sh` unpacks it when Blur Cinnamon is not installed, and `install.sh --blur` puts it in place of another version. The changes on top of it are in `extensions/blur-cinnamon-patched`.
