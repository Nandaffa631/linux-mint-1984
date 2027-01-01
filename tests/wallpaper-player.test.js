#!/usr/bin/cjs
// The live wallpaper players and the controller against a made-up shell with its own clock, so the
// frame rates, the picture behind the glass and the clean-up can be checked without a desktop:
//   cjs tests/wallpaper-player.test.js
const RealGLib = imports.gi.GLib;
const System = imports.system;
const ByteArray = imports.byteArray;

const here = RealGLib.canonicalize_filename(RealGLib.path_get_dirname(System.programInvocationName), null);
const ext = RealGLib.build_filenamev([here, '..', 'extensions', 'glass-wallpaper@liquid-glass']);
imports.searchPath.unshift(ext);
const Lib = imports.lib;
const read = path => ByteArray.toString(RealGLib.file_get_contents(path)[1]);

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}

// ---- a shell made of paper -----------------------------------------------------------------------------------------
let now = 1e6;                              // microseconds
let nextId = 1;
const sources = new Map();
const timelines = new Set();
const live = new Set();                     // actors that exist
let pointer = [683, 384];

const GLib = {
    PRIORITY_DEFAULT: 0, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
    get_monotonic_time: () => now,
    timeout_add(prio, ms, fn) { let id = nextId++; sources.set(id, { ms, fn, due: now + ms * 1000 }); return id; },
    source_remove(id) { ok(sources.delete(id), 'removes a source that exists'); },
    random_int: () => nextId++,
    file_get_contents: RealGLib.file_get_contents, file_test: () => false, FileTest: { EXISTS: 1 },
    get_home_dir: () => '/nowhere', get_user_data_dir: () => '/nowhere', get_user_config_dir: () => '/nowhere',
    get_user_state_dir: () => '/nowhere', get_user_runtime_dir: () => '/nowhere', uuid_string_random: () => 'x', unlink() {},
    MappedFile: { new: () => ({ get_bytes: () => ({ new_from_bytes: at => ({ at }) }) }) },
};
class Obj {
    constructor() { this._handlers = []; }
    connect(sig, fn) { this._handlers.push([sig, fn]); return this._handlers.length; }
    disconnect() {}
    emit(sig, ...a) { this._handlers.filter(h => h[0] === sig).forEach(h => h[1](this, ...a)); }
}
class Actor extends Obj {
    constructor(props = {}) {
        super();
        this.children = []; this.effects = []; this.parent = null; this._opacity = 255; this.redraws = 0; this.eases = [];
        Object.assign(this, props);
        live.add(this);
    }
    get opacity() { return this._opacity; }
    set opacity(v) {
        if (v === this._opacity) return;
        this._opacity = v;
        this.queue_redraw();
    }
    add_child(c) { ok(!c.parent, 'a child has one parent'); c.parent = this; this.children.push(c); }
    insert_child_below(c, other) { c.parent = this; this.children.splice(this.children.indexOf(other), 0, c); }
    get_children() { return [...this.children]; }
    add_effect(e) { e.actor = this; this.effects.push(e); }
    // like environment.js: a new one takes over from where it is, and nothing to do is done at once
    ease({ opacity, duration, onComplete }) {
        this.eases = [];
        if (opacity !== this.opacity) this.eases = [{ from: this.opacity, to: opacity, start: now, us: duration * 1000, onComplete }];
        else if (onComplete) onComplete();
    }
    set_content_scaling_filters() {}
    destroy() {
        ok(live.delete(this), 'destroyed once');
        this.emit('destroy');
        [...this.children].forEach(c => c.destroy());
        if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
        this.parent = null;
    }
    // a redraw reaches every parent, and the clones of each of them
    queue_redraw() {
        for (let a = this; a; a = a.parent) {
            a.redraws++;
            for (let c of live) if (c instanceof Clone && c.source === a) c.queue_redraw();
        }
    }
    // What this actor puts on the screen: every scene or video frame in it with its real opacity
    picture(opacity = this.opacity) {
        let own = this.effects.filter(e => e.uniforms.u_time).map(e => [e.uniforms, opacity]);
        if (this.content && this.content.shown) own.push([this.content.shown, opacity]);
        return own.concat(...this.children.map(c => c.picture(opacity * c.opacity / 255)));
    }
}
class Clone extends Actor {
    // Clutter paints the source with the opacity of the clone instead of its own
    picture(opacity = this.opacity) { return this.source.picture(opacity); }
}
class Image {
    set_bytes(bytes) {
        this.shown = bytes;
        for (let a of [...live]) if (a.content === this) a.queue_redraw();
    }
}
class Timeline extends Obj {
    set_repeat_count() {}
    start() { timelines.add(this); }
    stop() { timelines.delete(this); }
    is_playing() { return timelines.has(this); }
}
class GLSLEffect {
    constructor() { this.uniforms = {}; this.names = []; }
    get_uniform_location(n) { this.names.push(n); return this.names.length - 1; }
    set_uniform_float(at, n, values) { ok(values.length === n, 'uniform size'); this.uniforms[this.names[at]] = [...values]; }
    queue_repaint() { this.actor.queue_redraw(); }
}
class BackgroundActor extends Actor {}

