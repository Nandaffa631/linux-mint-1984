#!/usr/bin/python3
"""Headless tests of scripts/glass-wallpaper and glass-wallpaper-feed:  python3 -B tests/wallpaper_cli_test.py

Everything runs in a throw-away HOME with GSettings in a key file, so the real desktop is never touched.
"""
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLI = os.path.join(REPO, 'scripts', 'glass-wallpaper')
FEED = os.path.join(REPO, 'scripts', 'glass-wallpaper-feed')
BG = 'org.cinnamon.desktop.background'


class Desktop(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='gw-test-')
        home = os.path.join(self.tmp, 'home')
        self.env = dict(os.environ, HOME=home, XDG_CONFIG_HOME=home + '/.config', XDG_DATA_HOME=home + '/.local/share',
                        XDG_STATE_HOME=home + '/.local/state', XDG_CACHE_HOME=home + '/.cache',
                        GSETTINGS_BACKEND='keyfile', DBUS_SESSION_BUS_ADDRESS='unix:path=/nonexistent',
                        GLASS_WALLPAPER_EXT=os.path.join(REPO, 'extensions', 'glass-wallpaper@liquid-glass'))
        self.env.pop('DISPLAY', None)
        os.makedirs(home)
        self.data = home + '/.local/share/glass-wallpaper'
        self.state_file = home + '/.config/glass-wallpaper/state.json'
        self.pictures = os.path.join(self.tmp, 'pictures')
        os.makedirs(self.pictures)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # helpers
    def cli(self, *args, ok=True):
        r = subprocess.run([sys.executable, '-B', CLI, *args], env=self.env, capture_output=True, text=True, timeout=60)
        if ok:
            self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        return r

    def gset(self, schema, key, value):
        subprocess.run(['gsettings', 'set', schema, key, value], env=self.env, check=True,
                       capture_output=True, timeout=30)

    def uri(self):
        r = subprocess.run(['gsettings', 'get', BG, 'picture-uri'], env=self.env, capture_output=True,
                           text=True, check=True, timeout=30)
        return r.stdout.strip().strip("'")

    def path(self):
        return self.uri().replace('file://', '')

    def picture(self, name, colour='red', size='320x180', extra=()):
        out = os.path.join(self.pictures, name)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color={colour}:size={size}',
                        *extra, '-frames:v', '1', out], check=True, timeout=60)
        return out

    def animation(self, name, seconds=1.0, rate=10):
        out = os.path.join(self.pictures, name)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i',
                        f'testsrc=size=320x180:rate={rate}:duration={seconds}', out], check=True, timeout=60)
        return out

    def use(self, path):
        """What any program does when it sets the wallpaper."""
        self.gset(BG, 'picture-uri', 'file://' + path)

    def library(self):
        with open(self.data + '/library.json') as f:
            return json.load(f)

    def state(self):
        with open(self.state_file) as f:
            return json.load(f)


