#!/usr/bin/env python3
# A picture of the glass without the desktop: the real shader over a wallpaper, with stand-in widgets, bar
# and dock where the reference machine has them.
#   python3 -I tests/glass-look.py OUT.png [--preset marble] [--backdrop FILE] [--light] [--zoom] [--set depth=1 ...]
import argparse, importlib.util, os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location('glass_gl', os.path.join(ROOT, 'tests', 'glass_gl.py'))
gl = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gl)

LOOKS = gl.presets()
W, H = 1366, 768
SURFACES = {                       # x, y, width, height, radius
    'clock': (25, 68, 302, 107, 18), 'music': (25, 193, 302, 137, 18), 'minitrue': (536, 58, 302, 80, 18),
    'calendar': (1048, 58, 302, 196, 18), 'system': (1050, 293, 302, 200, 18),
    'bar': (557, 6, 252, 34, 17), 'dock': (353, 708, 660, 50, 18), 'menu': (430, 230, 380, 330, 18),
}

ap = argparse.ArgumentParser()
ap.add_argument('out')
ap.add_argument('--backdrop', default=os.path.join(ROOT, 'extensions/glass-wallpaper@liquid-glass/posters/searchlights-night.jpg'))
ap.add_argument('--preset', default='1984', choices=LOOKS)
ap.add_argument('--light', action='store_true')
ap.add_argument('--zoom', action='store_true', help='the widgets twice as large')
ap.add_argument('--corners', action='store_true', help='two corners, six times as large')
ap.add_argument('--bare', action='store_true', help='no text')
ap.add_argument('--no-menu', action='store_true')
ap.add_argument('--touch', nargs=2, type=float, metavar=('X', 'Y'), help='the pointer, on the screen')
ap.add_argument('--press', type=float, default=0)
ap.add_argument('--sway', nargs=2, type=float, default=(0, 0), metavar=('X', 'Y'), help='the bend, in px')
ap.add_argument('--set', nargs='*', default=[])
args = ap.parse_args()
look = dict(LOOKS[args.preset], **{k: float(v) for k, v in (s.split('=') for s in args.set)})

