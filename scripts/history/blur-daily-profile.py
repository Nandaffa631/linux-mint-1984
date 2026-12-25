#!/usr/bin/python3 -I
"""Retired: this profile gave menus and panels their own blur, which broke the one-glass rule.
It now applies the shared '1984' preset, so anything that still calls it does no harm."""
import os, sys
from pathlib import Path

tool = Path(__file__).resolve().with_name("glass-preset")
os.execv(str(tool), [str(tool), "1984", *sys.argv[1:]])