// the video decoder: it answers every 'n' with the number of the buffer it filled, a little later
let decoders = [];
class Subprocess {
    constructor() { this.lines = ['ready']; this.next = 0; this.reader = null; decoders.push(this); }
    static new() { return new Subprocess(); }
    get_stdin_pipe() {
        return { close() {}, write_all: () => { GLib.timeout_add(0, 5, () => { this.say(`${this.next++ % 2}`); return false; }); } };
    }
    get_stdout_pipe() { return this; }
    say(line) { this.lines.push(line); this.pump(); }
    pump() {
        if (!this.reader || !this.lines.length) return;
        let done = this.reader, line = this.lines.shift();
        this.reader = null;
        done({ read_line_finish_utf8: () => [line] }, null);
    }
    get_identifier() { return '1'; }
    send_signal() {}
    wait_async() {}
}

const gi = {
    Clutter: {
        Actor, Clone, Timeline, Image, Color: class {}, AnimationMode: {}, ContentGravity: {}, ScalingFilter: {},
    },
    Cinnamon: { GLSLEffect, SnippetHook: {} },
    GObject: { registerClass: (meta, cls) => cls },
    Meta: {
        X11BackgroundActor: BackgroundActor, WindowType: { DESKTOP: 1, DOCK: 2, NORMAL: 0 }, MaximizeFlags: { BOTH: 3 },
    },
    Cogl: { PixelFormat: {} }, St: {}, GLib,
    Gio: {
        Settings: class extends Obj { get_string() { return 'LiquidGlass-Dark'; } get_boolean() { return true; } },
        Subprocess, SubprocessFlags: {},
        DataInputStream: { new: p => ({ read_line_async: (prio, cancel, done) => { p.reader = done; p.pump(); } }) },
    },
};
BackgroundActor.new_for_display = () => new BackgroundActor();
const global = {
    screen_width: 1366, screen_height: 768, stage: new Actor(), background_actor: new BackgroundActor(), display: {},
    get_pointer: () => pointer, get_window_actors: () => windows, logError: e => { ok(false, 'logged: ' + e); },
    workspace_manager: { get_active_workspace: () => ({ get_work_area_for_monitor: () => ({ x: 0, y: 40, width: 1366, height: 650 }) }) },
};
global.stage.add_child(global.background_actor);
let windows = [];
const aWindow = (props = {}) => ({
    get_meta_window: () => Object.assign({
        minimized: false, located_on_workspace: () => true, showing_on_its_workspace: () => true, get_window_type: () => 0,
        get_frame_rect: () => ({ x: 0, y: 0, width: 400, height: 300 }), get_monitor: () => 0, is_fullscreen: () => false,
        get_maximized: () => 0,
    }, props),
});

