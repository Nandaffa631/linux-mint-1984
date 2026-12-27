// Glass Wallpaper: what draws. One frame-clock ticker shared by everything that moves fast, a shader
// player (the live wallpapers) and a frame player (GIF and video).

const { Clutter, Cogl, Cinnamon, Gio, GLib, GObject, St } = imports.gi;
const ByteArray = imports.byteArray;
const Lib = require('./lib');

var dir = '';
function setDir(d) { dir = d; }

// ---- one ticker on the frame clock -------------------------------------------------------------------------------
// It runs only while something has asked for frames, so a still desktop costs nothing.
const ticks = new Set();
let timeline = null;

function addTick(fn) {
    ticks.add(fn);
    if (!timeline) {
        timeline = new Clutter.Timeline({ duration: 1000 });
        timeline.set_repeat_count(-1);
        timeline.connect('new-frame', () => {
            let now = GLib.get_monotonic_time();
            for (let f of [...ticks]) {
                try { f(now); } catch (e) { ticks.delete(f); global.logError('glass-wallpaper frame: ' + e + '\n' + e.stack); }
            }
            if (!ticks.size) timeline.stop();
        });
    }
    if (!timeline.is_playing()) timeline.start();
}
function removeTick(fn) {
    ticks.delete(fn);
    if (!ticks.size && timeline) timeline.stop();
}
function ticking() { return ticks.size; }
function stopTicker() {
    ticks.clear();
    if (timeline) { timeline.stop(); timeline = null; }
}

// ---- shaders -----------------------------------------------------------------------------------------------------
function readText(path) {
    let [ok, bytes] = GLib.file_get_contents(path);
    return ByteArray.toString(bytes);
}

// The outer of the two effects. A GLSLEffect runs its shader every time the actor is painted, so the
// desktop and each glass surface would run it again. This empty effect keeps the shaded picture: the
// shader runs once per frame, and everyone else (and the half-size upscale) only copies it.
let CopyEffect = null;
function copyEffect() {
    if (!CopyEffect) {
        CopyEffect = GObject.registerClass({ GTypeName: 'GlassWallCopy' + GLib.random_int() },
            class extends Cinnamon.GLSLEffect { vfunc_build_pipeline() {} });
    }
    return new CopyEffect();
}

// One GType per scene: GLSLEffect keeps one base pipeline per class.
const classes = {};
function shaderEffect(name) {
    if (!classes[name]) {
        let decl = readText(`${dir}/shaders/common.glsl`) + readText(`${dir}/shaders/${name}.glsl`);
        classes[name] = GObject.registerClass({ GTypeName: `GlassWall_${name}_${GLib.random_int()}` },
            class extends Cinnamon.GLSLEffect {
                vfunc_build_pipeline() {
                    this.add_glsl_snippet(Cinnamon.SnippetHook.FRAGMENT, decl,
                        'cogl_color_out = gw_main(cogl_tex_coord_in[0].st, gl_FragCoord.xy) * cogl_color_in.a;', true);
                }
                put(uniform, values) {
                    if (!this._where) this._where = {};
                    let at = this._where[uniform];
                    if (at === undefined) at = this._where[uniform] = this.get_uniform_location(uniform);
                    this.set_uniform_float(at, values.length, values);
                }
            });
    }
    return new classes[name]();
}

// Rounds the corners of a small video preview (St cannot clip a picture to a radius).
let RoundEffect = null;
function roundEffect(width, height, radius) {
    if (!RoundEffect) {
        RoundEffect = GObject.registerClass({ GTypeName: 'GlassWallRound' + GLib.random_int() },
            class extends Cinnamon.GLSLEffect {
                vfunc_build_pipeline() {
                    this.add_glsl_snippet(Cinnamon.SnippetHook.FRAGMENT, 'uniform vec2 gw_size; uniform float gw_r;',
                        'vec2 gw_q = abs((cogl_tex_coord_in[0].st - 0.5) * gw_size) - (0.5 * gw_size - gw_r);'
                        + 'cogl_color_out *= clamp(0.5 - (length(max(gw_q, 0.0)) - gw_r), 0.0, 1.0);', false);
                }
            });
    }
    let fx = new RoundEffect();
    fx.set_uniform_float(fx.get_uniform_location('gw_size'), 2, [width, height]);
    fx.set_uniform_float(fx.get_uniform_location('gw_r'), 1, [radius]);
    return fx;
}

