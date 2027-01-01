#!/usr/bin/env python3
# Runs the glass shader without a screen (glass_gl.py) and checks what must hold whatever it looks like:
#   - it fills exactly the shape the corner effect cuts out, and nothing outside it
#   - with the sway, a spent ripple and a pointer that has gone at zero it is still, pixel for pixel
#   - a clear flat slab with every light off shows what is behind it, unchanged
#   - each slider of the look changes the picture, and never makes a hole or a broken pixel
#   - what is behind it is never turned over under the pointer
#   - text on it reaches 4.5:1 for every look over white, black, orange and grey
# Run: python3 -I tests/glass-shader-check.py
import importlib.util, os, random, sys
from PIL import Image, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location('glass_gl', os.path.join(ROOT, 'tests', 'glass_gl.py'))
gl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gl)

W, H = 360, 240
random.seed(1984)
blocks = [[(random.randrange(256), random.randrange(256), random.randrange(256)) for _ in range(W // 8 + 1)]
          for _ in range(H // 8 + 1)]
busy = gl.texture(W, H, bytes(b for y in range(H) for x in range(W) for b in (*blocks[y // 8][x // 8], 255)))
target = gl.Target(W, H)
with open(os.path.join(ROOT, 'extensions/blur-cinnamon-patched/6.0/refraction.glsl')) as f:
    glass = gl.program(f.read())

PRESETS = gl.presets()
DEFAULT = PRESETS['1984']
KEYS = tuple(DEFAULT)
SHAPES = {
    'card': dict(clip_x0=28, clip_y0=20, clip_width=302, clip_height=196, corner_radius=18),
    'thin card': dict(clip_x0=28, clip_y0=60, clip_width=302, clip_height=80, corner_radius=18),
    'bar': dict(clip_x0=40, clip_y0=90, clip_width=252, clip_height=34, corner_radius=17),
    'dock': dict(clip_x0=20, clip_y0=120, clip_width=320, clip_height=50, corner_radius=18),
    'tooltip': dict(clip_x0=100, clip_y0=100, clip_width=70, clip_height=26, corner_radius=8),
    'square': dict(clip_x0=80, clip_y0=20, clip_width=196, clip_height=196, corner_radius=0),
}
REST = dict.fromkeys(('sway_bx', 'sway_by', 'sway_lx', 'sway_ly', 'sway_hx', 'sway_hy', 'sway_w0x', 'sway_w0y',
                      'sway_w0t', 'sway_w0a', 'sway_w1x', 'sway_w1y', 'sway_w1t', 'sway_w1a', 'touch_x', 'touch_y',
                      'touch_on', 'touch_press'), 0.0)
failed = 0

def report(ok, text):
    global failed
    failed += not ok
    print(('ok   ' if ok else 'FAIL ') + text)

def draw(backdrop, shape, look=DEFAULT, legible=1.0, **more):
    return target.render(glass, backdrop, {'width': W, 'height': H, 'opacity_factor': 1, 'lg_scale': 1,
                                           'legible': legible, **shape, **REST,
                                           **{'lg_' + k: look[k] for k in KEYS}, **more})

def differing(a, b):
    return sum(1 for i in range(0, len(a), 4) if a[i:i + 4] != b[i:i + 4])

masks = {}
def mask(name, margin):
    """White where the middle of a pixel is inside the rounded rectangle by at least `margin` px."""
    if (name, margin) not in masks:
        shape = SHAPES[name]
        hw, hh, r = shape['clip_width'] / 2, shape['clip_height'] / 2, shape['corner_radius']
        cells = bytearray()
        for y in range(H):
            qy = abs(y + .5 - shape['clip_y0'] - hh) - hh + r
            for x in range(W):
                qx = abs(x + .5 - shape['clip_x0'] - hw) - hw + r
                out = (max(qx, 0) ** 2 + max(qy, 0) ** 2) ** .5 + min(max(qx, qy), 0) - r
                cells.append(255 if out <= -margin else 0)
        masks[name, margin] = Image.frombytes('L', (W, H), bytes(cells))
    return masks[name, margin]

def picture(raw):
    return Image.frombytes('RGBA', (W, H), raw)

def count(image, where, test):
    """How many of the masked pixels of a one-channel image pass the test."""
    return sum(n for value, n in enumerate(image.histogram(where)) if test(value))

# ---- shape and rest ----------------------------------------------------------------------------
for name, shape in SHAPES.items():
    image = draw(busy, shape)
    alpha = picture(image).getchannel('A')
    holes = count(alpha, mask(name, .5), lambda v: v != 255)
    spill = count(alpha, ImageChops.invert(mask(name, -1.5)), lambda v: v)
    report(holes == 0 and spill == 0, f'{name}: {holes} holes inside, {spill} px outside its shape')
    moving = draw(busy, shape, sway_hy=1, sway_bx=6, sway_w0x=60, sway_w0y=20, sway_w0t=.12, sway_w0a=9)
    spent = draw(busy, shape, sway_hy=1, sway_w0x=60, sway_w0y=20, sway_w0t=.95, sway_w0a=9)
    gone = draw(busy, shape, touch_x=50, touch_y=15)
    here = draw(busy, shape, touch_x=50, touch_y=15, touch_on=1)
    down = draw(busy, shape, touch_x=50, touch_y=15, touch_on=1, touch_press=1)
    report(differing(image, moving) > 500 and differing(image, spent) == 0,
           f'{name}: sways in {differing(image, moving)} px, a spent ripple leaves {differing(image, spent)}')
    report(differing(image, here) > 500 and differing(here, down) > 300 and differing(image, gone) == 0,
           f'{name}: the pointer changes {differing(image, here)} px, a press {differing(here, down)}, '
           f'once gone {differing(image, gone)}')

# ---- the look ----------------------------------------------------------------------------------
nothing = dict.fromkeys(KEYS, 0.0) | {'clarity': 1.0}
card = SHAPES['card']
plain = draw(busy, card, nothing, legible=0.0)
# no lens at all: only the rim may differ
behind = Image.frombytes('RGB', (W, H), bytes(b for y in range(H) for x in range(W) for b in blocks[y // 8][x // 8]))
difference = ImageChops.difference(picture(plain).convert('RGB'), behind)
far = sum(count(band, mask('card', 6), lambda v: v > 2) for band in difference.split())
report(far == 0, f'everything off: {far} values differ from what is behind')
for key in KEYS:
    pointer = dict(touch_x=60, touch_y=60, touch_on=1) if key == 'touch' else {}
    low, high = (draw(busy, card, DEFAULT | {key: v}, **pointer) for v in (0.0, 1.0))
    changed = differing(low, high)
    opaque = not any(count(picture(image).getchannel('A'), mask('card', .5), lambda v: v != 255) for image in (low, high))
    report(changed > 1500 and opaque, f'{key} from 0 to 1 changes {changed} px')

# ---- under the pointer --------------------------------------------------------------------------
# dark on the left, bright on the right: however large the drop makes it, it must not show them swapped
half = gl.texture(W, H, bytes(b for y in range(H) for x in range(W) for b in ((230,) * 3 if x >= 179 else (20,) * 3) + (255,)))
looks = dict(PRESETS) | {f'{name}, {key} {value}': PRESETS[name] | {key: float(value)}
                         for name in PRESETS for key in ('touch', 'dispersion', 'refraction', 'depth') for value in (0, 1)}
swapped = []
for name, look in looks.items():
    for press in (0, 1):
        image = picture(draw(half, card, look, legible=0.0, touch_x=151, touch_y=98, touch_on=1, touch_press=press)).convert('RGB')
        for band, colour in zip(image.split(), ('red', 'green', 'blue')):
            left, right = (sum(band.crop((x, 112, x + 8, 124)).getdata()) for x in (168, 183))
            if right < left + 96:
                swapped.append(f'{name}{", pressed" if press else ""}: {colour}')
report(not swapped, f'nothing is turned over under the pointer in {len(looks)} looks' + ''.join('\n       ' + s for s in swapped[:12]))

# ---- legibility --------------------------------------------------------------------------------
def linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def relative(rgb):
    return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])

def contrast(a, b):
    low, high = sorted((relative(a), relative(b)))
    return (high + 0.05) / (low + 0.05)

# where each surface puts its text: x and y from its edges
TEXT = {'card': (20, 16), 'thin card': (20, 16), 'bar': (20, 8), 'dock': (20, 12), 'tooltip': (9, 6)}

def worst(image, shape, room, text, alpha):
    x0, y0 = shape['clip_x0'] + room[0], shape['clip_y0'] + room[1]
    x1, y1 = shape['clip_x0'] + shape['clip_width'] - room[0], shape['clip_y0'] + shape['clip_height'] - room[1]
    colours = [c for _, c in picture(image).convert('RGB').crop((x0, y0, x1, y1)).getcolors(W * H)]
    result = 21.0
    for colour in colours:
        ground = [v / 255 for v in colour]
        result = min(result, contrast([alpha * t + (1 - alpha) * v for t, v in zip(text, ground)], ground))
    return result

BACKDROPS = {'white': (255, 255, 255), 'black': (0, 0, 0), 'orange': (255, 138, 30), 'mid grey': (128, 128, 128)}
LOOKS = {**PRESETS, 'all up': dict.fromkeys(KEYS, 1.0), 'no tint': DEFAULT | dict(tint=0),
         'milky': DEFAULT | dict(tint=1, clarity=0)}
MODES = {'dark': (1.0, (1.0, 1.0, 1.0)), 'light': (-1.0, (29 / 255, 29 / 255, 31 / 255))}
for mode, (legible, text) in MODES.items():
    for look_name, look in LOOKS.items():
        primary, secondary, where = 21.0, 21.0, ''
        for name, colour in BACKDROPS.items():
            solid = gl.texture(W, H, bytes((*colour, 255)) * (W * H))
            for shape_name, room in TEXT.items():
                image = draw(solid, SHAPES[shape_name], look, legible)
                a = worst(image, SHAPES[shape_name], room, text, 1.0)
                if a < primary:
                    primary, where = a, f'{shape_name} over {name}'
                secondary = min(secondary, worst(image, SHAPES[shape_name], room, text, 0.86))
        report(primary >= 4.5 and secondary >= 4.5, f'{mode} text, {look_name}: primary {primary:.2f}:1 '
               f'({where}), secondary {secondary:.2f}:1')
sys.exit(1 if failed else 0)
