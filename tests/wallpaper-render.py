#!/usr/bin/python3
"""Headless render of the live wallpaper shaders through Mesa's surfaceless EGL (no X server).

  wallpaper-render.py --check                  compile every scene (GLSL ES 1.00 and 1.40)
  wallpaper-render.py --out DIR [--size WxH] [--time T] [--scene NAME] [--pointer X,Y]
  wallpaper-render.py --posters                rewrite the poster stills shipped with the extension

The same common.glsl + scene text is what the extension hands to Cogl.
"""
import argparse
import ctypes as C
import os
import sys
from ctypes import c_char_p, c_float, c_int, c_uint, c_void_p

EXT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'extensions', 'glass-wallpaper@liquid-glass')
SCENES = ('searchlights', 'iris', 'smoke')
SCALE = {'searchlights': 1, 'iris': 1, 'smoke': 2}      # must match lib.js SCENES


class GL:
    def __init__(self):
        egl = C.CDLL('libEGL.so.1')
        egl.eglGetProcAddress.restype = c_void_p
        egl.eglGetProcAddress.argtypes = [c_char_p]

        def proc(name, res, *args):
            addr = egl.eglGetProcAddress(name.encode())
            if not addr:
                raise RuntimeError('missing ' + name)
            return C.CFUNCTYPE(res, *args)(addr)
        self.proc = proc
        getpd = proc('eglGetPlatformDisplayEXT', c_void_p, c_uint, c_void_p, c_void_p)
        dpy = getpd(0x31DD, None, None)                 # surfaceless
        egl.eglInitialize.argtypes = [c_void_p] * 3
        if not egl.eglInitialize(dpy, None, None):
            raise RuntimeError('eglInitialize failed')
        egl.eglBindAPI(0x30A0)                          # OpenGL ES
        egl.eglChooseConfig.argtypes = [c_void_p, c_void_p, c_void_p, c_int, c_void_p]
        attr = (c_int * 5)(0x3040, 0x0004, 0x3033, 0, 0x3038)
        cfg, n = c_void_p(), c_int()
        egl.eglChooseConfig(dpy, attr, C.byref(cfg), 1, C.byref(n))
        egl.eglCreateContext.restype = c_void_p
        egl.eglCreateContext.argtypes = [c_void_p] * 4
        ctx = egl.eglCreateContext(dpy, cfg, None, (c_int * 3)(0x3098, 2, 0x3038))
        egl.eglMakeCurrent.argtypes = [c_void_p] * 4
        if not egl.eglMakeCurrent(dpy, None, None, ctx):
            raise RuntimeError('eglMakeCurrent failed')

    def program(self, frag):
        p = self.proc
        create = p('glCreateShader', c_uint, c_uint)
        source = p('glShaderSource', None, c_uint, c_int, c_void_p, c_void_p)
        compile_ = p('glCompileShader', None, c_uint)
        geti = p('glGetShaderiv', None, c_uint, c_uint, c_void_p)
        log = p('glGetShaderInfoLog', None, c_uint, c_int, c_void_p, c_void_p)
        vs = ('attribute vec2 a;\nvarying vec2 v_uv;\nvoid main(){ v_uv = vec2(a.x*0.5+0.5, 0.5-a.y*0.5);'
              ' gl_Position = vec4(a, 0.0, 1.0); }\n')
        prog = p('glCreateProgram', c_uint)()
        for kind, text in ((0x8B31, vs), (0x8B30, frag)):
            s = create(kind)
            src = c_char_p(text.encode())
            source(s, 1, C.byref(src), None)
            compile_(s)
            ok = c_int()
            geti(s, 0x8B81, C.byref(ok))
            if not ok.value:
                buf = C.create_string_buffer(8000)
                log(s, 8000, None, buf)
                raise RuntimeError(buf.value.decode())
            p('glAttachShader', None, c_uint, c_uint)(prog, s)
        p('glLinkProgram', None, c_uint)(prog)
        ok = c_int()
        p('glGetProgramiv', None, c_uint, c_uint, c_void_p)(prog, 0x8B82, C.byref(ok))
        if not ok.value:
            raise RuntimeError('link failed')
        return prog

    def render(self, prog, w, h, uniforms):
        """uniforms: name -> tuple of floats. Returns RGBA bytes, top row first."""
        p = self.proc
        tex, fbo = c_uint(), c_uint()
        p('glGenTextures', None, c_int, c_void_p)(1, C.byref(tex))
        p('glBindTexture', None, c_uint, c_uint)(0x0DE1, tex.value)
        p('glTexImage2D', None, c_uint, c_int, c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p)(
            0x0DE1, 0, 0x1908, w, h, 0, 0x1908, 0x1401, None)
        p('glGenFramebuffers', None, c_int, c_void_p)(1, C.byref(fbo))
        p('glBindFramebuffer', None, c_uint, c_uint)(0x8D40, fbo.value)
        p('glFramebufferTexture2D', None, c_uint, c_uint, c_uint, c_uint, c_int)(0x8D40, 0x8CE0, 0x0DE1, tex.value, 0)
        p('glViewport', None, c_int, c_int, c_int, c_int)(0, 0, w, h)
        p('glUseProgram', None, c_uint)(prog)
        loc = p('glGetUniformLocation', c_int, c_uint, c_char_p)
        u1 = p('glUniform1f', None, c_int, c_float)
        u2 = p('glUniform2f', None, c_int, c_float, c_float)
        for name, v in uniforms.items():
            (u1 if len(v) == 1 else u2)(loc(prog, name.encode()), *v)
        quad = (c_float * 8)(-1, -1, 1, -1, -1, 1, 1, 1)
        a = p('glGetAttribLocation', c_int, c_uint, c_char_p)(prog, b'a')
        p('glVertexAttribPointer', None, c_uint, c_int, c_uint, C.c_ubyte, c_int, c_void_p)(a, 2, 0x1406, 0, 0, quad)
        p('glEnableVertexAttribArray', None, c_uint)(a)
        p('glDrawArrays', None, c_uint, c_int, c_int)(5, 0, 4)
        p('glFinish', None)()
        buf = C.create_string_buffer(w * h * 4)
        p('glReadPixels', None, c_int, c_int, c_int, c_int, c_uint, c_uint, c_void_p)(0, 0, w, h, 0x1908, 0x1401, buf)
        p('glDeleteFramebuffers', None, c_int, c_void_p)(1, C.byref(fbo))
        p('glDeleteTextures', None, c_int, c_void_p)(1, C.byref(tex))
        row = w * 4
        raw = buf.raw
        return b''.join(raw[y * row:(y + 1) * row] for y in range(h - 1, -1, -1))   # GL rows are bottom-up


