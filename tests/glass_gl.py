# A small OpenGL without a screen: Mesa surfaceless EGL through ctypes, enough to run one fragment shader
# of the glass the way Cogl runs it. Never touches the X session. Used by glass-shader-check.py and
# glass-look.py, which load it by path (they run with python3 -I).
import ctypes as C, os, re
from ctypes import c_int, c_uint, c_void_p, c_char_p, c_float

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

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


class Target:
    """An RGBA picture to draw into, with the backdrop texture bound."""

    def __init__(self, width, height):
        self.width, self.height = width, height
        self.texture = texture(width, height, None)
        self.framebuffer = c_uint()
        glGenFramebuffers(1, C.byref(self.framebuffer))
        glBindFramebuffer(0x8D40, self.framebuffer.value)
        glFramebufferTexture2D(0x8D40, 0x8CE0, 0x0DE1, self.texture, 0)
        self.quad = (c_float * 8)(-1, -1, 1, -1, -1, 1, 1, 1)

    def render(self, prog, backdrop, uniforms):
        glBindFramebuffer(0x8D40, self.framebuffer.value)
        glViewport(0, 0, self.width, self.height)
        glBindTexture(0x0DE1, backdrop)
        glUseProgram(prog)
        for name, value in uniforms.items():
            location = glGetUniformLocation(prog, name.encode())
            if name in INTEGERS:
                glUniform1i(location, int(value))
            else:
                glUniform1f(location, value)
        attribute = glGetAttribLocation(prog, b'a')
        glVertexAttribPointer(attribute, 2, 0x1406, 0, 0, self.quad)
        glEnableVertexAttribArray(attribute)
        glDrawArrays(0x0005, 0, 4)
        glFinish()
        buffer = C.create_string_buffer(self.width * self.height * 4)
        glReadPixels(0, 0, self.width, self.height, 0x1908, 0x1401, buffer)
        return buffer.raw[:-1] if len(buffer.raw) % 4 else buffer.raw


INTEGERS = ('texture_repeat', 'blur_direction', 'private_pass')

def presets():
    """The looks in live.js, by name."""
    with open(os.path.join(ROOT, 'extensions/blur-cinnamon-patched/6.0/live.js')) as f:
        block = re.search(r'var PRESETS = \{(.*?)\n\};', f.read(), re.S).group(1)
    return {name: {k: float(v) for k, v in re.findall(r'(\w+): ([\d.]+)', row)}
            for name, row in re.findall(r"^\s*'?(\w+)'?:\s*\{(.*)\}", block, re.M)}
