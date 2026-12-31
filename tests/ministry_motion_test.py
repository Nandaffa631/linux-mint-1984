#!/usr/bin/python3
"""Motion of the Ministry of Truth bar, without a display:  python3 -B tests/ministry_motion_test.py

The timeline and the sizing are pure; the wiring is run against stand-in widgets, and so is what the app
tells the glass about the pointer.
"""
import importlib.machinery
import importlib.util
import os
import re
import unittest
from unittest import mock

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(REPO, 'apps', 'ministry-of-truth', 'ministry-of-truth')
loader = importlib.machinery.SourceFileLoader('ministry', APP)
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('ministry', loader))
loader.exec_module(m)

FRAME = 1000000 // 60
LINE = 19


class Widget:
    """Enough of a Gtk widget for the code under test. Text is 10 px per character."""

    def __init__(self, children=()):
        self.opacity, self.sensitive, self.visible, self.mapped = 1.0, True, False, True
        self.text, self.min_height, self.heights = '', -1, []
        self.children, self.ticks, self.draws = list(children), [], 0

    def set_opacity(self, value): self.opacity = value
    def set_sensitive(self, value): self.sensitive = value
    def set_text(self, text): self.text = text
    def show(self): self.visible = True
    def hide(self): self.visible = False
    def show_all(self): self.visible = True
    def start(self): pass
    def stop(self): pass
    def queue_draw(self): self.draws += 1
    def get_mapped(self): return self.mapped
    def get_children(self): return self.children
    def get_child(self): return self.child
    def get_size(self): return 760, 200
    def get_allocated_width(self): return 730
    def get_preferred_height_for_width(self, width):
        lines = sum(max(1, -(-len(part) * 10 // width)) for part in self.text.split('\n'))
        return lines * LINE, lines * LINE

    def create_pango_layout(self, text):
        layout = Widget()
        layout.get_pixel_size = lambda: (20, LINE)
        return layout

    def set_min_content_height(self, height):
        self.min_height = height
        self.heights.append(height)

    def add_tick_callback(self, cb):
        self.ticks.append(cb)
        return len(self.ticks)

    def remove_tick_callback(self, ident): self.ticks[ident - 1] = None


class Clock:
    def __init__(self): self.now = 5000000
    def get_frame_time(self): return self.now


class Bar:
    """The application object, minus GTK."""

    def __init__(self):
        self.motion = m.Arrivals()
        self._tick_id = self._answer_h = 0
        self._answer_in = self._actions_in = self.busy = False
        self.bar = Widget()
        self.bar_answer, self.bar_scroll, self.bar_spinner = Widget(), Widget(), Widget()
        self.bar_scroll.child = self.bar_answer          # the viewport adds nothing here
        self.bar_actions = Widget([Widget() for _ in range(5)])
        self.full_view = None
        self.answer = ''

    def __getattr__(self, name):
        return getattr(m.Ministry, name).__get__(self)

    def frames(self, count, step=FRAME):
        clock = self.__dict__.setdefault('clock', Clock())
        for _ in range(count):
            if not self._tick_id:
                return
            clock.now += step
            self.bar.ticks[self._tick_id - 1](self.bar, clock)


class Timeline(unittest.TestCase):
    def test_curve(self):
        self.assertEqual((m.ease_out(-1), m.ease_out(0), m.ease_out(1), m.ease_out(2)), (0, 0, 1, 1))
        samples = [m.ease_out(i / 100) for i in range(101)]
        self.assertEqual(samples, sorted(samples))
        self.assertGreater(m.ease_out(0.25), 0.6)          # fast start, soft end

    def test_tempo(self):
        self.assertTrue(0.16 <= m.SPINNER_S <= 0.24 and 0.16 <= m.ARRIVE_S <= 0.24)
        self.assertEqual(m.STAGGER_S, 0.025)

    def test_starts_hidden_and_ends_in_place(self):
        a = m.Arrivals()
        a.add('x', 0.2)
        self.assertEqual(a.value('x'), (0.0, m.RISE_PX))
        now = 0
        while a.items:
            now += FRAME
            self.assertEqual(a.tick(now), ['x'])
        self.assertLessEqual(now, 0.2e6 + 2 * FRAME)
        self.assertEqual(a.value('x'), (1.0, 0.0))
        self.assertIsNone(a.last)

    def test_late_frame_does_not_jump(self):
        a = m.Arrivals()
        a.add('x', 0.2)
        a.tick(1000000)
        a.tick(1500000)                                      # half a second late
        self.assertAlmostEqual(a.items['x'][0], 1 / 30)

    def test_idle_time_is_not_counted(self):
        a = m.Arrivals()
        a.add('x', 0.2)
        a.tick(0)
        a.drop('x')
        a.add('y', 0.2)
        a.tick(90000000)
        self.assertEqual(a.items['y'][0], 0.0)

    def test_stagger(self):
        a = m.Arrivals()
        a.add(0, 0.2)
        a.add(1, 0.2, m.STAGGER_S)
        a.tick(0)
        a.tick(20000)
        self.assertGreater(a.value(0)[0], 0)
        self.assertEqual(a.value(1)[0], 0)


class Sizes(unittest.TestCase):
    def test_blocks_of_lines(self):
        self.assertEqual(m.answer_height(LINE, LINE), 3 * LINE)
        self.assertEqual(m.answer_height(3 * LINE, LINE), 3 * LINE)
        self.assertEqual(m.answer_height(4 * LINE, LINE), 6 * LINE)
        self.assertEqual(m.answer_height(12 * LINE, LINE), m.ANSWER_MAX)
        self.assertEqual(m.answer_height(5000, LINE), m.ANSWER_MAX)

    def test_never_shrinks_and_few_steps(self):
        height, seen = 0, []
        for lines in range(1, 40):
            height = m.answer_height(lines * LINE, LINE, height)
            seen.append(height)
        self.assertEqual(sorted(set(seen)), [57, 114, 171, 230])
        self.assertEqual(m.answer_height(LINE, LINE, 171), 171)

    def test_position(self):
        self.assertEqual(m.bar_position(0, 0, 1366, 760), (303, 56))
        self.assertEqual(m.bar_position(1366, 100, 600, 760), (1366, 156))


class Wiring(unittest.TestCase):
    def test_reserved_room_then_one_arrival(self):
        app = Bar()
        app._reserve()
        buttons = app.bar_actions.children
        self.assertTrue(app.bar_scroll.visible and app.bar_actions.visible)
        self.assertTrue(all(b.opacity == 0 and not b.sensitive for b in buttons))
        self.assertEqual(app.bar_scroll.heights, [57])
        self.assertEqual(app.bar.ticks, [])                  # nothing moves, nothing ticks

        app._set_answer('36.')
        self.assertEqual((app.bar_answer.text, app.bar_answer.opacity), ('36.', 0.0))
        app.frames(3)
        seen = app.bar_answer.opacity
        app._set_answer('36. More of it.')
        self.assertEqual(app.bar_answer.text, '36. More of it.')       # text never waits
        self.assertEqual(app.bar_answer.opacity, seen)                 # and does not fade again
        app.frames(30)
        self.assertEqual(app.bar_answer.opacity, 1.0)
        self.assertEqual(app._tick_id, 0)

        app._show_actions(True)
        self.assertTrue(all(b.sensitive for b in buttons))
        app.frames(4)
        opacities = [b.opacity for b in buttons]
        self.assertEqual(opacities, sorted(opacities, reverse=True))
        self.assertGreater(opacities[0], opacities[-1])
        app.frames(30)
        self.assertEqual([b.opacity for b in buttons], [1.0] * 5)
        self.assertEqual(app._tick_id, 0)
        self.assertEqual(app.bar_scroll.heights, [57])       # the window never grew again

        app._show_actions(True)                              # a second call does not replay it
        self.assertEqual((app._tick_id, buttons[0].opacity), (0, 1.0))

    def test_long_answer_grows_in_steps(self):
        app = Bar()
        app._reserve()
        text = ''
        for _ in range(400):
            text += 'word '
            app._set_answer(text)
        self.assertEqual(app.bar_scroll.heights, [57, 114, 171, 230])

    def test_a_full_answer_area_is_not_measured_again(self):
        app = Bar()
        app._reserve()
        app._set_answer('x' * 2000)
        self.assertEqual(app._answer_h, m.ANSWER_MAX)
        app.bar_answer.get_preferred_height_for_width = mock.Mock(side_effect=AssertionError('measured'))
        app._set_answer('x' * 2100)
        self.assertEqual(app.bar_answer.text, 'x' * 2100)
        self.assertEqual(app.bar_scroll.heights, [57, m.ANSWER_MAX])
        del app.bar_answer.get_preferred_height_for_width
        app._reserve()                                        # the next question is measured again
        self.assertEqual(app.bar_scroll.min_height, 57)

    def test_empty_answer_and_new_question_release_the_room(self):
        app = Bar()
        app._reserve()
        app._set_answer('x' * 2000)
        app._set_answer('')
        self.assertEqual((app.bar_scroll.min_height, app.bar_scroll.visible), (-1, False))
        app._reserve()
        self.assertEqual(app.bar_scroll.min_height, 57)

    def test_no_motion_when_disabled_or_hidden(self):
        app = Bar()
        app.bar.mapped = False
        app._show_actions(True)
        self.assertEqual((app.bar.ticks, app.bar_actions.children[4].opacity), ([], 1.0))

        real = m.Gtk.Settings
        off = type('Off', (), {'get_property': lambda self, name: False})
        m.Gtk.Settings = type('Settings', (), {'get_default': staticmethod(off)})
        try:
            app = Bar()
            app._set_answer('hello')
            self.assertEqual((app.bar.ticks, app.bar_answer.opacity), ([], 1.0))
        finally:
            m.Gtk.Settings = real

    def test_hiding_settles_and_stops_the_clock(self):
        app = Bar()
        app._show_actions(True)
        app.frames(2)
        app._settle()
        self.assertEqual(app.bar.ticks, [None])
        self.assertEqual([b.opacity for b in app.bar_actions.children], [1.0] * 5)
        self.assertEqual((app._tick_id, app.motion.items), (0, {}))

    def test_spinner(self):
        app = Bar()
        real, m.write_state = m.write_state, lambda busy: None
        try:
            app._set_busy(True)
            self.assertEqual(app.bar_spinner.opacity, 0.0)
            app._set_busy(False)
            app.frames(3)
        finally:
            m.write_state = real
        self.assertEqual((app.bar_spinner.visible, app._tick_id, app.motion.items), (False, 0, {}))

    def test_rise_is_paint_only(self):
        app = Bar()
        app._show_actions(True)
        moved = []
        context = type('Cairo', (), {'translate': lambda self, x, y: moved.append((x, y))})()
        button = app.bar_actions.children[0]
        self.assertFalse(app._draw_risen(button, context))
        app.frames(30)
        app._draw_risen(button, context)
        self.assertEqual(moved, [(0, m.BUTTON_RISE_PX)])
        self.assertLess(m.BUTTON_RISE_PX, m.RISE_PX)


def build_bar():
    """Run the real _make_bar against a mock toolkit: (app, window)."""
    class App:
        cfg = {'model': 'local'}

        def __init__(self):
            self.motion = m.Arrivals()
            self._tick_id = self._answer_h = 0
            self._answer_in = self._actions_in = self.busy = False
            self.full = self.full_view = None

        def _place_bar(self):                                                   # needs a real monitor
            return False

        def __getattr__(self, name):
            return getattr(m.Ministry, name).__get__(self)

    gtk = mock.MagicMock()
    for kind in ('Window', 'Box', 'Label', 'Entry', 'Spinner', 'ScrolledWindow', 'Button'):
        getattr(gtk, kind).side_effect = lambda *a, **k: mock.MagicMock()      # one object each
    app = App()
    with mock.patch.multiple(m, Gtk=gtk, Gdk=mock.MagicMock(), GLib=mock.MagicMock(),
                             light_appearance=lambda: False, compositor_glass=lambda: True):
        app._make_bar()
    return app, app.bar


class Building(unittest.TestCase):
    def test_answer_sits_at_the_top_of_its_room(self):
        app, _ = build_bar()
        app.bar_answer.set_yalign.assert_called_once_with(0)

    def test_nothing_reaches_a_destroyed_bar(self):
        app, win = build_bar()
        dead = (app.bar_entry, app.bar_answer, app.bar_scroll, app.bar_actions, app.bar_spinner)
        app._tick_id, app._answer_h = 1, 171
        app._answer_in = app._actions_in = True
        app.motion.add(app.bar_answer, 0.2)
        destroy = [c.args[1] for c in win.connect.call_args_list if c.args[0] == 'destroy']
        self.assertEqual(len(destroy), 1)
        destroy[0](win)
        self.assertEqual((app._answer_in, app._actions_in), (False, False))
        for widget in dead:
            widget.reset_mock()
        dead[2].get_allocated_width.return_value = 0         # a dead widget has no size left
        with mock.patch.multiple(m, GLib=mock.MagicMock(), write_state=lambda busy: None):
            app._reserve()
            app._set_busy(True)
            app._set_answer('still streaming')
            app._show_actions(True)
            app._set_busy(False)
            app._set_answer('')
            app._settle()
        self.assertEqual([w.mock_calls for w in dead], [[]] * 5)
        self.assertEqual((app.answer, app._tick_id, app._answer_h, app.motion.items), ('', 0, 0, {}))


class Water(unittest.TestCase):
    """What the shell hears, so that the glass ripples where the window is touched."""

    def setUp(self):
        self.said = []
        bus = mock.Mock()
        bus.emit_signal = lambda dest, path, iface, name, args: self.said.append(
            (path, iface, name, args.unpack() if args else None))
        self.app = Bar()
        self.app.get_dbus_connection = lambda: bus
        self.win = mock.Mock()
        self.win.get_window.return_value.get_origin.return_value = (1, 303, 56)
        self.win.get_scale_factor.return_value = 1

    def names(self): return [(name, args) for _, _, name, args in self.said]

    def crossing(self, detail=m.Gdk.NotifyType.ANCESTOR, mode=m.Gdk.CrossingMode.NORMAL):
        return self.app._on_pointer_in(self.win, mock.Mock(detail=detail, mode=mode))

    def test_the_pointer_comes_in(self):
        self.assertFalse(self.crossing())
        self.assertEqual(self.said, [('/org/liquidglass/Glass', 'org.liquidglass.Glass', 'PointerEntered', None)])
        self.crossing(detail=m.Gdk.NotifyType.INFERIOR)            # back from a child
        self.crossing(mode=m.Gdk.CrossingMode.UNGRAB)              # a menu closed
        self.crossing(mode=m.Gdk.CrossingMode.GTK_UNGRAB)
        self.assertEqual(len(self.said), 1)

    def test_a_press_is_told_in_pixels_of_the_screen(self):
        self.app._ripple('press', self.win, 100.4, 20.0)
        self.win.get_scale_factor.return_value = 2
        self.app._ripple('press', self.win, 100, 20)
        self.assertEqual(self.names(), [('Touched', ('press', 403, 76)), ('Touched', ('press', 806, 152))])

    def test_every_window_listens_without_taking_the_click(self):
        gtk = mock.MagicMock()
        with mock.patch.multiple(m, Gtk=gtk, Gdk=mock.MagicMock()):
            self.app._transparent(self.win)
        press = gtk.GestureMultiPress.new.return_value
        gtk.GestureMultiPress.new.assert_called_once_with(self.win)
        self.assertIs(self.win.press, press)                       # kept, or it would be collected
        press.set_button.assert_called_once_with(0)
        press.set_propagation_phase.assert_called_once_with(gtk.PropagationPhase.CAPTURE)
        press.set_state.assert_not_called()
        name, pressed = press.connect.call_args.args
        self.assertEqual(name, 'pressed')
        pressed(press, 1, 10.0, 12.0)
        self.assertEqual(self.names(), [('Touched', ('press', 313, 68))])

    def question(self, text, end=80, offset=12):
        entry = mock.Mock()
        entry.get_text.return_value = text
        entry.get_layout_offsets.return_value = (offset, 9)
        entry.get_layout.return_value.get_pixel_size.return_value = (end, 19)
        entry.get_allocated_width.return_value = 730
        entry.get_allocated_height.return_value = 38
        entry.get_toplevel.return_value = self.win
        entry.translate_coordinates = lambda win, x, y: (x + 14, y + 50)
        app = self.app
        app.cfg, app.log, app.messages, app.last_user = {}, [], [], ''
        with mock.patch.multiple(m, write_state=lambda busy: None, ask_stream=mock.Mock(),
                                 GLib=mock.Mock(Variant=m.GLib.Variant)):
            app._send(entry)
        return entry

    def test_a_question_falls_in_where_its_last_word_was_typed(self):
        entry = self.question('what is 15% of 240?')
        self.assertEqual(self.names(), [('Touched', ('send', 303 + 14 + 92, 56 + 50 + 19))])
        entry.set_text.assert_called_once_with('')

    def test_a_long_question_falls_in_at_the_end_of_the_field(self):
        self.question('x' * 300, end=2400, offset=-600)
        self.assertEqual(self.names()[0][1][1], 303 + 14 + 730)

    def test_nothing_is_sent_and_nothing_falls(self):
        self.question('   ')
        self.app.busy = True
        self.question('still thinking')
        self.assertEqual(self.said, [])

    def test_without_a_bus_nothing_breaks(self):
        self.app.get_dbus_connection = lambda: None
        self.app._ripple('press', self.win, 1, 1)
        self.crossing()
        self.assertEqual(self.said, [])


class Style(unittest.TestCase):
    def test_transitions_are_colour_only(self):
        css = m.CSS.decode()
        rules = re.findall(r'transition:([^;]*);', css)
        self.assertEqual(len(rules), 2)
        for rule in rules:
            names = re.findall(r'([a-z-]+) \d+ms', rule)
            self.assertEqual(names, ['background-color', 'border-color', 'color'])

    def test_css_parses(self):
        m.Gtk.CssProvider().load_from_data(m.CSS)


if __name__ == '__main__':
    unittest.main()