def source(name):
    with open(os.path.join(EXT, 'shaders', 'common.glsl')) as f:
        common = f.read()
    with open(os.path.join(EXT, 'shaders', name + '.glsl')) as f:
        return common + f.read()


def es_frag(name):
    return ('#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n'
            + source(name) + 'varying vec2 v_uv;\nvoid main(){ gl_FragColor = gw_main(v_uv, gl_FragCoord.xy); }\n')


def desktop_frag(name):
    return ('#version 140\n' + source(name)
            + 'in vec2 v_uv;\nout vec4 o;\nvoid main(){ o = gw_main(v_uv, gl_FragCoord.xy); }\n')


class Renderer:
    def __init__(self):
        self.gl = GL()
        self.progs = {}

    def image(self, name, w, h, t=7.0, day=0.0, pointer=None, screen=(1366, 768), radius=0.0):
        from PIL import Image
        if name not in self.progs:
            self.progs[name] = self.gl.program(es_frag(name))
        k = 1 if radius else SCALE[name]                     # thumbnails render at their own size
        rw, rh = max(1, round(w / k)), max(1, round(h / k))
        pointer = pointer or (screen[0] / 2, screen[1] / 2)
        raw = self.gl.render(self.progs[name], rw, rh, {
            'u_time': (t,), 'u_res': screen, 'u_px': (screen[0] / rw,), 'u_pointer': pointer,
            'u_day': (day,), 'u_radius': (radius,)})
        im = Image.frombuffer('RGBA', (rw, rh), raw, 'raw', 'RGBA', 0, 1)
        if (rw, rh) != (w, h):
            im = im.resize((w, h), Image.BILINEAR)          # what the linear upscale does on screen
        return im


