#!/usr/bin/python3
"""The Liquid Glass panel without a display:  python3 -B tests/glass_control_test.py

The message flow, the motion and the drawing run on their own; the window is a stand-in. The last part puts
live.js, the panel's link and glass-preset together on a private message bus (needs dbus-daemon and cjs).
"""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader('panel', os.path.join(REPO, 'apps', 'glass-control', 'glass-control'))
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('panel', loader))
loader.exec_module(m)
cairo, Gio, GLib = m.cairo, m.Gio, m.GLib

BLUR = 'BlurCinnamon@klangman'
LIVE = os.path.join(REPO, 'extensions', 'blur-cinnamon-patched', '6.0', 'live.js')
CJS = shutil.which('cjs')


def look(**values):
    return {**dict.fromkeys(m.KEYS, 0.5), **values}


PRESETS = {'1984': look(depth=0.62, tint=0.3), 'marble': look(depth=0.96, tint=0.04)}


class Bus:
    """Writes the calls down and answers them when the test says so."""

    def __init__(self, state=None):
        self.state, self.calls, self.open, self.signal, self.fail = state, [], [], None, False

    def get_unique_name(self): return ':1.5'
    def signal_subscribe(self, *args): self.signal = args[-1]

    def call_sync(self, dest, path, iface, method, *_):
        if self.state is None or iface != m.Link.IFACE:
            raise GLib.Error('nobody there')
        return GLib.Variant('(s)', (self.state if isinstance(self.state, str) else json.dumps(self.state),))

    def call(self, dest, path, iface, method, args, *rest):
        text = args.unpack()[0] if args else None
        self.calls.append((method, json.loads(text) if method == 'Set' else text))
        self.open.append(rest[-1])

    def call_finish(self, _):
        if self.fail:
            raise GLib.Error('gone')

    def answer(self):
        waiting, self.open = self.open, []
        for callback in waiting:
            callback(self, None)

    def tell(self, state):
        self.signal(self, ':1.1', '', '', 'Changed', GLib.Variant('(s)', (json.dumps(state),)))

    def sets(self): return [args for method, args in self.calls if method == 'Set']


class LinkTest(unittest.TestCase):
    def setUp(self):
        self.bus, self.asked, self.gone, self.news = Bus(), [], [], []
        self.link = m.Link(self.bus, self.asked.append, self.news.append, lambda: self.gone.append(1))

    def test_first_change_goes_at_once_then_one_per_frame(self):
        self.link.push({'depth': 0.1})
        self.assertEqual(self.bus.sets(), [{'depth': 0.1}])
        self.bus.answer()
        for value in (0.2, 0.3, 0.4):
            self.link.push({'depth': value})
        self.link.push({'tint': 0.9})
        self.assertEqual(len(self.bus.calls), 1)
        self.link.tick()
        self.assertEqual(self.bus.sets()[1:], [{'depth': 0.4, 'tint': 0.9}])
        self.bus.answer()
        self.assertFalse(self.link.tick())
        self.assertEqual(self.asked, [True, False])

    def test_a_busy_cinnamon_gets_no_queue_but_the_last_value(self):
        for n in range(100):
            self.link.push({'depth': n / 100})
            self.link.tick()
        self.assertEqual(len(self.bus.calls), 1)
        self.bus.answer()
        self.link.tick()
        self.assertEqual(self.bus.sets()[-1], {'depth': 0.99})

    def test_save_comes_after_the_last_value(self):
        self.link.push({'depth': 0.1})
        self.link.push({'depth': 0.2})
        self.link.save()
        self.assertEqual(self.bus.calls, [('Set', {'depth': 0.1}), ('Set', {'depth': 0.2}), ('Save', None)])

    def test_no_answer_is_noticed(self):
        self.bus.fail = True
        self.link.push({'depth': 0.1})
        self.bus.answer()
        self.assertEqual(self.gone, [1])
        self.assertIsNone(self.link.get())
        self.assertIsNone(m.Link(None, None, None, None).get())

    def test_an_answer_that_makes_no_sense_is_no_answer(self):
        for state in ('', '[]', '{"look": {}}', {'look': look(), 'saved': look(tint='x'), 'presets': PRESETS}):
            self.bus.state = state
            self.assertIsNone(self.link.get(), state)

    def test_only_changes_of_others_are_news(self):
        self.bus.tell({'look': look(), 'by': ':1.5'})
        self.assertEqual(self.news, [])
        self.bus.tell({'look': look(), 'by': ':1.9'})
        self.assertEqual(len(self.news), 1)


