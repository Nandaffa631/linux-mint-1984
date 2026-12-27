#!/usr/bin/env python3
# Renders the upstream and the patched refraction.glsl through Mesa surfaceless EGL (never touches
# the X session) and checks that with sway and "legible" at zero the two are identical, pixel for pixel,
# and that with "legible" on, text reaches 4.5:1 whatever is behind the glass.
# Run: python3 -I tests/glass-shader-check.py
import ctypes as C, os, random, sys, zipfile
from ctypes import c_int, c_uint, c_void_p, c_char_p, c_float

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
with zipfile.ZipFile(os.path.join(ROOT, 'third-party', 'BlurCinnamon@klangman-2.7.1.zip')) as z:
    original = z.read('BlurCinnamon@klangman/6.0/refraction.glsl').decode()
with open(os.path.join(ROOT, 'extensions/blur-cinnamon-patched/6.0/refraction.glsl')) as f:
    patched = f.read()

egl = C.CDLL('libEGL.so.1')
egl.eglGetProcAddress.restype = c_void_p
egl.eglGetProcAddress.argtypes = [c_char_p]

def proc(name, res, *args):
    address = egl.eglGetProcAddress(name.encode())
    if not address:
        raise RuntimeError('missing ' + name)
    return C.CFUNCTYPE(res, *args)(address)

display = proc('eglGetPlatformDisplayEXT', c_void_p, c_uint, c_void_p, c_void_p)(0x31DD, None, None)
egl.eglInitialize.argtypes = [c_void_p] * 3
assert egl.eglInitialize(display, None, None), 'eglInitialize failed'
egl.eglBindAPI(0x30A2)
egl.eglChooseConfig.argtypes = [c_void_p, c_void_p, c_void_p, c_int, c_void_p]
config, count = c_void_p(), c_int()
egl.eglChooseConfig(display, (c_int * 5)(0x3040, 0x0008, 0x3033, 0, 0x3038), C.byref(config), 1, C.byref(count))
egl.eglCreateContext.restype = c_void_p
egl.eglCreateContext.argtypes = [c_void_p] * 4
context = egl.eglCreateContext(display, config, None, (c_int * 1)(0x3038))
egl.eglMakeCurrent.argtypes = [c_void_p] * 4
assert egl.eglMakeCurrent(display, None, None, context), 'no GL context'

glCreateShader = proc('glCreateShader', c_uint, c_uint)
glShaderSource = proc('glShaderSource', None, c_uint, c_int, c_void_p, c_void_p)
glCompileShader = proc('glCompileShader', None, c_uint)
glGetShaderiv = proc('glGetShaderiv', None, c_uint, c_uint, c_void_p)
glGetShaderInfoLog = proc('glGetShaderInfoLog', None, c_uint, c_int, c_void_p, c_void_p)
glCreateProgram = proc('glCreateProgram', c_uint)
glAttachShader = proc('glAttachShader', None, c_uint, c_uint)
glLinkProgram = proc('glLinkProgram', None, c_uint)
glGetProgramiv = proc('glGetProgramiv', None, c_uint, c_uint, c_void_p)
glUseProgram = proc('glUseProgram', None, c_uint)
glGetUniformLocation = proc('glGetUniformLocation', c_int, c_uint, c_char_p)
glUniform1f = proc('glUniform1f', None, c_int, c_float)
glUniform1i = proc('glUniform1i', None, c_int, c_int)
glGetAttribLocation = proc('glGetAttribLocation', c_int, c_uint, c_char_p)
glVertexAttribPointer = proc('glVertexAttribPointer', None, c_uint, c_int, c_uint, C.c_ubyte, c_int, c_void_p)
glEnableVertexAttribArray = proc('glEnableVertexAttribArray', None, c_uint)
glDrawArrays = proc('glDrawArrays', None, c_uint, c_int, c_int)
glViewport = proc('glViewport', None, c_int, c_int, c_int, c_int)
glFinish = proc('glFinish', None)
glGenTextures = proc('glGenTextures', None, c_int, c_void_p)
glBindTexture = proc('glBindTexture', None, c_uint, c_uint)
glTexImage2D = proc('glTexImage2D', None, c_uint, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p)
glTexParameteri = proc('glTexParameteri', None, c_uint, c_uint, c_int)
glGenFramebuffers = proc('glGenFramebuffers', None, c_int, c_void_p)
glBindFramebuffer = proc('glBindFramebuffer', None, c_uint, c_uint)
glFramebufferTexture2D = proc('glFramebufferTexture2D', None, c_uint, c_uint, c_uint, c_uint, c_int)
glReadPixels = proc('glReadPixels', None, c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p)