wall = Image.open(args.backdrop).convert('RGB')
scale = max(W / wall.width, H / wall.height)
wall = wall.resize((round(wall.width * scale), round(wall.height * scale)), Image.LANCZOS)
wall = wall.crop(((wall.width - W) // 2, (wall.height - H) // 2, (wall.width - W) // 2 + W, (wall.height - H) // 2 + H))

with open(os.path.join(ROOT, 'extensions/blur-cinnamon-patched/6.0/refraction.glsl')) as f:
    prog = gl.program(f.read())
picture = wall.copy()
for name, (x, y, w, h, r) in SURFACES.items():
    if name == 'menu' and args.no_menu:
        continue
    # the surface's own texture: the actor grown by a margin, one pixel more on the right, two on the left
    m = 40
    tw, th = w + 2 * m + 3, h + 2 * m + 3
    crop = Image.new('RGBA', (tw, th), (0, 0, 0, 255))
    px, py = x - m - 2, y - m - 2
    crop.paste(wall.crop((max(px, 0), max(py, 0), min(px + tw, W), min(py + th, H))), (max(-px, 0), max(-py, 0)))
    target = gl.Target(tw, th)
    raw = target.render(prog, gl.texture(tw, th, crop.tobytes()), dict(
        width=tw, height=th, corner_radius=r, clip_x0=m + 2, clip_y0=m + 2, clip_width=w, clip_height=h,
        touch_x=(args.touch or [0, 0])[0] - x, touch_y=(args.touch or [0, 0])[1] - y,
        touch_on=bool(args.touch) and x <= args.touch[0] < x + w and y <= args.touch[1] < y + h, touch_press=args.press,
        sway_bx=args.sway[0], sway_by=args.sway[1], sway_hx=0, sway_hy=1,
        opacity_factor=1, legible=-1 if args.light else 1, lg_scale=1, **{'lg_' + k: v for k, v in look.items()}))
    glass = Image.frombytes('RGBA', (tw, th), raw)
    # premultiplied, then the corner effect's cut
    mask = Image.new('L', (tw * 4, th * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle(((m + 2) * 4, (m + 2) * 4, (m + 2 + w) * 4 - 1, (m + 2 + h) * 4 - 1), r * 4, 255)
    picture.paste(glass.convert('RGB'), (px, py), mask.resize((tw, th), Image.BOX))

if not args.bare:
    draw = ImageDraw.Draw(picture)
    ink = (29, 29, 31) if args.light else (255, 255, 255)
    face = lambda size, weight='SemiBold': ImageFont.truetype(f'/usr/share/fonts/opentype/inter/Inter-{weight}.otf', size)
    put = lambda x, y, text, size, weight='SemiBold', fill=None, anchor='ls': draw.text((x, y), text, fill or ink, face(size, weight), anchor=anchor)
    put(46, 96, 'Saturday, 26 December', 13, fill=(10, 132, 255))
    put(44, 150, '11:29 PM', 47, 'Bold')
    put(124, 227, 'Now playing', 11)
    put(124, 244, 'Weightless', 14)
    put(615, 84, 'Ministry of Truth', 11)
    put(615, 103, 'minitrue', 14)
    put(615, 119, 'Ask something', 12, 'Regular')
    put(1069, 86, 'December', 13, fill=(255, 69, 58))
    for i in range(35):
        put(1087 + (i % 7) * 37.3, 138 + i // 7 * 23, str(i % 31 + 1), 12, 'SemiBold', anchor='ms')
    for i, (name, colour, part) in enumerate((('CPU', (10, 132, 255), .07), ('RAM', (48, 209, 88), .32),
                                              ('GPU °C', (255, 159, 10), .59), ('CPU °C', (255, 55, 95), .42),
                                              ('Disk', (191, 90, 242), .53))):
        y = 341 + i * 31
        put(1071, y, name, 12, 'Regular')
        draw.rounded_rectangle((1071, y + 6, 1331, y + 11), 3, tuple(150 for _ in range(3)))
        draw.rounded_rectangle((1071, y + 6, 1071 + 260 * part, y + 11), 3, colour)
    put(683, 28, '11:29 PM', 13, anchor='ms')
    if not args.no_menu:
        for i, name in enumerate(('Files', 'Terminal', 'Firefox', 'System Settings', 'Glass Cam', 'Widgets')):
            put(470, 280 + i * 44, name, 14, 'Medium')
    for i in range(12):
        x = 362 + i * 54
        draw.rounded_rectangle((x + 4, 717, x + 36, 749), 8, [(245, 245, 247), (32, 32, 34), (88, 101, 242), (255, 69, 0)][i % 4])
if args.zoom:
    a = picture.crop((10, 50, 360, 345)).resize((1050, 885), Image.LANCZOS)
    b = picture.crop((1030, 45, 1366, 505)).resize((1008, 1380), Image.LANCZOS)
    c = picture.crop((640, 690, 1030, 768)).resize((1050, 210), Image.LANCZOS)
    d = picture.crop((530, 0, 850, 145)).resize((1050, 476), Image.LANCZOS)
    picture = Image.new('RGB', (2070, 1595), (20, 20, 20))
    picture.paste(a, (0, 0)); picture.paste(c, (0, 895)); picture.paste(d, (0, 1115)); picture.paste(b, (1060, 0))
if args.corners:
    parts = [(20, 63, 150, 143), (207, 100, 337, 180), (1040, 53, 1170, 133), (1226, 419, 1356, 499)]
    sheet = Image.new('RGB', (1570, 970))
    for i, part in enumerate(parts):
        sheet.paste(picture.crop(part).resize((780, 480), Image.BICUBIC), (i % 2 * 790, i // 2 * 490))
    picture = sheet
picture.save(args.out)