class Adoption(Desktop):
    def test_picture_is_copied_and_survives_deleting_the_original(self):
        src = self.picture('own.jpg')
        self.use(src)
        self.cli('adopt')
        copy = self.path()
        self.assertTrue(copy.startswith(self.data + '/stills/'), copy)
        with open(src, 'rb') as a, open(copy, 'rb') as b:
            self.assertEqual(a.read(), b.read())
        shutil.rmtree(self.pictures)
        self.cli('adopt')                                   # what enable() runs at the next login
        self.assertEqual(self.path(), copy)
        self.assertTrue(os.path.isfile(copy))
        self.assertEqual(self.library()['last_good'], 'file://' + copy)

    def test_missing_file_at_login_uses_the_kept_copy(self):
        src = self.picture('own.jpg')
        self.use(src)
        self.cli('adopt')
        copy = self.path()
        os.unlink(src)
        self.use(src)                                       # the setting still points at the original
        self.assertIn('showing the copy', self.cli('adopt').stdout)
        self.assertEqual(self.path(), copy)

    def test_missing_unknown_file_shows_last_good_never_black(self):
        self.use(self.picture('own.jpg'))
        self.cli('adopt')
        good = self.path()
        self.use('/media/unplugged/drive/photo.jpg')
        self.cli('adopt')
        self.assertEqual(self.path(), good)
        self.assertEqual(self.library()['pending'], 'file:///media/unplugged/drive/photo.jpg')

    def test_missing_file_with_an_empty_library_still_shows_something(self):
        self.use('/media/unplugged/drive/photo.jpg')
        self.cli('adopt')
        self.assertTrue(os.path.isfile(self.path()), self.path())

    def test_slideshow_is_left_alone(self):
        src = self.picture('own.jpg')
        self.use(src)
        self.gset(BG + '.slideshow', 'slideshow-enabled', 'true')
        self.assertIn('slideshow', self.cli('adopt').stdout)
        self.assertEqual(self.path(), src)
        self.assertFalse(os.path.exists(self.data + '/stills'))

    def test_gif_heic_like_formats_are_stored_as_png(self):
        gif = self.animation('still.gif', seconds=0.1, rate=10)       # one frame
        self.use(gif)
        self.cli('adopt')
        self.assertTrue(self.path().endswith('.png'), self.path())
        svg = os.path.join(self.pictures, 'a.svg')
        with open(svg, 'w') as f:
            f.write('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="36"><rect width="64" height="36"/></svg>')
        self.use(svg)
        self.cli('adopt')
        self.assertTrue(self.path().endswith('.png'), self.path())

    def test_exif_rotated_photo_is_stored_upright(self):
        src = self.picture('phone.jpg', size='320x180')
        # an APP1 segment with one tag, Orientation = 6, as a phone held upright writes it
        tiff = b'MM\x00*\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00'
        app1 = b'Exif\x00\x00' + tiff
        with open(src, 'rb') as f:
            raw = f.read()
        with open(src, 'wb') as f:
            f.write(raw[:2] + b'\xff\xe1' + (len(app1) + 2).to_bytes(2, 'big') + app1 + raw[2:])
        self.assertEqual(self.probe(src), ('320', '180', '6'))
        self.use(src)
        self.cli('adopt')
        self.assertTrue(self.path().startswith(self.data + '/stills/'))
        self.assertTrue(self.path().endswith('.jpg'))
        self.assertEqual(self.probe(self.path()), ('180', '320', 'None'))

    def probe(self, path):
        code = ('import sys, gi; gi.require_version("GdkPixbuf", "2.0"); from gi.repository import GdkPixbuf; '
                'p = GdkPixbuf.Pixbuf.new_from_file(sys.argv[1]); '
                'print(p.get_width(), p.get_height(), p.get_option("orientation"))')
        r = subprocess.run([sys.executable, '-c', code, path], capture_output=True, text=True, check=True, timeout=30)
        return tuple(r.stdout.split())

    def test_animated_gif_set_elsewhere_stays_still_and_is_offered(self):
        gif = self.animation('move.gif')
        self.use(gif)
        self.cli('adopt')
        self.assertTrue(self.path().endswith('.png'))
        self.assertEqual(self.state()['kind'], 'static')
        kinds = sorted(i['kind'] for i in self.library()['items'].values())
        self.assertEqual(kinds, ['still', 'video'])

    def test_a_file_that_is_no_picture_is_left_alone(self):
        bad = os.path.join(self.pictures, 'bad.jpg')
        with open(bad, 'w') as f:
            f.write('not a picture')
        self.use(bad)
        self.assertIn('left as it is', self.cli('adopt').stdout)
        self.assertEqual(self.path(), bad)

    def test_a_program_rewriting_one_file_does_not_pile_up_copies(self):
        for colour in ('red', 'green', 'blue'):
            src = self.picture('today.png', colour)
            self.use(src)
            self.cli('adopt')
        self.assertEqual(len(self.library()['items']), 1)
        self.assertEqual(len(os.listdir(self.data + '/stills')), 1)

    def test_picture_from_usr_share_is_not_copied(self):
        stock = None
        for base, _, files in os.walk('/usr/share/backgrounds'):
            stock = next((os.path.join(base, f) for f in files if f.endswith('.jpg')), stock)
        if not stock:
            self.skipTest('no stock backgrounds')
        self.use(stock)
        self.cli('adopt')
        self.assertEqual(self.path(), stock)
        self.assertEqual(self.library()['last_stock'], 'file://' + stock)


