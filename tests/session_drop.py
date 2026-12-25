#!/usr/bin/env python3
"""python3 tests/session_drop.py  -- glass-localsend-drop --drag without a display.

GTK, GLib and the windows are stand-ins; checked is the part that decides when the one-shot may quit,
above all that a drop from a slow source is not lost, and when a cached icon is out of date."""
import importlib.machinery
import importlib.util
import os
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace

sys.dont_write_bytecode = True
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts", "glass-localsend-drop")
loader = importlib.machinery.SourceFileLoader("drop", path)
drop = importlib.util.module_from_spec(importlib.util.spec_from_loader("drop", loader))
loader.exec_module(drop)


class Clock:
    """GLib's timeouts, run by hand."""

    def __init__(self):
        self.now, self.sources = 0, []

    def timeout_add(self, ms, cb, *args):
        self.sources.append((self.now + ms, cb, args))
        return len(self.sources)

    def timeout_add_seconds(self, s, cb, *args):
        return self.timeout_add(s * 1000, cb, *args)

    def idle_add(self, cb, *args):
        return self.timeout_add(0, cb, *args)

    def run(self, ms):
        end = self.now + ms
        while True:
            due = [s for s in self.sources if s[0] <= end]
            if not due:
                break
            source = min(due, key=lambda s: s[0])
            self.sources.remove(source)
            self.now = source[0]
            if source[1](*source[2]):
                self.timeout_add(100, source[1], *source[2])
        self.now = end


class Target:
    """What OneDrag and the two drop handlers use of a DropTarget."""

    def __init__(self, on_done):
        self.flash, self.pending, self.hover = None, False, False
        self.on_done, self.leave = on_done, None

    def connect(self, signal, handler):
        assert signal == "drag-leave"
        self.leave = handler

    def set_hover(self, on):
        self.hover = on

    def restyle(self):
        pass

    def hide(self):
        pass

    # what GTK does, in its order
    def motion(self):
        self.hover = True

    def leaves(self):
        self.hover = False
        self.leave()

    def let_go(self):
        self.leaves()
        return drop.DropTarget.on_drag_drop(self, None, None, 0, 0, 0)

    def data(self, uris, length=1):
        data = SimpleNamespace(get_uris=lambda: uris, get_length=lambda: length)
        drop.DropTarget.on_drop(self, None, None, 0, 0, data, 0, 0)


class OneDragTest(unittest.TestCase):
    def setUp(self):
        self.clock, self.quit, self.held, self.sent = Clock(), [], True, []
        self.saved = {n: getattr(drop, n) for n in ("GLib", "Gtk", "Gio", "button_held", "show_targets", "send")}
        drop.GLib = self.clock
        drop.Gtk = SimpleNamespace(main_quit=lambda: self.quit.append(self.clock.now))
        drop.Gio = SimpleNamespace(Settings=SimpleNamespace(new=lambda schema: None),
                                   File=self.saved["Gio"].File)
        drop.button_held = lambda: self.held
        drop.send = lambda paths: self.sent.extend(paths) or bool(paths)
        drop.show_targets = lambda targets, rects, theme, on_done: targets.update(
            {k: Target(on_done) for k in rects})
        self.drag = drop.OneDrag({"7": (0, 0, 300, 80)}, SimpleNamespace(close=lambda: None))
        self.target = self.drag.targets["7"]

    def tearDown(self):
        for name, value in self.saved.items():
            setattr(drop, name, value)

    def release(self):
        self.held = False

    def test_quits_soon_after_a_drag_that_went_elsewhere(self):
        self.clock.run(500)
        self.release()
        self.clock.run(1000)
        self.assertTrue(self.quit and self.quit[0] <= 1400)

    def test_quick_source(self):
        self.target.motion()
        self.release()
        self.assertFalse(self.target.let_go())          # False: GTK goes on to fetch the files
        self.target.data(["file:///etc/hostname"])
        self.assertEqual(self.sent, ["/etc/hostname"])
        self.assertIn("Sent 1 item", self.target.flash[0])
        self.clock.run(1500)
        self.assertEqual(self.quit, [])                 # "Sent" stays readable
        self.clock.run(1000)
        self.assertTrue(self.quit)

    def test_slow_source_keeps_the_drop(self):
        self.target.motion()
        self.release()
        self.target.let_go()
        self.clock.run(9000)                            # far beyond the 700 ms of grace
        self.assertEqual(self.quit, [])
        self.target.data(["file:///etc/hostname"])
        self.assertEqual(self.sent, ["/etc/hostname"])
        self.clock.run(2000)
        self.assertTrue(self.quit)

    def test_source_too_busy_to_even_say_drop(self):
        self.target.motion()                            # over the target, then the source stalls
        self.release()
        self.clock.run(5000)
        self.assertEqual(self.quit, [])
        self.target.let_go()
        self.clock.run(10)
        self.assertEqual(self.quit, [])
        self.target.data(["file:///etc/hostname"])
        self.assertEqual(self.sent, ["/etc/hostname"])

    def test_cancelled_while_waiting(self):
        self.target.motion()
        self.release()
        self.clock.run(2000)
        self.target.leaves()                            # no drop follows
        self.clock.run(10)
        self.assertTrue(self.quit)

    def test_files_that_never_come(self):
        self.target.motion()
        self.release()
        self.target.let_go()
        self.clock.run(29000)
        self.assertEqual(self.quit, [])
        self.clock.run(2000)
        self.assertTrue(self.quit)

    def test_failed_transfer_says_so(self):
        self.target.data([], length=-1)
        self.assertEqual(self.target.flash[0], "The files did not arrive")
        self.assertFalse(self.target.pending)


class IconCacheTest(unittest.TestCase):
    def test_out_of_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            saved, drop.ICON_DIRS = drop.ICON_DIRS, [os.path.join(tmp, "icons")]
            try:
                theme = os.path.join(tmp, "icons", "Some", "")
                os.makedirs(theme)
                source, cache = os.path.join(tmp, "logo.png"), os.path.join(tmp, "cache.png")
                open(source, "w").close()
                time.sleep(0.05)
                open(cache, "w").close()
                self.assertTrue(drop.icon_still_good(cache, source, "Some"))
                time.sleep(0.05)
                open(theme + "icon-theme.cache", "w").close()      # the theme was updated
                self.assertFalse(drop.icon_still_good(cache, source, "Some"))
                time.sleep(0.05)
                open(cache, "w").close()
                self.assertTrue(drop.icon_still_good(cache, source, "Some"))
                time.sleep(0.05)
                os.utime(source, (0, 0))                           # a new LocalSend with an old mtime
                self.assertFalse(drop.icon_still_good(cache, source, "Some"))
                os.remove(source)
                self.assertFalse(drop.icon_still_good(cache, source, "Some"))
            finally:
                drop.ICON_DIRS = saved


class TintTest(unittest.TestCase):
    def test_text_stays_readable(self):
        lum = lambda c: 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
        for sample in (None, (0, 0, 0), (1, 1, 1), (1, 0.4, 0), (0.45, 0.45, 0.47)):
            self.assertGreaterEqual(lum(drop.fill_colour(sample, True, False)), 0.719)
            self.assertLessEqual(lum(drop.fill_colour(sample, False, False)), 0.241)
        self.assertEqual(drop.fill_colour((0.2, 0.2, 0.22), False, False), (0.2, 0.2, 0.22))


if __name__ == "__main__":
    unittest.main()
