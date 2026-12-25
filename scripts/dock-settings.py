#!/usr/bin/python3 -I
"""Centered Cinnamon Dock's settings: the bottom panel is the dock, the top panel the floating bar.

Creates the file (which also skips the first-run dialog) or merges into it: values the user has tuned
stay, only what the glass needs is forced. Also makes the top panel 34 px tall. Backs up first."""
import ast, json, shutil, subprocess, sys, time
from pathlib import Path

UUID = "centered-cinnamon-dock@mostlynick3"
SCHEMA = Path.home() / f".local/share/cinnamon/extensions/{UUID}/6.4/settings-schema.json"
DIR = Path.home() / f".config/cinnamon/spices/{UUID}"
F = DIR / f"{UUID}.json"
BAR_HEIGHT, BAR_GAP = 34, 6

# Defaults for keys the file does not have yet
DOCK = {
    "enabled": True, "transparency": 45, "heightOffset": -10, "autoHide": False, "hoverPixels": 6,
    "noWindowShift": True, "animationTime": 250, "showOnNoFocus": False, "zoomFactor": 1.25,
    "indicatorColor": "rgba(220, 220, 230, 1.0)", "showIndicator": True, "hideDelay": 800,
    "minWidth": 50, "hideOnFullscreen": True,
}
DOCK_FORCED = {"enabled": True, "zoomEnabled": False}     # Mac Dock FX does the magnification
# The floating bar is moved by Mac Dock FX; "lgFloating" tells the dock extension to leave it alone
BAR = dict(DOCK, showIndicator=False, heightOffset=-BAR_GAP, hideOnFullscreen=True)
BAR_FORCED = {"enabled": True, "zoomEnabled": False, "autoHide": False, "noWindowShift": True,
              "lgFloating": True, "lgGap": BAR_GAP, "heightOffset": -BAR_GAP}


def load():
    if F.exists():
        return json.loads(F.read_text())
    data = {}
    for key, entry in json.loads(SCHEMA.read_text()).items():
        data[key] = dict(entry)
        if "default" in entry:
            data[key]["value"] = entry["default"]
    data["schema-version"]["value"] = 2
    return data


def top_panel_height():
    """panels-height for every top panel; skipped quietly where there is no session to talk to."""
    def read(key):
        out = subprocess.run(["gsettings", "get", "org.cinnamon", key], capture_output=True, text=True, check=True)
        return ast.literal_eval(out.stdout.strip().removeprefix("@as "))
    try:
        tops = {p.split(":")[0] for p in read("panels-enabled") if p.endswith(":top")}
        heights = read("panels-height")
        new = [f"{h.split(':')[0]}:{BAR_HEIGHT}" if h.split(":")[0] in tops else h for h in heights]
        if new != heights:
            subprocess.run(["gsettings", "set", "org.cinnamon", "panels-height", str(new)], check=True)
            print(f"top panel height: {BAR_HEIGHT} (was {heights})")
    except Exception as error:
        print(f"top panel height not set: {error}", file=sys.stderr)


data = load()
panels = dict(data["panel-settings"].get("value") or {})
before = json.dumps(panels, sort_keys=True)
panels["welcomeShown"] = True
panels["monitor0_bottom"] = {**DOCK, **panels.get("monitor0_bottom", {}), **DOCK_FORCED}
old_bar = panels.get("monitor0_top", {})
# A bar from before this change keeps nothing but its own choice about fullscreen windows
keep = old_bar if old_bar.get("lgFloating") else {}
panels["monitor0_top"] = {**BAR, **keep, **BAR_FORCED}
top_panel_height()
if F.exists() and json.dumps(panels, sort_keys=True) == before:
    print(f"unchanged: {F}")
    sys.exit(0)
data["panel-settings"]["value"] = panels

DIR.mkdir(parents=True, exist_ok=True)
if F.exists():
    backup = Path.home() / ".local/state/mint1984/dock-settings"
    backup.mkdir(parents=True, exist_ok=True)
    copy = backup / f"{time.strftime('%Y%m%d-%H%M%S')}.json"
    shutil.copy2(F, copy)
    print(f"previous dock settings backed up: {copy}")
tmp = F.with_suffix(".json.tmp")
tmp.write_text(json.dumps(data, indent=4))
tmp.replace(F)
print(f"wrote {F}")