const fakeImports = { gi, byteArray: ByteArray, ui: { main: { layoutManager: { monitors: [{ index: 0 }] } } } };
function load(name, exportsList) {
    let fn = new Function('imports', 'require', 'global', `${read(`${ext}/${name}.js`)}\nreturn { ${exportsList} };`);
    return fn(fakeImports, what => ({ './lib': Lib, './players': Players, './picker': {} })[what], global);
}
let Players = null;
Players = load('players', 'setDir, ShaderPlayer, FramePlayer, ticking, stopTicker');
Players.setDir(ext);
const { Controller } = load('extension', 'Controller');

// 60 refreshes a second; timeouts run when they are due, like in the main loop
function run(seconds, each) {
    let end = now + seconds * 1e6;
    while (now < end) {
        now += 1e6 / 60;
        for (let [id, s] of [...sources]) {
            if (!sources.has(id) || s.due > now) continue;
            s.due = now + s.ms * 1000 - 400;
            if (!s.fn()) sources.delete(id);
        }
        [...timelines].forEach(t => t.emit('new-frame'));
        for (let a of [...live]) {
            for (let e of a.eases) {
                let p = Math.min(1, (now - e.start) / e.us);
                a.opacity = e.from + (e.to - e.from) * p;
                if (p < 1) continue;
                a.eases = [];
                if (e.onComplete) e.onComplete();
            }
        }
        if (each) each();
    }
}
const near = (a, b, by, what) => ok(Math.abs(a - b) <= by, `${what}: ${a}, expected about ${b}`);

// ---- the player ----------------------------------------------------------------------------------------------------
const size = { width: 1366, height: 768, screenW: 1366, screenH: 768, day: 0 };
for (let scene of Lib.SCENES) {
    let parent = new Actor();
    let p = new Players.ShaderPlayer(parent, scene.id, size);
    let f = p.actor, k = f.scale_x;
    ok(f.x <= 0 && f.y <= 0 && f.x + f.width * k >= 1366 && f.y + f.height * k >= 768, `${scene.id}: it covers the screen`);
    ok(k === 1 || (f.x < 0 && f.x + f.width * k > 1366), `${scene.id}: a stretched edge stays off the screen`);
    parent.redraws = 0;
    run(2);
    ok(parent.redraws === 0, `${scene.id}: nothing is drawn before play()`);
    p.play();
    p.play();
    let from = p.t;
    run(0.5);                                       // no blink falls between 7 and 7.8
    near(parent.redraws, scene.fps * 0.5, 2, `${scene.id}: frames in half a second`);
    ok(Players.ticking() === 0, `${scene.id}: slow motion does not use the frame clock`);
    near(p.t - from, 0.5, 0.11, `${scene.id}: its time is real time`);
    run(9.5);
    let blinks = scene.pointer ? 2 * 0.44 * (Lib.BUSY_FPS - scene.fps) : 0;
    near(parent.redraws, scene.fps * 10 + blinks, scene.fps * 0.8, `${scene.id}: frames in ten seconds`);

    // dusk: quick, on the frame clock
    p.setDay(1);
    run(0.3);
    ok(Players.ticking() === 1, `${scene.id}: dusk uses the frame clock`);
    run(0.7);
    ok(p.canvas.fx.uniforms.u_day[0] === 1, `${scene.id}: it ends on the full day`);
    parent.redraws = 0;
    p.pause();
    ok(sources.size === 0 && timelines.size === 0, `${scene.id}: a pause leaves no clock running`);
    let stopped = p.t;
    run(5);
    ok(parent.redraws === 0, `${scene.id}: nothing is drawn while paused`);
    p.setDay(0);
    ok(p.canvas.fx.uniforms.u_day[0] === 0 && parent.redraws === 1, `${scene.id}: a paused scene changes at once`);
    p.play();
    run(0.2);
    ok(p.t - stopped < 0.3, `${scene.id}: the pause does not count as time`);
    p.destroy();
    ok(sources.size === 0 && timelines.size === 0 && parent.children.length === 0, `${scene.id}: destroy leaves nothing`);
}