class KnobTest(unittest.TestCase):
    def run_until_still(self, knob, each=lambda: None):
        frames = 0
        while not knob.still:
            knob.frame(1 / 60)
            each()
            frames += 1
            self.assertLess(frames, 120, 'never comes to rest')
        return frames

    def test_a_dragged_knob_is_under_the_pointer(self):
        knob = m.Knob()
        knob.hold(True)
        for _ in range(30):
            knob.drag(9)
            knob.frame(1 / 60)
            self.assertEqual(knob.lag, 0)
        self.assertGreater(knob.radii()[0], m.KNOB + 4)

    def test_a_jump_is_caught_up_quickly_and_without_passing_the_value(self):
        knob, seen = m.Knob(), []
        knob.jump(120)
        self.assertEqual(knob.lag, -120)
        frames = self.run_until_still(knob, lambda: seen.append(knob.lag))
        self.assertGreater(seen[9], -8)
        self.assertLess(max(seen), 0.5)
        self.assertLess(frames, 70)
        self.assertEqual(knob.lag, 0)

    def test_it_swells_past_its_size_settles_and_rests(self):
        knob, seen = m.Knob(), []
        knob.hold(True)
        self.run_until_still(knob, lambda: seen.append(knob.swell))
        self.assertGreater(seen[1], 0.1)                # answers with the first frames
        self.assertTrue(1.0 < max(seen) < 1.12, max(seen))
        self.assertEqual(knob.radii(), (m.KNOB + 5, m.KNOB + 3))
        knob.hold(False)
        self.run_until_still(knob)
        self.assertEqual(knob.radii(), (m.KNOB, m.KNOB))

    def test_a_late_frame_does_not_throw_it(self):
        a, b = m.Knob(), m.Knob()
        a.hold(True)
        b.hold(True)
        a.frame(3.0)
        b.frame(1 / 30)
        self.assertEqual(a.swell, b.swell)

    def test_it_never_outgrows_its_room(self):
        knob = m.Knob()
        knob.hold(True)
        for n in range(200):
            knob.drag(60 * (-1) ** (n // 7))
            knob.frame(1 / 60)
            rx, ry = knob.radii()
            self.assertLess(rx, m.KNOB_ROOM + 0.5)
            self.assertLess(ry, m.ROW / 2)
            self.assertGreater(ry, m.KNOB * 0.6)


class DrawingTest(unittest.TestCase):
    W, H = 220, m.ROW

    def draw(self, share=0.5, knob=None, light=False, awake=True, focus=False, glass=None):
        glass = glass or look()
        surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, self.W, self.H)
        m.draw_slider(cairo.Context(surface), self.W, self.H, share, knob or m.Knob(), glass['refraction'], light,
                      m.marble_picture(glass, light) if awake else None, focus)
        surface.flush()
        return surface

    def alpha(self, surface, x, y):
        return surface.get_data()[y * surface.get_stride() + x * 4 + 3]

    def test_every_corner_of_the_looks_can_be_drawn(self):
        for light in (False, True):
            for value in (0.0, 0.5, 1.0):
                for share in (0.0, 1.0):
                    self.draw(share, light=light, focus=True, glass=dict.fromkeys(m.KEYS, value))
                surface = cairo.ImageSurface(cairo.FORMAT_ARGB32, 70, 70)
                m.draw_preset(cairo.Context(surface), 70, 70, dict.fromkeys(m.KEYS, value), light, picked=True)
                surface.flush()
                self.assertGreater(self.alpha(surface, 35, 35 + m.MARBLE - 1), 20)
                self.assertEqual(self.alpha(surface, 1, 1), 0)

    def test_the_rail_is_filled_up_to_the_knob(self):
        surface = self.draw(0.5)
        self.assertGreater(self.alpha(surface, 40, self.H // 2), 200)
        self.assertLess(self.alpha(surface, self.W - 40, self.H // 2), 150)

    def test_asleep_it_is_drawn_faintly(self):
        self.assertLess(self.alpha(self.draw(awake=False), 40, self.H // 2), 180)

    def test_a_held_knob_and_its_shadow_are_not_cut_off(self):
        knob = m.Knob()
        knob.hold(True)
        knob.rest()
        for share in (0.0, 0.5, 1.0):
            surface = self.draw(share, knob)
            edge = [(x, y) for x in range(self.W) for y in (0, self.H - 1)] + [(x, y) for y in range(self.H) for x in (0, self.W - 1)]
            self.assertLess(max(self.alpha(surface, x, y) for x, y in edge), 8)

    def test_the_knob_is_made_of_the_glass_it_changes(self):
        clear, soap = (bytes(self.draw(glass=look(iridescence=v)).get_data()) for v in (0.0, 1.0))
        self.assertNotEqual(clear, soap)


class PlaceTest(unittest.TestCase):
    AREA, SIZE = (0, 34, 1366, 670), (380, 431)

    def hidden(self, place, widgets):
        x, y = place
        return sum(max(0, min(x + 380, wx + w) - max(x, wx)) * max(0, min(y + 431, wy + h) - max(y, wy))
                   for wx, wy, w, h in widgets)

    def test_at_the_side_when_nothing_is_in_the_way(self):
        self.assertEqual(m.best_place(self.AREA, self.SIZE, []), (1366 - 380 - 16, 50))

    def test_widgets_stay_in_sight(self):
        right = [(1048, 66, 302, 107), (1048, 184, 302, 226)]
        self.assertEqual(m.best_place(self.AREA, self.SIZE, right), (16, 50))
        both = right + [(16, 58, 302, 140), (16, 208, 302, 300), (552, 66, 240, 90)]
        self.assertEqual(self.hidden(m.best_place(self.AREA, self.SIZE, both), both), 0)

    def test_always_on_the_screen(self):
        full = [(x, y, 300, 200) for x in range(0, 1366, 300) for y in range(0, 768, 200)]
        x, y = m.best_place(self.AREA, self.SIZE, full)
        self.assertTrue(16 <= x <= 1366 - 396 and 50 <= y <= 704 - 431 - 16)
        self.assertEqual(m.best_place((0, 0, 300, 300), self.SIZE, []), (16, 16))


class Widget:
    """Enough of a Gtk widget for the panel's own logic."""

    def __init__(self, **values):
        self.sensitive, self.text, self.on, self.grab, self.value, self.ticks = True, '', False, None, 0, {}
        self.__dict__.update(values)

    def set_sensitive(self, on): self.sensitive = on
    def get_text(self): return self.text
    def set_text(self, text): self.text = text
    def mark(self, on): self.on = on
    def put(self, value): self.value = value
    def get_value(self): return self.value
    def queue_draw(self): pass
    def drop(self): held, self.grab = self.grab is not None, None; return held
    def hide(self): pass
    def get_mapped(self): return True

    def add_tick_callback(self, callback):
        self.ticks[len(self.ticks) + 1] = callback
        return len(self.ticks)

    def remove_tick_callback(self, number): self.ticks[number] = None

    def frame(self, now):
        clock = type('Clock', (), {'get_frame_time': lambda _: now})()
        for number, callback in list(self.ticks.items()):
            if callback and not callback(self, clock):
                self.ticks[number] = None


class Panel(m.Panel):
    """The panel with stand-ins for its window and its widgets."""
    moves = True

    def _build(self):
        self.window = Widget()
        self.sliders = {key: Widget(key=key) for key in m.KEYS}
        self.numbers = {key: Widget() for key in m.KEYS}
        self.undo_button = Widget()

    def animate(self): return self.moves
    def _appearance(self): pass
    def _shelve(self): self.buttons = {name: Widget() for name in self.presets}

    def _awake_looks(self):
        for slider in self.sliders.values():
            slider.set_sensitive(self.awake)
        self._refresh()


class PanelTest(unittest.TestCase):
    def start(self, **state):
        shown = {'look': PRESETS['1984'], 'saved': PRESETS['1984'], 'preset': '1984', 'base': '1984', 'presets': PRESETS, **state}
        self.bus, self.closed, self.now = Bus(shown), [], 0
        self.panel = Panel(self.bus, lambda: self.closed.append(1))
        return self.panel

    def frames(self, count):
        for _ in range(count):
            self.now += 16667
            self.panel.window.frame(self.now)
            self.bus.answer()

    def by_hand(self, key, value, grab=0.0):
        slider = self.panel.sliders[key]
        slider.grab, slider.value = grab, value
        self.panel.slid(slider)

    def picked(self): return [name for name, button in self.panel.buttons.items() if button.on]

    def test_opens_with_what_the_glass_has(self):
        p = self.start()
        self.assertEqual(p.sliders['depth'].value, 0.62)
        self.assertEqual((p.numbers['tint'].text, self.picked(), p.undo_button.sensitive), ('30', ['1984'], False))
        self.assertEqual(self.bus.calls, [])

    def test_a_drag_is_sent_as_it_goes_and_saved_at_its_end(self):
        p = self.start()
        for n in range(30):
            self.by_hand('depth', n / 100)
            self.frames(1)
        self.assertLessEqual(len(self.bus.sets()), 31)
        self.assertNotIn(('Save', None), self.bus.calls)
        self.by_hand('depth', 0.4)
        p.save()
        self.assertEqual(self.bus.calls[-2:], [('Set', {'depth': 0.4}), ('Save', None)])
        self.assertEqual((self.picked(), p.numbers['depth'].text, p.undo_button.sensitive), ([], '40', True))
        p.save()
        self.assertEqual(self.bus.calls.count(('Save', None)), 1)       # nothing new, nothing written

    def test_keys_save_a_moment_later(self):
        p = self.start()
        for value in (0.63, 0.64):
            self.by_hand('depth', value, grab=None)
        self.assertTrue(p._save_id)
        end = time.time() + 2
        while p._save_id and time.time() < end:
            GLib.MainContext.default().iteration(True)
        self.assertEqual(self.bus.calls[-1], ('Save', None))
        self.assertEqual(self.bus.sets()[-1], {'depth': 0.64})

    def test_a_preset_is_one_call_and_the_sliders_glide_along(self):
        p, seen = self.start(), []
        p.pick('marble')
        self.assertEqual((self.bus.calls, self.picked()), ([('Preset', 'marble')], ['marble']))
        for _ in range(20):
            self.frames(1)
            seen.append(p.sliders['depth'].value)
        self.assertEqual(self.bus.calls, [('Preset', 'marble')])
        self.assertEqual(seen, sorted(seen))
        self.assertTrue(0.62 < seen[0] < 0.9 and seen[13] < 0.96 == seen[-1], seen)

    def test_undo_goes_back_to_what_was_saved_when_it_opened(self):
        p = self.start(look=look(light=0.9), saved=look(light=0.8), base='marble', preset='custom')
        self.assertTrue(p.undo_button.sensitive)        # the glass was changed without being saved
        p.pick('1984')
        self.frames(20)
        p.undo()
        self.frames(20)
        self.assertEqual(self.bus.sets()[0], {'preset': 'marble'})
        self.assertEqual((self.bus.sets()[-1], self.bus.calls[-1]), (look(light=0.8), ('Save', None)))
        self.assertGreater(len(self.bus.sets()), 8)     # on its way, not in one step
        self.assertEqual((p.base, p.undo_button.sensitive), ('marble', False))

    def test_double_click_returns_one_slider_to_its_preset(self):
        p = self.start()
        p.pick('marble')
        self.frames(20)
        self.by_hand('depth', 0.1)
        self.by_hand('light', 0.9)
        p.restore('depth')
        self.frames(20)
        self.assertEqual(self.bus.sets()[-1], {**PRESETS['marble'], 'light': 0.9})
        self.assertEqual(p.sliders['light'].value, 0.9)
        self.assertEqual(self.bus.calls[-1], ('Save', None))

    def test_a_slider_taken_during_a_glide_leaves_it_and_the_others_go_on(self):
        p = self.start()
        p.pick('marble')
        self.frames(3)
        p.hold('tint')
        held = p.look['tint']
        self.frames(2)
        self.assertEqual(p.look['tint'], held)
        self.by_hand('tint', 0.7)
        self.frames(20)
        self.assertEqual((p.look['tint'], p.look['depth']), (0.7, 0.96))
        self.assertEqual({key for sent in self.bus.sets() for key in sent}, {'tint'})

    def test_without_animations_everything_is_there_at_once(self):
        p = self.start()
        p.moves = False
        p.pick('marble')
        self.assertEqual(p.look, PRESETS['marble'])
        p.undo()
        self.assertEqual(p.look, PRESETS['1984'])
        self.assertEqual(self.bus.calls[-1], ('Save', None))

    def test_a_change_from_elsewhere_moves_the_sliders_but_not_under_a_hand(self):
        p = self.start()
        self.bus.tell({'look': PRESETS['marble'], 'base': 'marble', 'by': ':1.9'})
        self.frames(20)
        self.assertEqual((p.look, self.bus.calls), (PRESETS['marble'], []))
        p.sliders['tint'].grab = 0.0
        self.bus.tell({'look': PRESETS['1984'], 'base': '1984', 'by': ':1.9'})
        self.frames(20)
        self.assertEqual(p.look, PRESETS['marble'])

    def test_nobody_answers_then_cinnamon_is_back(self):
        p = self.start()
        opened = p.opened
        self.bus.fail, self.bus.state = True, None
        self.by_hand('depth', 0.3)
        self.bus.answer()
        self.assertFalse(p.awake or p.sliders['depth'].sensitive or p.undo_button.sensitive)
        p.pick('marble')
        p.undo()
        p.restore('tint')
        p.save()
        self.assertEqual(len(self.bus.calls), 1)
        self.bus.fail = False
        self.bus.state = {'look': PRESETS['marble'], 'saved': PRESETS['marble'], 'base': 'marble', 'presets': PRESETS}
        self.bus.tell({'by': ''})
        self.assertTrue(p.awake and p.sliders['depth'].sensitive)
        self.assertFalse(p._knock())                    # awake: it stops asking
        self.assertEqual((p.look, p.opened), (PRESETS['marble'], opened))

    def test_a_change_made_just_before_cinnamon_stalls_is_saved_after_it(self):
        p = self.start()
        self.bus.fail = True
        self.by_hand('depth', 0.3)
        self.bus.answer()
        self.assertEqual((p.awake, p.sliders['depth'].grab), (False, None))
        self.bus.fail = False
        self.bus.state = {**self.bus.state, 'look': {**PRESETS['1984'], 'depth': 0.3}}
        p.wake()
        self.assertTrue(p.awake and p.unsaved)
        p.close()
        self.assertEqual(self.bus.calls[-1], ('Save', None))

    def test_gaming_mode_while_the_panel_is_open(self):
        p, enabled = self.start(), m.glass_enabled
        self.addCleanup(setattr, m, 'glass_enabled', enabled)
        m.glass_enabled = lambda: True
        p._on_extensions()
        self.assertTrue(p.awake)
        m.glass_enabled = lambda: False
        p._on_extensions()
        self.assertEqual((p.awake, p.sliders['depth'].sensitive), (False, False))

    def test_two_sliders_sent_back_one_after_the_other_both_arrive(self):
        p = self.start(look={**PRESETS['1984'], 'depth': 0.1, 'tint': 0.9})
        p.restore('depth')
        self.frames(3)
        p.restore('tint')
        self.frames(60)
        self.assertEqual((p.look, self.bus.sets()[-1]), (PRESETS['1984'], PRESETS['1984']))

    def test_opened_without_cinnamon_it_shows_calm_sliders_and_asks_again(self):
        bus = Bus()
        p = Panel(bus, None)
        self.assertEqual((p.awake, p.numbers['depth'].text, p.sliders['depth'].sensitive), (False, '', False))
        self.assertTrue(p._knock_id and p._knock())
        bus.state = {'look': PRESETS['marble'], 'saved': PRESETS['marble'], 'base': 'marble', 'presets': PRESETS}
        self.assertFalse(p._knock())
        self.assertEqual((p.awake, p.look, p.opened[1]), (True, PRESETS['marble'], 'marble'))

    def test_closing_in_the_middle_of_a_glide_loses_nothing(self):
        p = self.start()
        self.by_hand('depth', 0.1)
        p.undo()
        self.frames(2)
        p.close()
        self.assertEqual((self.bus.sets()[-1], self.bus.calls[-1], self.closed), (PRESETS['1984'], ('Save', None), [1]))


# ---- glass-preset, in a home that is thrown away ----------------------------------------------------

ROW = {'application': 'kitty.desktop', 'enabled': False}


class Home(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.mkdtemp(prefix='glass-control-')
        self.addCleanup(shutil.rmtree, self.home, True)
        self.spice = os.path.join(self.home, '.config/cinnamon/spices', BLUR, BLUR + '.json')
        self.corners = self.spice.replace(BLUR, 'RoundedCorners@klangman')
        self.look = os.path.join(self.home, '.config/liquid-glass/look.json')
        self.write(self.spice, {'radius': {'value': 3}, 'opacity': {'value': 77}, 'liquid-glass-strength': {'value': 0.1},
                                'windows-inclusion-list': {'value': [ROW]}})
        self.write(self.corners, {'windows-exclusion-list': {'value': []}})
        self.env = {'HOME': self.home, 'PATH': os.environ['PATH'], 'GSETTINGS_BACKEND': 'memory',
                    'DBUS_SESSION_BUS_ADDRESS': 'unix:path=/nonexistent', 'LC_ALL': 'C.UTF-8'}

    def write(self, path, data):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            json.dump(data, f)

    def read(self, path):
        with open(path) as f:
            return json.load(f)

    def preset(self, *args, code=0):
        done = subprocess.run(['bash', os.path.join(REPO, 'scripts', 'glass-preset'), *args], env=self.env,
                              capture_output=True, text=True, timeout=20)
        self.assertEqual(done.returncode, code, done.stderr)
        return done.stderr


class GlassPresetTest(Home):
    def test_the_look_goes_with_the_preset(self):
        for name, expected in (('1984', '1984'), ('liquid', 'water'), ('classic', 'frosted'), ('strong', 'water'),
                               ('marble', 'marble'), ('bubble', 'bubble')):
            self.preset(name)
            self.assertEqual(self.read(self.look), {'preset': expected}, name)
        self.assertIn('usage', self.preset('gold', code=2))
        self.assertEqual(self.read(self.look), {'preset': 'bubble'})

    def test_it_knows_every_look_of_live_js(self):
        with open(LIVE) as f:
            known = re.findall(r"^   '?(\w+)'?:\s+\{ depth:", f.read(), re.M)
        self.assertEqual(sorted(known), sorted(m.PRESET_NAMES))
        for name in known:
            self.preset(name)
            self.assertEqual(self.read(self.look), {'preset': name})

    def test_light_and_dark_keep_the_look_made_by_hand(self):
        self.preset('1984')
        own = {'preset': 'marble', 'tint': 0.5}
        self.write(self.look, own)
        self.preset('1984', '--mode', 'light')              # what glass-appearance does
        self.assertEqual(self.read(self.look), own)
        self.assertEqual(self.read(self.spice)['opacity']['value'], 58)
        self.preset('liquid', '--mode', 'dark')
        self.assertEqual(self.read(self.look), {'preset': 'water'})
        self.assertIn('look = water', self.preset('status'))
        self.write(self.look, own)
        self.preset('1984', '--keep-look')
        self.assertEqual(self.read(self.look), own)
        self.assertIn('look = marble, changed by hand: tint', self.preset('status'))

    def test_the_panel_is_glass_like_the_ministry(self):
        self.preset('1984')
        rows = {row['application']: row for row in self.read(self.spice)['windows-inclusion-list']['value']}
        self.assertEqual(rows['kitty.desktop'], ROW)
        for name in (m.WM_CLASS, m.PROGRAM + '.desktop', 'Ministry-of-truth'):
            row = rows[name]
            self.assertEqual((row['enabled'], row['corner_radius'], row['own_corners'], row['opacity']), (True, 18, True, 14), name)
        self.assertIn({'application': m.WM_CLASS, 'enabled': True}, self.read(self.corners)['windows-exclusion-list']['value'])
        before = self.read(self.spice)
        self.preset('1984')
        self.assertEqual(self.read(self.spice), before)     # no second row

    def test_original_puts_everything_back(self):
        for had in (None, {'preset': 'marble', 'light': 0.1}):
            shutil.rmtree(os.path.join(self.home, '.local'), True)
            if had:
                self.write(self.look, had)
            before = self.read(self.spice), self.read(self.corners)
            self.preset('liquid')
            self.preset('bubble')
            self.preset('original')
            self.assertEqual((self.read(self.spice), self.read(self.corners)), before)
            self.assertEqual(self.read(self.look) if os.path.exists(self.look) else None, had)


# ---- all together on a private bus ------------------------------------------------------------------

HOST = """
const { Gio, GLib } = imports.gi;
let later = null;
const Meta = { LaterType: {}, later_add: (_, fn) => { later = fn; return 1; }, later_remove: () => { later = null; } };
const source = imports.byteArray.toString(GLib.file_get_contents(ARGV[0])[1]);
const { Live } = new Function('imports', 'global', source + '; return { Live };')(
    { gi: { Gio, GLib, Meta }, byteArray: imports.byteArray }, { logError: e => printerr(e) });
const live = new Live({ apply: look => print(JSON.stringify(look)), motion: () => true });
const loop = new GLib.MainLoop(null, false);
GLib.timeout_add(0, 5, () => { let fn = later; later = null; if (fn) fn(); return true; });
GLib.unix_signal_add(0, 15, () => { live.disable(); loop.quit(); return false; });
Gio.bus_own_name(Gio.BusType.SESSION, 'org.Cinnamon', 0, null, () => { live.enable(); print('ready'); }, () => loop.quit());
loop.run();
"""
# libdbus cannot look up a TCP address where only the loopback device exists, so dbus-send is GIO here
SEND = """#!/usr/bin/python3
import os, sys
from gi.repository import Gio, GLib
flags = Gio.DBusConnectionFlags
bus = Gio.DBusConnection.new_for_address_sync(os.environ['DBUS_SESSION_BUS_ADDRESS'], flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION, None, None)
args = {a.split('=')[0]: a.split('=')[-1] for a in sys.argv[1:] if a.startswith('--')}
path, name, *rest = [a for a in sys.argv[1:] if not a.startswith('--')]
values = [a.removeprefix('string:') for a in rest]
bus.call_sync(args['--dest'], path, *name.rsplit('.', 1), GLib.Variant('(' + 's' * len(values) + ')', values), None, 0, 2000, None)
"""
CONF = """<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>tcp:host=127.0.0.1,port=0</listen><auth>ANONYMOUS</auth><allow_anonymous/>
<apparmor mode="disabled"/><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>"""


@unittest.skipUnless(CJS and shutil.which('dbus-daemon'), 'needs cjs and dbus-daemon')
class TogetherTest(Home):
    def setUp(self):
        super().setUp()
        conf = os.path.join(self.home, 'bus.conf')
        host = os.path.join(self.home, 'host.js')
        for path, text in ((conf, CONF), (host, HOST), (os.path.join(self.home, 'dbus-send'), SEND)):
            with open(path, 'w') as f:
                f.write(text)
        os.chmod(os.path.join(self.home, 'dbus-send'), 0o755)
        self.env['PATH'] = self.home + ':' + self.env['PATH']
        self.daemon = subprocess.Popen(['dbus-daemon', '--config-file=' + conf, '--print-address', '--nofork'],
                                       stdout=subprocess.PIPE, text=True)
        self.addCleanup(self.stop, self.daemon)
        self.env['DBUS_SESSION_BUS_ADDRESS'] = self.daemon.stdout.readline().strip()
        self.host = subprocess.Popen([CJS, host, LIVE], env=self.env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.stop, self.host)
        while (line := self.host.stdout.readline().strip()) != 'ready':
            self.assertTrue(line, 'live.js did not start')
        flags = Gio.DBusConnectionFlags
        self.bus = Gio.DBusConnection.new_for_address_sync(self.env['DBUS_SESSION_BUS_ADDRESS'],
                                                           flags.AUTHENTICATION_CLIENT | flags.MESSAGE_BUS_CONNECTION, None, None)
        self.addCleanup(self.bus.set_exit_on_close, False)
        self.news, self.gone = [], []
        self.link = m.Link(self.bus, lambda _: None, self.news.append, lambda: self.gone.append(1))

    def stop(self, process):
        if process.poll() is None:
            process.terminate()
            process.communicate(timeout=5)

    def until(self, condition, what):
        end = time.time() + 5
        while not condition():
            self.assertLess(time.time(), end, what)
            GLib.MainContext.default().iteration(False)
            time.sleep(0.002)

    def test_from_the_slider_to_the_glass_and_the_file(self):
        state = self.link.get()
        self.assertEqual((state['preset'], state['look']), ('1984', state['presets']['1984']))
        self.assertEqual(list(state['presets']), list(m.PRESET_NAMES))
        for n in range(101):
            self.link.push({'depth': n / 100})
        self.link.save()
        self.until(lambda: os.path.exists(self.look), 'not saved')
        self.assertEqual(self.read(self.look), {'preset': '1984', 'depth': 1})
        self.assertEqual(self.link.get()['preset'], 'custom')
        self.until(lambda: not self.link.in_flight, 'not answered')
        self.assertEqual((self.news, self.gone), ([], []))          # our own changes are no news

        # the command line, while the panel is open
        self.preset('marble')
        self.until(lambda: self.news, 'the panel is not told')
        self.assertEqual((self.news[-1]['preset'], self.news[-1]['look']), ('marble', state['presets']['marble']))
        self.assertEqual(self.read(self.look), {'preset': 'marble'})
        self.preset('original')
        self.until(lambda: self.news[-1]['look']['depth'] == 1, 'original did not arrive')
        self.assertEqual(self.read(self.look), {'preset': '1984', 'depth': 1})

        # a glide is under way and a last value has just been saved when Cinnamon stops
        self.link.preset('bubble')
        self.link.push({'tint': 0.9})
        self.link.save()
        self.link.get()                                             # answered after all of them
        self.host.terminate()
        out, err = self.host.communicate(timeout=5)
        self.assertEqual((self.host.returncode, err), (0, ''))
        self.assertEqual(self.read(self.look), {'preset': 'bubble', 'tint': 0.9})
        applied = [json.loads(line) for line in out.split()]
        self.assertTrue(applied and all(set(one) == set(m.KEYS) for one in applied))
        self.assertIsNone(self.link.get())
        self.link.push({'depth': 0.1})
        self.link.flush()
        self.until(lambda: self.gone, 'the end of Cinnamon was not noticed')


if __name__ == '__main__':
    unittest.main()