def compile_shader(kind, source):
    shader = glCreateShader(kind)
    pointer = c_char_p(source.encode())
    glShaderSource(shader, 1, C.byref(pointer), None)
    glCompileShader(shader)
    ok = c_int()
    glGetShaderiv(shader, 0x8B81, C.byref(ok))
    if not ok.value:
        log = C.create_string_buffer(4000)
        glGetShaderInfoLog(shader, 4000, None, log)
        raise RuntimeError(log.value.decode())
    return shader

VERTEX = '''#version 120
attribute vec2 a; varying vec2 v_uv;
void main() { v_uv = a * 0.5 + 0.5; gl_Position = vec4(a, 0.0, 1.0); }
'''

# The names Cogl gives a snippet, provided by hand
def program(source):
    body = source.replace('void main() {\n    blurcinnamon_main();', 'void effect_main() {\n    blurcinnamon_main();')
    assert body != source, 'main() of the shader not found'
    fragment = ('#version 120\nvarying vec2 v_uv;\nvec4 cogl_tex_coord_in[1];\n'
                '#define cogl_color_out gl_FragColor\nconst vec4 cogl_color_in = vec4(1.0);\n'
                + body + '\nvoid main() { cogl_tex_coord_in[0] = vec4(v_uv, 0.0, 1.0); effect_main(); }\n')
    linked = glCreateProgram()
    glAttachShader(linked, compile_shader(0x8B31, VERTEX))
    glAttachShader(linked, compile_shader(0x8B30, fragment))
    glLinkProgram(linked)
    ok = c_int()
    glGetProgramiv(linked, 0x8B82, C.byref(ok))
    assert ok.value, 'link failed'
    return linked

def texture(width, height, pixels):
    name = c_uint()
    glGenTextures(1, C.byref(name))
    glBindTexture(0x0DE1, name.value)
    glTexImage2D(0x0DE1, 0, 0x1908, width, height, 0, 0x1908, 0x1401, pixels)
    glTexParameteri(0x0DE1, 0x2801, 0x2601)
    glTexParameteri(0x0DE1, 0x2800, 0x2601)
    return name.value