// One actor that a scene draws itself into, at 1/scale of the size it covers. `zoom` is how much of that
// the actor makes up for by itself.
class Canvas {
    constructor(parent, id, { width, height, screenW, screenH, radius, scale, zoom }) {
        let w = Math.ceil(width / scale), h = Math.ceil(height / scale);
        // stretching blends the outermost pixels with nothing: keep those just off the screen
        let bleed = zoom > 1 ? 1 : 0;
        this.actor = new Clutter.Actor({
            x: -bleed * zoom, y: -bleed * zoom, width: w + 2 * bleed, height: h + 2 * bleed, scale_x: zoom, scale_y: zoom,
            background_color: new Clutter.Color({ red: 0, green: 0, blue: 0, alpha: 255 }),
        });
        parent.add_child(this.actor);
        this.fx = shaderEffect(id);
        this.actor.add_effect(copyEffect());                    // first added = outermost
        this.actor.add_effect(this.fx);
        this.fx.put('u_res', [screenW, screenH]);
        this.fx.put('u_px', [screenW / w]);
        this.fx.put('u_radius', [radius]);
        this.last = {};
    }
    // only what changed; the arrays are reused, so there is no garbage per frame
    set(uniform, values) {
        let old = this.last[uniform];
        if (!old) old = this.last[uniform] = [];
        else if (old[0] === values[0] && old[1] === values[1]) return;
        old[0] = values[0];
        old[1] = values[1];
        this.fx.put(uniform, values);
    }
}