class Live(Desktop):
    def test_scene_writes_state_and_poster_per_appearance(self):
        self.use(self.picture('own.jpg'))
        self.gset('org.cinnamon.theme', 'name', 'LiquidGlass-Dark') if self.has_schema('org.cinnamon.theme') else None
        self.gset(BG + '.slideshow', 'slideshow-enabled', 'true')
        self.assertIn('slideshow', self.cli('set', 'iris').stdout)
        st = self.state()
        self.assertEqual((st['kind'], st['id'], st['paused']), ('shader', 'iris', False))
        self.assertEqual(self.uri(), st['posters']['night'])
        self.assertNotEqual(st['posters']['night'], st['posters']['day'])
        self.gset('org.cinnamon.theme', 'name', 'LiquidGlass-Light')
        self.cli('tone')
        self.assertEqual(self.uri(), st['posters']['day'])
        self.assertIn('live wallpaper poster', self.cli('adopt').stdout)     # our own change is not adopted

    def has_schema(self, name):
        return name in subprocess.run(['gsettings', 'list-schemas'], capture_output=True, text=True).stdout.split()

    def test_another_program_ends_the_live_wallpaper(self):
        self.cli('set', 'smoke')
        src = self.picture('new.jpg')
        self.use(src)
        self.cli('adopt')
        self.assertEqual(self.state()['kind'], 'static')
        self.assertTrue(self.path().startswith(self.data))

    def test_deleted_poster_is_made_again(self):
        self.cli('set', 'iris')
        os.unlink(self.path())
        self.cli('adopt')
        self.assertTrue(os.path.isfile(self.path()))
        self.assertEqual(self.state()['kind'], 'shader')

    def test_gif_import_makes_frames_at_screen_size(self):
        self.cli('set', self.animation('move.gif', seconds=1.5, rate=10))
        st = self.state()
        self.assertEqual((st['kind'], st['fps'], st['width'], st['height']), ('frames', 10, 1366, 768))
        frames = sorted(os.listdir(st['frames']))
        self.assertEqual(frames[0], '00000.jpg')
        self.assertEqual(len([f for f in frames if f.endswith('.jpg')]), 15)
        self.assertEqual(self.uri(), st['posters']['night'])
        self.assertFalse([f for f in os.listdir(self.data + '/live') if f.startswith('.tmp')])

    def test_pause_resume_next_and_list(self):
        self.cli('set', 'searchlights')
        self.cli('pause')
        self.assertTrue(self.state()['paused'])
        self.cli('resume')
        self.assertFalse(self.state()['paused'])
        self.cli('next')
        self.assertEqual(self.state()['id'], 'iris')
        self.assertIn('* iris', self.cli('list').stdout)

    def test_remove_and_undo(self):
        self.cli('set', self.picture('a.jpg', 'red'))
        self.cli('set', self.picture('b.jpg', 'blue'))
        b = self.path()
        item = os.path.splitext(os.path.basename(b))[0]
        self.cli('remove', item)
        self.assertNotIn(item, self.library()['items'])
        self.assertNotEqual(self.path(), b)
        self.assertTrue(os.path.isfile(b))                  # kept for Undo
        self.cli('restore', item)
        self.assertEqual(self.path(), b)

    def test_doctor_explains(self):
        self.use('/nowhere/at/all.jpg')
        out = self.cli('doctor', ok=False).stdout
        self.assertIn('The file is missing', out)
        self.assertIn('extension', out)

    def test_clear_messages(self):
        r = self.cli('set', 'no-such-thing', ok=False)
        self.assertEqual(r.returncode, 1)
        self.assertIn('glass-wallpaper list', r.stderr)
        self.assertEqual(self.cli('set', ok=False).returncode, 2)


