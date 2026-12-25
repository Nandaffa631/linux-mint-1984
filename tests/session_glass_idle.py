#!/usr/bin/python3
"""python3 tests/session_glass_idle.py -- the rules of glass-idle and the drop helper, with fake D-Bus answers.
No X display, session bus or real suspend is used."""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import unittest

TMP = tempfile.mkdtemp(prefix='session-test-')
for name in ('CONFIG', 'CACHE', 'STATE'):
    os.environ[f'XDG_{name}_HOME'] = os.path.join(TMP, name.lower())
    os.makedirs(os.environ[f'XDG_{name}_HOME'])
os.environ['XDG_RUNTIME_DIR'] = TMP
os.environ['GLASS_IDLE_CONF'] = os.path.join(TMP, 'config.json')
os.environ.pop('DISPLAY', None)
os.environ.pop('DBUS_SESSION_BUS_ADDRESS', None)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def load(name):
    path = os.path.join(ROOT, 'scripts', name)
    loader = importlib.machinery.SourceFileLoader(name.replace('-', '_'), path)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
    sys.dont_write_bytecode = True
    loader.exec_module(module)
    return module


idle = load('glass-idle')
drop = load('glass-localsend-drop')


class Calls:
    """Stands in for subprocess: records what would have been started."""
    DEVNULL = PIPE = None

    def __init__(self):
        self.started = []

    def Popen(self, argv, **kw):
        self.started.append(argv)

    def run(self, argv, **kw):
        self.started.append(argv)
        return type('R', (), {'returncode': 0, 'stderr': ''})()


class Desk(idle.Idle):
    """The PC as glass-idle sees it, with the real rules on top."""

    def __init__(self, away=16 * 60):
        self.away = away               # seconds since the last key or mouse
        self.after_sample = None       # idle seconds once the download sample is over
        self.apps = {}                 # inhibitor path -> (app id, flags)
        self.screen_locked = False
        self.fullscreen = False
        self.rates = [0, 0]

    def idle_seconds(self):
        return self.away

    def fullscreen_focused(self):
        return self.fullscreen

    def download_rate(self):
        return self.rates.pop(0) if self.rates else 0

    def call(self, dest, path, iface, method, args=None):
        if method == 'GetInhibitors':
            return (list(self.apps),)
        if method == 'GetAppId':
            return (self.apps[path][0],)
        if method == 'GetFlags':
            return (self.apps[path][1],)
        if method == 'GetActive':
            return (self.screen_locked,)
        raise AssertionError(method)

    def wait(self, seconds):
        self.away = self.after_sample if self.after_sample is not None else self.away + seconds


def config(**values):
    with open(os.environ['GLASS_IDLE_CONF'], 'w') as f:
        json.dump(values, f)


def logged():
    try:
        with open(idle.LOG) as f:
            return f.read()
    except OSError:
        return ''