// A live wallpaper (or its small preview). `screenW/H` is the size the scene is composed for,
// `width/height` what it covers here. With `behind`, a second small canvas goes there for the glass to
// clone: whatever the glass shows is blurred again each time it changes, so that copy changes less often.
var ShaderPlayer = class {
    constructor(parent, id, { width, height, screenW, screenH, day, radius = 0, full = false, behind = null }) {
        this.scene = Lib.sceneById(id);
        this.screenW = screenW;
        this.screenH = screenH;
        let size = { width, height, screenW, screenH, radius };
        let scale = full ? 1 : this.scene.scale;
        this.front = new Canvas(parent, id, Object.assign({ scale, zoom: scale }, size));
        this.behind = behind ? new Canvas(behind, id, Object.assign({ scale: Lib.GLASS_SCALE, zoom: 1 }, size)) : null;
        this.actor = this.front.actor;
        this.t = 7;                                             // the same moment as the poster stills
        this.day = this.dayTarget = day;
        this.gaze = [new Lib.Spring('gaze', screenW / 2, 0.2), new Lib.Spring('gaze', screenH / 2, 0.2)];
        this.playing = false;
        this.frames = 0;                                        // drawn so far, for Status
        this._last = 0;
        this._beat = 0;
        this._busy = false;
        this._tick = now => { if (Lib.frameDue(this._last, now, Lib.BUSY_FPS)) this._frame(now); };
        this._one = [0];                                        // reused: no garbage per frame
        this._two = [0, 0];
        this._push(true);
    }

    _push(glass) {
        this._draw(this.front);
        if (glass && this.behind) this._draw(this.behind);
    }
    _draw(canvas) {
        this._one[0] = this.t;
        canvas.set('u_time', this._one);
        this._one[0] = this.day;
        canvas.set('u_day', this._one);
        if (this.scene.pointer) {
            this._two[0] = this.gaze[0].x;
            this._two[1] = this.gaze[1].x;
            canvas.set('u_pointer', this._two);
        }
        canvas.fx.queue_repaint();
    }

    // Slow motion runs on a timeout with a period of a few whole refreshes: the shell wakes up 15 or 20
    // times a second, where the frame clock would call 60 times. Quick motion (a turning or blinking
    // eye, dusk and dawn) does use the frame clock.
    _pace(busy) {
        if (!this.playing) return;
        if (busy ? this._busy : this._beat) return;
        this._stop();
        this._busy = busy;
        if (busy) {
            addTick(this._tick);
            return;
        }
        let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(1000 / this.scene.fps), () => {
            try { this._frame(GLib.get_monotonic_time()); } catch (e) {
                global.logError('glass-wallpaper frame: ' + e + '\n' + e.stack);
                this.playing = false;
                this._stop();
            }
            return this._beat === id ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
        this._beat = id;
    }
    _stop() {
        if (this._beat) GLib.source_remove(this._beat);
        this._beat = 0;
        if (this._busy) removeTick(this._tick);
        this._busy = false;
    }

    _frame(now) {
        let dt = this._last ? now - this._last : 0;
        this._last = now;
        this.t = Lib.advance(this.t, dt);
        let busy = this.day !== this.dayTarget;
        if (this.day !== this.dayTarget) {                      // appearance change: 600 ms dawn or dusk
            let step = Math.min(dt, 100000) / 6e5;
            this.day = this.day < this.dayTarget ? Math.min(this.dayTarget, this.day + step)
                : Math.max(this.dayTarget, this.day - step);
        }
        if (this.scene.pointer) {
            let [x, y] = global.get_pointer();
            let [px, py] = Lib.pointerToShader(x, y, this.screenH);
            this.gaze[0].to(px);
            this.gaze[1].to(py);
            // a small step is not worth a faster clock: 12 pixels of pointer are one of the iris
            let far = Math.abs(px - this.gaze[0].x) + Math.abs(py - this.gaze[1].x) > 12;
            this.gaze[0].step(dt / 1e6);
            this.gaze[1].step(dt / 1e6);
            busy = busy || far || Lib.blinking(this.t);
        }
        this.frames++;
        let every = this.day !== this.dayTarget ? 3 : busy ? this.scene.glass * 2 : this.scene.glass;
        this._push(this.frames % every === 0 || (this._busy && !busy));     // also once when it settles
        this._pace(busy);
    }

    setDay(day) {
        this.dayTarget = day;
        if (!this.playing) {                                    // standing still: change at once, one repaint
            this.day = day;
            this._push(true);
        }
    }

    play() {
        if (this.playing) return;
        this.playing = true;
        this._last = 0;                                         // the pause does not count as time
        this._pace(false);
    }
    pause() {
        if (this.playing) this._push(true);                     // the glass stops at the same moment as the scene
        this.playing = false;
        this._stop();
    }
    free() {}                                                   // a few MB of video memory: keep it
    destroy() {
        this.playing = false;
        this._stop();
        if (this.behind) this.behind.actor.destroy();
        this.front.actor.destroy();
    }
};

// ---- GIF and video ----------------------------------------------------------------------------------------------
// A helper process decodes into two buffers in a memory file that we map once. Per frame only a
// texture upload happens here: no JavaScript object ever holds pixels.
var FramePlayer = class {
    constructor(parent, clip, { width, height, onError }) {
        this.clip = clip;                       // {frames, width, height, fps}
        this.parent = new Clutter.Actor({ width, height });
        parent.add_child(this.parent);
        this.actor = this.parent;
        this.width = width;
        this.height = height;
        // thumbnails are decoded small
        this.w = width < clip.width / 2 ? Math.ceil(width / 2) * 2 : clip.width;
        this.h = width < clip.width / 2 ? Math.ceil(height / 2) * 2 : clip.height;
        this.size = this.w * this.h * 4;
        this.onError = onError || (() => {});
        this.proc = null;
        this.playing = false;
        this.canvas = null;
        this.fresh = false;                     // the newest canvas has not shown a frame yet
        this.ready = -1;
        this.dead = false;                      // the decoder failed twice: wait for a pause and resume
        this._retried = false;
        this._retry = 0;
        this._gen = 0;
        this._last = 0;
        this._tick = now => this._frame(now);
    }

    _newCanvas() {
        this.image = new Clutter.Image();
        let c = new Clutter.Actor({
            width: this.width, height: this.height, content: this.image,
            content_gravity: Clutter.ContentGravity.RESIZE_FILL, opacity: 0,
        });
        c.set_content_scaling_filters(Clutter.ScalingFilter.LINEAR, Clutter.ScalingFilter.LINEAR);
        this.parent.add_child(c);               // on top of the frame that stayed while paused
        this.canvas = c;
        this.fresh = true;
    }

    _command(path) {
        let cmd = [GLib.get_home_dir() + '/.local/bin/glass-wallpaper-feed', `${this.w}`, `${this.h}`, path,
            'gst-launch-1.0', '-q', 'multifilesrc', `location=${this.clip.frames}/%05d.jpg`, 'loop=true',
            `caps=image/jpeg,framerate=${this.clip.fps}/1`, '!', 'jpegdec', '!', 'videoconvert', 'n-threads=1'];
        if (this.w !== this.clip.width)
            cmd.push('!', 'videoscale', '!', `video/x-raw,width=${this.w},height=${this.h}`, '!', 'videoconvert');
        return cmd.concat(['!', 'video/x-raw,format=BGRA', '!', 'fdsink', 'fd=1', 'sync=false']);
    }

    _start() {
        let gen = ++this._gen;
        let path = `${GLib.get_user_runtime_dir()}/glass-wallpaper-${GLib.uuid_string_random()}.raw`;
        this.onError(null);
        this._newCanvas();
        this.ready = -1;
        try {
            this.proc = Gio.Subprocess.new(this._command(path),
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            this.playing = false;
            this.dead = true;
            this.onError('the frame helper could not start: ' + e.message);
            return;
        }
        this.stdin = this.proc.get_stdin_pipe();
        let out = Gio.DataInputStream.new(this.proc.get_stdout_pipe());
        let read = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, r) => {
            let line = null;
            try { [line] = s.read_line_finish_utf8(r); } catch (e) {}
            if (gen !== this._gen) return;                  // an answer from a decoder we already dropped
            if (line === null) {
                this._died();
                return;
            }
            if (line === 'ready') {
                // two wrappers for the whole session: no garbage per frame
                let all = GLib.MappedFile.new(path, false).get_bytes();
                this.slices = [all.new_from_bytes(0, this.size), all.new_from_bytes(this.size, this.size)];
                GLib.unlink(path);                          // the memory goes when the last mapping goes
                this._ask();
            } else {
                this.ready = Number(line);
                if (this.fresh && !this.playing) addTick(this._tick);   // show one frame even when paused
            }
            read();
        });
        read();
    }

    _ask() {
        try {
            this.stdin.write_all('n', null);
        } catch (e) {
            this._died();
        }
    }

    // Keep the last frame, say that nothing moves, and try once more after a second.
    _died() {
        let was = this.playing;
        this.onError('the video decoder stopped');
        this.free();
        this.playing = false;
        removeTick(this._tick);
        if (this._retried) {
            this.dead = true;
        } else if (was) {
            this._retried = true;
            this._retry = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._retry = 0;
                this.play();
                return GLib.SOURCE_REMOVE;
            });
        }
    }
    _cancelRetry() {
        if (this._retry) GLib.source_remove(this._retry);
        this._retry = 0;
    }

    _frame(now) {
        if (this.ready < 0 || !Lib.frameDue(this._last, now, this.clip.fps)) return;
        this._last = now;
        this.image.set_bytes(this.slices[this.ready], Cogl.PixelFormat.BGRA_8888_PRE, this.w, this.h, this.w * 4);
        this.ready = -1;
        this._ask();
        if (this.fresh) {
            this.fresh = false;
            let c = this.canvas;
            c.ease({
                opacity: 255, duration: Lib.FADE_MS, mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => this.parent.get_children().filter(o => o !== c && o !== this.canvas)
                    .forEach(o => o.destroy()),
            });
            if (!this.playing) removeTick(this._tick);
        }
    }

    setDay() {}

    play() {
        if (this.playing || this.dead) return;
        this._cancelRetry();
        this.playing = true;
        if (!this.proc) this._start();
        if (this.proc) addTick(this._tick);
    }
    pause() {                                   // the decoder then blocks on its pipe: no CPU at all
        this._cancelRetry();
        this.dead = false;
        this.playing = false;
        removeTick(this._tick);
    }
    free() {                                    // ends both processes; the picture stays
        this._gen++;
        this.ready = -1;
        this.slices = null;
        if (this.proc) {
            try { this.stdin.close(null); } catch (e) {}
            this.proc.send_signal(15);
            this.proc.wait_async(null, null);
            this.proc = null;
        }
    }
    destroy() {
        this.pause();
        this.free();
        this.actor.destroy();
    }
};

// A picture file covering w x h, loaded off the main thread by St.
function stillActor(parent, path, width, height, done) {
    let holder = new Clutter.Actor({ width, height, clip_to_allocation: true });
    parent.add_child(holder);
    let alive = true;
    holder.connect('destroy', () => { alive = false; });
    let [, iw, ih] = imports.gi.GdkPixbuf.Pixbuf.get_file_info(path);
    if (!iw || !ih) return holder;
    let [x, y, w, h] = Lib.coverFit(iw, ih, width, height);
    St.TextureCache.get_default().load_image_from_file_async(path, w, h, (cache, handle, actor) => {
        if (!alive || !actor) return;
        actor.set_position(x, y);
        actor.set_size(w, h);
        holder.add_child(actor);
        if (done) done();
    });
    return holder;
}