class AtomicState(Desktop):
    def test_readers_never_see_half_a_file(self):
        self.cli('set', 'iris')
        stop = os.path.join(self.tmp, 'stop')
        code = ('import json,os,sys\nbad=n=0\nwhile not os.path.exists(sys.argv[2]):\n'
                '    try: json.load(open(sys.argv[1])); n+=1\n    except Exception: bad+=1\nprint(n,bad)')
        reader = subprocess.Popen([sys.executable, '-c', code, self.state_file, stop], stdout=subprocess.PIPE, text=True)
        for _ in range(8):
            self.cli('pause')
            self.cli('resume')
        open(stop, 'w').close()
        n, bad = map(int, reader.communicate(timeout=30)[0].split())
        self.assertGreater(n, 100)
        self.assertEqual(bad, 0)
        self.assertFalse([f for f in os.listdir(os.path.dirname(self.state_file)) if f.startswith('.tmp')])


class Feed(unittest.TestCase):
    W, H = 4, 2

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='gw-feed-')
        self.ring = os.path.join(self.tmp, 'ring.raw')
        # a stand-in decoder: frame n is n repeated, forever
        self.decoder = [sys.executable, '-c',
                        'import sys\nn=0\nwhile True:\n    sys.stdout.buffer.write(bytes([n%256])*32); n+=1']

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def start(self):
        p = subprocess.Popen([FEED, str(self.W), str(self.H), self.ring, *self.decoder],
                             stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.assertEqual(p.stdout.readline(), b'ready\n')
        return p

    def children(self, pid):
        r = subprocess.run(['pgrep', '-P', str(pid)], capture_output=True, text=True)
        return [int(x) for x in r.stdout.split()]

    def gone(self, pid, seconds=3):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                with open(f'/proc/{pid}/stat') as f:
                    if f.read().split(') ')[1][0] == 'Z':
                        return True
            except FileNotFoundError:
                return True
            time.sleep(0.05)
        return False

    def test_protocol_alternates_two_buffers(self):
        p = self.start()
        self.assertEqual(os.path.getsize(self.ring), 2 * self.W * self.H * 4)
        for i in range(5):
            p.stdin.write(b'n')
            p.stdin.flush()
            k = int(p.stdout.readline())
            self.assertEqual(k, i % 2)
            with open(self.ring, 'rb') as f:
                f.seek(k * 32)
                self.assertEqual(f.read(32), bytes([i]) * 32)
        p.stdin.close()
        self.assertEqual(p.wait(5), 0)
        self.assertFalse(os.path.exists(self.ring))
        p.stdout.close()

    def test_both_processes_end_when_the_reader_closes_its_pipe(self):
        p = self.start()
        kid = self.children(p.pid)[0]
        p.stdin.close()
        p.wait(5)
        self.assertTrue(self.gone(kid))
        p.stdout.close()

    def test_decoder_dies_even_if_the_helper_is_killed(self):
        p = self.start()
        kid = self.children(p.pid)[0]
        p.send_signal(signal.SIGKILL)
        p.wait(5)
        self.assertTrue(self.gone(kid))
        p.stdin.close()
        p.stdout.close()

    def test_helper_ends_when_the_reader_process_dies(self):
        # the reader is a separate process (stands in for Cinnamon) that gets SIGKILL
        code = ('import subprocess,sys,time\n'
                'p=subprocess.Popen(sys.argv[1:],stdin=subprocess.PIPE,stdout=subprocess.PIPE)\n'
                'p.stdout.readline()\nprint(p.pid,flush=True)\ntime.sleep(60)')
        shell = subprocess.Popen([sys.executable, '-c', code, FEED, str(self.W), str(self.H), self.ring, *self.decoder],
                                 stdout=subprocess.PIPE, text=True)
        helper = int(shell.stdout.readline())
        kid = self.children(helper)[0]
        shell.kill()
        shell.wait(5)
        shell.stdout.close()
        self.assertTrue(self.gone(helper), 'the helper is still there')
        self.assertTrue(self.gone(kid), 'the decoder is still there')


if __name__ == '__main__':
    unittest.main(verbosity=2)