class Check(unittest.TestCase):
    def setUp(self):
        for path in (os.environ['GLASS_IDLE_CONF'], idle.LOG, idle.GAMING_STATE):
            if os.path.exists(path):
                os.remove(path)
        self.calls = idle.subprocess = Calls()

    def standby(self, desk):
        return idle.check(desk, 'standby', desk.wait)

    def sleep(self, desk):
        return idle.check(desk, 'sleep', desk.wait)

    def test_standby_acts(self):
        self.assertEqual(self.standby(Desk()), idle.ACTED)
        self.assertEqual(self.calls.started, [[idle.STANDBY, '--idle']])
        self.assertIn('standby after 16 min idle', logged())

    def test_sleep_acts(self):
        self.assertEqual(self.sleep(Desk(61 * 60)), idle.ACTED)
        self.assertEqual(self.calls.started, [['systemctl', 'suspend']])
        self.assertIn('sleep after 61 min idle', logged())

    def test_not_idle_yet_or_back_again(self):
        self.assertEqual(self.standby(Desk(30)), idle.ACTIVE)
        desk = Desk(61 * 60)
        desk.after_sample = 2                  # a key was pressed while the download was sampled
        self.assertEqual(self.sleep(desk), idle.ACTIVE)
        self.assertEqual(self.calls.started, [])

    def test_blockers(self):
        def blocked(kind, **state):
            desk = Desk(61 * 60)
            for key, value in state.items():
                setattr(desk, key, value)
            return idle.check(desk, kind, desk.wait)

        video = {'/i/1': ('firefox', idle.INHIBIT_IDLE)}
        for kind in ('standby', 'sleep'):
            self.assertEqual(blocked(kind, apps=video), idle.BLOCKED, kind)
            self.assertEqual(blocked(kind, fullscreen=True), idle.BLOCKED, kind)
        self.assertEqual(blocked('standby', screen_locked=True), idle.BLOCKED)
        self.assertEqual(blocked('sleep', screen_locked=True), idle.ACTED)   # a locked PC may sleep
        self.calls.started.clear()
        updater = {'/i/2': ('mintupdate', idle.INHIBIT_SUSPEND)}
        self.assertEqual(blocked('sleep', apps=updater), idle.BLOCKED)
        self.assertEqual(blocked('sleep', rates=[0, 3_000_000]), idle.BLOCKED)
        self.assertEqual(self.calls.started, [])
        self.assertEqual(blocked('standby', apps=updater), idle.ACTED)       # sleep blockers only stop sleep
        os.makedirs(os.path.dirname(idle.GAMING_STATE), exist_ok=True)
        open(idle.GAMING_STATE, 'w').close()
        self.assertEqual(blocked('standby'), idle.BLOCKED)
        self.assertEqual(blocked('sleep'), idle.BLOCKED)

    def test_ignored_inhibitors(self):
        both = idle.INHIBIT_IDLE | idle.INHIBIT_SUSPEND
        desk = Desk(61 * 60)
        desk.apps = {'/i/1': ('claude-desktop', both)}
        self.assertEqual(self.sleep(desk), idle.ACTED)
        config(ignore_inhibitors=[])
        desk = Desk(61 * 60)
        desk.apps = {'/i/1': ('claude-desktop', both)}
        self.assertEqual(self.sleep(desk), idle.BLOCKED)

    def test_log_once_per_ten_minutes(self):
        for minute, lines in ((60, 1), (65, 1), (70, 2), (75, 2), (80, 3)):
            desk = Desk(minute * 60)
            desk.fullscreen = True
            self.sleep(desk)
            self.assertEqual(logged().count('not sleeping: fullscreen window'), lines, minute)

    def test_config_is_read_each_time(self):
        config(standby_min=0, sleep_min=0)
        self.assertEqual(self.standby(Desk()), idle.OFF)
        self.assertEqual(self.sleep(Desk()), idle.OFF)
        config(standby_min=20)
        self.assertEqual(self.standby(Desk(16 * 60)), idle.ACTIVE)
        config(standby_min=0.1)
        self.assertEqual(self.standby(Desk(7)), idle.ACTED)

    def test_loop_stands_down_for_the_extension(self):
        ran = []
        saved = idle.extension_enabled, idle.loop, idle.Idle, sys.argv
        idle.loop, idle.Idle, sys.argv = ran.append, lambda: 'desk', ['glass-idle']
        os.environ['DISPLAY'] = ':99'
        try:
            idle.extension_enabled = lambda: True
            self.assertEqual(idle.main(), 0)
            self.assertEqual(ran, [])
            idle.extension_enabled = lambda: False
            idle.main()
            self.assertEqual(ran, ['desk'])
            sys.argv = ['glass-idle', '--check', 'nonsense']
            with self.assertRaises(SystemExit):
                idle.main()
        finally:
            idle.extension_enabled, idle.loop, idle.Idle, sys.argv = saved
            del os.environ['DISPLAY']


class Drop(unittest.TestCase):
    def setUp(self):
        drop.localsend = lambda: '/bin/true'
        drop.RECTS = os.path.join(TMP, 'localsend.json')
        if os.path.exists(drop.RECTS):
            os.remove(drop.RECTS)
        drop.button_held = lambda: True
        self.shown = []
        drop.OneDrag = lambda rects, lock: (self.shown.append(rects), lock.close())
        drop.Gtk = type('G', (), {'main': staticmethod(lambda: None)})

    def cards(self, data):
        with open(drop.RECTS, 'w') as f:
            json.dump(data, f)

    def test_no_card_no_window(self):
        self.assertEqual(drop.drag(), 0)
        self.cards({'5': {'x': 0, 'y': 0, 'w': 0, 'h': 0}})
        self.assertEqual(drop.drag(), 0)
        self.assertEqual(self.shown, [])

    def test_card_shows_targets(self):
        self.cards({'5': {'x': 10, 'y': 20, 'w': 260, 'h': 76, 'radius': 22}})
        self.assertEqual(drop.drag(), 0)
        self.assertEqual(self.shown, [{'5': (10, 20, 260, 76)}])
        drop.button_held = lambda: False          # already over before we started
        drop.drag()
        self.assertEqual(len(self.shown), 1)

    def test_one_helper_per_drag(self):
        self.cards({'5': {'x': 10, 'y': 20, 'w': 260, 'h': 76}})
        for path in (drop.DRAG_LOCK, drop.LOCK):  # another drag helper, then the old resident one
            held = drop.take_lock(path)
            drop.drag()
            held.close()
        self.assertEqual(self.shown, [])


if __name__ == '__main__':
    try:
        unittest.main(verbosity=1)
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