def check_desktop():
    """Compile as desktop GLSL 1.40, the dialect Cogl uses on Mesa, in a second process (another API)."""
    import subprocess
    code = r'''
import ctypes as C, sys
from ctypes import c_void_p, c_uint, c_int, c_char_p
sys.path.insert(0, sys.argv[1])
import importlib.util
spec = importlib.util.spec_from_file_location('r', sys.argv[2]); r = importlib.util.module_from_spec(spec); spec.loader.exec_module(r)
egl = C.CDLL('libEGL.so.1'); egl.eglGetProcAddress.restype = c_void_p; egl.eglGetProcAddress.argtypes = [c_char_p]
def proc(name, res, *a): return C.CFUNCTYPE(res, *a)(egl.eglGetProcAddress(name.encode()))
dpy = proc('eglGetPlatformDisplayEXT', c_void_p, c_uint, c_void_p, c_void_p)(0x31DD, None, None)
egl.eglInitialize.argtypes = [c_void_p] * 3; assert egl.eglInitialize(dpy, None, None)
egl.eglBindAPI(0x30A2)
egl.eglChooseConfig.argtypes = [c_void_p, c_void_p, c_void_p, c_int, c_void_p]
cfg, n = c_void_p(), c_int()
egl.eglChooseConfig(dpy, (c_int * 5)(0x3040, 0x0008, 0x3033, 0, 0x3038), C.byref(cfg), 1, C.byref(n))
egl.eglCreateContext.restype = c_void_p; egl.eglCreateContext.argtypes = [c_void_p] * 4
ctx = egl.eglCreateContext(dpy, cfg, None, (c_int * 1)(0x3038))
egl.eglMakeCurrent.argtypes = [c_void_p] * 4; assert egl.eglMakeCurrent(dpy, None, None, ctx)
for name in r.SCENES:
    s = proc('glCreateShader', c_uint, c_uint)(0x8B30); src = c_char_p(r.desktop_frag(name).encode())
    proc('glShaderSource', None, c_uint, c_int, c_void_p, c_void_p)(s, 1, C.byref(src), None)
    proc('glCompileShader', None, c_uint)(s); ok = c_int()
    proc('glGetShaderiv', None, c_uint, c_uint, c_void_p)(s, 0x8B81, C.byref(ok))
    if not ok.value:
        b = C.create_string_buffer(8000); proc('glGetShaderInfoLog', None, c_uint, c_int, c_void_p, c_void_p)(s, 8000, None, b)
        sys.exit(name + ': ' + b.value.decode())
    print('compiled 1.40', name)
'''
    return subprocess.call([sys.executable, '-c', code, os.path.dirname(__file__), os.path.abspath(__file__)])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--check', action='store_true')
    ap.add_argument('--posters', action='store_true')
    ap.add_argument('--out')
    ap.add_argument('--size', default='1366x768')
    ap.add_argument('--time', type=float, default=7.0)
    ap.add_argument('--scene')
    ap.add_argument('--pointer')
    a = ap.parse_args()
    w, h = map(int, a.size.split('x'))
    scenes = [a.scene] if a.scene else SCENES
    pointer = tuple(map(float, a.pointer.split(','))) if a.pointer else None
    r = Renderer()
    if a.check:
        for n in scenes:
            r.gl.program(es_frag(n))
            print('compiled ES', n)
        return check_desktop()
    if a.posters:
        out = os.path.join(EXT, 'posters')
        os.makedirs(out, exist_ok=True)
        for n in scenes:
            for tone, day in (('night', 0.0), ('day', 1.0)):
                r.image(n, 1366, 768, a.time, day).convert('RGB').save(
                    os.path.join(out, f'{n}-{tone}.jpg'), quality=94, subsampling=0)
                print('poster', n, tone)
                small = r.image(n, 448, 252, a.time, day, radius=24 * 1366 / 448)
                small.save(os.path.join(out, f'thumb-{n}-{tone}.png'), optimize=True)
        return 0
    os.makedirs(a.out, exist_ok=True)
    for n in scenes:
        for tone, day in (('night', 0.0), ('day', 1.0)):
            path = os.path.join(a.out, f'{n}-{tone}.png')
            r.image(n, w, h, a.time, day, pointer).convert('RGB').save(path)
            print(path)
    return 0


if __name__ == '__main__':
    sys.exit(main())