{   // the gaze: smooth while the pointer moves, calm again afterwards
    let parent = new Actor();
    let p = new Players.ShaderPlayer(parent, 'iris', size);
    p.t = 21;                                       // far from any blink
    p.play();
    run(0.3);
    pointer = [1200, 100];
    parent.redraws = 0;
    run(0.5);
    near(parent.redraws, 15, 3, 'a turning eye gets 30 frames a second');
    run(1);
    ok(Players.ticking() === 0, 'and then the slow clock again');
    near(p.gaze[0].x, 1200, 0.5, 'the eye looks at the pointer');
    p.destroy();
}
{   // a preview in the picker has no glass
    let parent = new Actor();
    let p = new Players.ShaderPlayer(parent, 'smoke', { width: 212, height: 120, screenW: 1366, screenH: 768, day: 0, radius: 12, full: true });
    ok(p.actor.width === 212 && p.actor.scale_x === 1, 'a preview is drawn at its own size');
    p.play();
    run(0.5);
    p.destroy();
    ok(sources.size === 0, 'and cleans up');
}

// ---- the controller: what is cloned where ------------------------------------------------------------------------------
{
    let glassBefore = new BackgroundActor();
    glassBefore._blurCinnamonGroup = new Actor();
    glassBefore.add_child(glassBefore._blurCinnamonGroup);
    global.stage.add_child(glassBefore);
    let before = live.size;
    let c = new Controller();
    c._hook();
    c.show({ kind: 'shader', id: 'searchlights' });
    let player = c.layer.player;
    ok(player.playing, 'a visible scene plays');
    ok(glassBefore.children.length === 2 && glassBefore.children[0].source === c.wall, 'glass that was there shows the wall');
    ok(c.wall.width === 1366 && c.wall.height === 768, 'at the size of the screen');

    let overview = gi.Meta.X11BackgroundActor.new_for_display({});
    let glass = gi.Meta.X11BackgroundActor.new_for_display({});
    glass._blurCinnamonGroup = new Actor();
    glass.add_child(glass._blurCinnamonGroup);
    ok(overview.children[0].source === c.wall && glass.children[0].source === c.wall, 'so do the overview and new glass');
    ok(glass.children[1] === glass._blurCinnamonGroup, 'below what Blur Cinnamon puts there');

    // Refresh by refresh: the glass is drawn again when the desktop is, and only then, and shows the same
    // moment at the same strength.
    let look = a => JSON.stringify(a.picture().filter(([, opacity]) => opacity > 0));
    let drawn, late, apart;
    let inStep = (seconds, what) => {
        [glass, glassBefore, global.background_actor].forEach(a => { a.redraws = 0; });
        drawn = late = apart = 0;
        run(seconds, () => {
            let now = global.background_actor.redraws;
            if (now !== glass.redraws || now !== glassBefore.redraws) late++;
            if (now) drawn++;
            [glass, glassBefore, global.background_actor].forEach(a => { a.redraws = 0; });
            let desktop = look(global.background_actor);
            if (look(glass) !== desktop || look(glassBefore) !== desktop) apart++;
        });
        ok(late === 0 && apart === 0, `${what}: the glass is ${late} times late and ${apart} times another picture`);
    };
    inStep(1, 'the first fade');
    ok(c.wall.children.length === 1, 'one layer after the fade');
    inStep(5, 'searchlights');
    near(drawn, 100, 4, 'the glass follows every frame of the scene');
    player.setDay(1);
    inStep(1, 'dawn');
    ok(player.day === 1, 'and it is day');
    player.setDay(0);
    inStep(0.3, 'half of dusk');
    player.pause();
    inStep(1, 'paused in the middle of dusk');
    ok(drawn === 0, 'a pause draws nothing, on the desktop or behind the glass');
    c._update();

    c.show({ kind: 'shader', id: 'iris' });
    inStep(0.15, 'half of a cross-fade');
    ok(c.wall.children.length === 2, 'two layers meanwhile');
    inStep(1, 'the other half');
    ok(!player.playing && c.wall.children.length === 1, 'the old scene is gone');
    player = c.layer.player;
    pointer = [100, 700];
    inStep(1, 'the eye turns');
    ok(player.gaze[0].x < 110, 'and looks at the pointer');

    c.show({ kind: 'frames', id: 'v', frames: '/x', width: 640, height: 360, fps: 30 });
    inStep(1, 'a video fades in');
    inStep(2, 'a video');
    near(drawn, 60, 4, 'every frame of it');
    c.layer.player.pause();
    inStep(1, 'a paused video');
    ok(drawn === 0, 'draws nothing');
    c.show({ kind: 'shader', id: 'iris' });
    inStep(1, 'back to a scene');
    player = c.layer.player;

    // pausing
    windows = [aWindow()];
    c._update();
    ok(player.playing, 'an ordinary window does not pause it');
    windows = [aWindow({ get_maximized: () => 3 })];
    c._update();
    ok(!player.playing && sources.size === 0 && timelines.size === 0, 'a maximised window does: ' + c.pauseWhy);
    windows = [aWindow({ get_maximized: () => 3, showing_on_its_workspace: () => false })];
    c._update();
    ok(player.playing, 'not one that "show desktop" put away');
    windows = [aWindow({ is_fullscreen: () => true })];
    c._update();
    ok(!player.playing, 'a full screen game pauses it');
    let tile = x => aWindow({ get_frame_rect: () => ({ x, y: 40, width: 683, height: 650 }) });
    windows = [tile(0), tile(683)];
    c._update();
    ok(!player.playing, 'two tiled halves pause it');
    windows = [];
    c._update();
    ok(player.playing, 'and it carries on');
    c.locked = true;
    c._update();
    ok(!player.playing, 'the lock screen pauses it');
    c.locked = false;

    // back to a still picture, with a change of mind half way through the fade
    c._release();
    inStep(0.1, 'fading to a still picture');
    let half = c.wall.children[0].opacity;
    ok(half > 0 && half < 255 && c.wall.opacity === 255, `half way (${half.toFixed()})`);
    c.show({ kind: 'shader', id: 'smoke' });
    ok(c.wall.children[0].opacity === half, 'a new choice during the last fade: no jump');
    inStep(1, 'and it comes back');
    ok(c.layer && c.layer.player.playing && c.wall.children.length === 1 && c.wall.children[0].opacity === 255, 'to the new scene');
    c._release();
    inStep(0.29, 'the last fade');
    run(1);
    ok(c.wall === null && c.clones.size === 0, 'a still picture leaves nothing of ours');
    ok(glass.children.length === 1 && overview.children.length === 0, 'also not in the glass');
    ok(sources.size === 0 && timelines.size === 0, 'and no clock');
    [overview, glass].forEach(a => a.destroy());
    ok(live.size === before, `no actor is left behind (${live.size - before})`);
}

// ---- a picture that is ready only while the wall is going ----------------------------------------------------------------
for (let loads of [0.1, 1.1, 1.25, 1.4, 1.6]) {
    let c = new Controller(), real = Players.stillActor, ready = null;
    Players.stillActor = (holder, path, w, h, done) => { ready = done; let gone = false; holder.connect('destroy', () => { gone = true; });
        GLib.timeout_add(0, loads * 1000, () => { if (!gone) done(); return false; }); };
    c.show({ kind: 'shader', id: 'smoke' });
    run(1);
    c.show({ kind: 'still', path: 'a' });
    Players.stillActor = real;
    run(1.2);
    let picture = c.layer.holder, seen = 0;
    c._release();
    run(3, () => { if (loads > 1.2 && live.has(picture)) seen = Math.max(seen, picture.opacity); });
    ok(seen === 0, `a picture loaded after ${loads} s does not appear while the wall goes (${seen})`);
    ok(ready && c.wall === null && c.layer === null, `a picture loaded after ${loads} s does not stay on the desktop`);
}

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