W, H = 320, 200
random.seed(1984)
# A busy backdrop: coloured 8 px blocks, fully opaque
blocks = [[(random.randrange(256), random.randrange(256), random.randrange(256)) for _ in range(W // 8 + 1)]
          for _ in range(H // 8 + 1)]
pixels = bytes(b for y in range(H) for x in range(W) for b in (*blocks[y // 8][x // 8], 255))
backdrop = texture(W, H, pixels)
target = texture(W, H, None)
framebuffer = c_uint()
glGenFramebuffers(1, C.byref(framebuffer))
glBindFramebuffer(0x8D40, framebuffer.value)
glFramebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, target, 0)
glViewport(0, 0, W, H)
glBindTexture(0x0DE1, backdrop)

quad = (c_float * 8)(-1, -1, 1, -1, -1, 1, 1, 1)

def render(prog, uniforms):
    glUseProgram(prog)
    for name, value in uniforms.items():
        location = glGetUniformLocation(prog, name.encode())
        if name in ('texture_repeat', 'blur_direction', 'private_pass'):
            glUniform1i(location, int(value))
        else:
            glUniform1f(location, value)
    attribute = glGetAttribLocation(prog, b'a')
    glVertexAttribPointer(attribute, 2, 0x1406, 0, 0, quad)
    glEnableVertexAttribArray(attribute)
    glDrawArrays(0x0005, 0, 4)
    glFinish()
    buffer = C.create_string_buffer(W * H * 4)
    glReadPixels(0, 0, W, H, 0x1908, 0x1401, buffer)
    return buffer.raw

# The values the shell uploads (glass-preset "1984"), for three shapes
BASE = dict(width=W + 3, height=H + 3, strength=.92, blur_radius=0, edge_size=26, falloff=2.2, rim_width=4.2,
            rgb_fringing=.18, gloss=.5, tint=0, tint_r=1, tint_g=1, tint_b=1, tint_a=1, backdrop_zoom=1,
            shadow=.3, texture_repeat=1, blur_direction=0, private_pass=0, opacity_factor=1)
SHAPES = {
    'menu': dict(clip_x0=30, clip_y0=20, clip_width=263, clip_height=163, corner_radius=18),
    'bar pill': dict(clip_x0=20, clip_y0=80, clip_width=283, clip_height=37, corner_radius=17),
    'dock': dict(clip_x0=40, clip_y0=120, clip_width=243, clip_height=53, corner_radius=18),
}
AT_REST = {n: 0.0 for n in ('sway_bx', 'sway_by', 'sway_lx', 'sway_ly', 'sway_hx', 'sway_hy', 'sway_w0x',
                            'sway_w0y', 'sway_w0t', 'sway_w0a', 'sway_w1x', 'sway_w1y', 'sway_w1t', 'sway_w1a',
                            'legible')}

def differing(a, b):
    return sum(1 for i in range(0, len(a), 4) if a[i:i + 4] != b[i:i + 4])

before, after = program(original), program(patched)
failed = 0
for label, shape in SHAPES.items():
    uniforms = {**BASE, **shape}
    reference = render(before, uniforms)
    rest = render(after, {**uniforms, **AT_REST})
    moving = render(after, {**uniforms, **AT_REST, 'sway_hy': 1, 'sway_bx': 6, 'sway_w0x': 60,
                            'sway_w0y': 30, 'sway_w0t': .12, 'sway_w0a': 9})
    spent = render(after, {**uniforms, **AT_REST, 'sway_hy': 1, 'sway_w0x': 60, 'sway_w0y': 30,
                           'sway_w0t': .95, 'sway_w0a': 9})
    visible = sum(1 for i in range(3, len(reference), 4) if reference[i])
    at_rest, in_motion, afterwards = differing(reference, rest), differing(reference, moving), differing(reference, spent)
    ok = visible > 1000 and at_rest == 0 and afterwards == 0 and in_motion > visible * .2
    failed += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {label}: {visible} glass px; differing from upstream: "
          f"at rest {at_rest}, swaying {in_motion}, ripple spent {afterwards}")
# ---- legibility -------------------------------------------------------------------------------
def linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4

def relative(rgb):
    return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])

def contrast(a, b):
    low, high = sorted((relative(a), relative(b)))
    return (high + 0.05) / (low + 0.05)

def worst(image, shape, text, alpha):
    """Lowest contrast of the text where text can be: 6 px inside the glass, past the rim light."""
    x0, y0 = shape['clip_x0'] + 6, shape['clip_y0'] + 6
    x1, y1 = shape['clip_x0'] + shape['clip_width'] - 9, shape['clip_y0'] + shape['clip_height'] - 9
    pixels = ((y * W + x) * 4 for y in range(y0, y1) for x in range(x0, x1))
    colours = {tuple(image[i:i + 3]) for i in pixels if image[i + 3] == 255}
    assert colours, 'no opaque glass measured'
    result = 21.0
    for colour in colours:
        behind = [v / 255 for v in colour]
        over = [alpha * t + (1 - alpha) * v for t, v in zip(text, behind)]
        result = min(result, contrast(over, behind))
    return result

BACKDROPS = {'white': (255, 255, 255), 'black': (0, 0, 0), 'orange': (255, 138, 30), 'mid grey': (128, 128, 128)}
# mode: legible, the white tint Blur Cinnamon lays under the glass, text colour
MODES = {'dark': (1.0, 0.14, (1.0, 1.0, 1.0)), 'light': (-1.0, 0.58, (29 / 255, 29 / 255, 31 / 255))}
SECONDARY = 0.86      # alpha of secondary text in the theme

def solid(colour):
    return texture(W, H, bytes((*colour, 255)) * (W * H))

for mode, (legible, tint, text) in MODES.items():
    for name, colour in BACKDROPS.items():
        tinted = tuple(round(v * (1 - tint) + 255 * tint) for v in colour)
        glBindTexture(0x0DE1, solid(tinted))
        primary = secondary = 21.0
        for shape in SHAPES.values():
            image = render(after, {**BASE, **shape, **AT_REST, 'legible': legible})
            primary = min(primary, worst(image, shape, text, 1.0))
            secondary = min(secondary, worst(image, shape, text, SECONDARY))
        ok = primary >= 4.5 and secondary >= 4.5
        failed += not ok
        print(f"{'ok  ' if ok else 'FAIL'} {mode} text over {name}: primary {primary:.2f}:1, "
              f"secondary {secondary:.2f}:1")

# below the knee nothing changes: a dark wallpaper looks as it did
glBindTexture(0x0DE1, solid((48, 48, 48)))
for label, shape in SHAPES.items():
    off = render(after, {**BASE, **shape, **AT_REST})
    on = render(after, {**BASE, **shape, **AT_REST, 'legible': 1.0})
    changed = differing(off, on)
    visible = sum(1 for i in range(3, len(off), 4) if off[i])
    ok = changed == 0
    failed += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {label} over dark grey: legible changes {changed} of {visible} px")
sys.exit(1 if failed else 0)
