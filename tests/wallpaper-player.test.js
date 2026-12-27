#!/usr/bin/cjs
// The live wallpaper players and the controller against a made-up shell with its own clock, so the
// frame rates, the calmer copy behind the glass and the clean-up can be checked without a desktop:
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
    get_user_state_dir: () => '/nowhere',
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
        this.children = []; this.effects = []; this.parent = null; this.opacity = 255; this.redraws = 0; this.eases = [];
        Object.assign(this, props);
        live.add(this);
    }
    add_child(c) { ok(!c.parent, 'a child has one parent'); c.parent = this; this.children.push(c); }
    insert_child_below(c, other) { c.parent = this; this.children.splice(this.children.indexOf(other), 0, c); }
    get_children() { return [...this.children]; }
    add_effect(e) { e.actor = this; this.effects.push(e); }
    ease(p) { this.eases.push(Object.assign({ due: now + p.duration * 1000 }, p)); }
    remove_all_transitions() { this.eases = []; }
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
}
class Clone extends Actor {
    get_source() { return this.source; }
    set_source(s) { this.source = s; }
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

const gi = {
    Clutter: { Actor, Clone, Timeline, Color: class {}, AnimationMode: {} },
    Cinnamon: { GLSLEffect, SnippetHook: {} },
    GObject: { registerClass: (meta, cls) => cls },
    Meta: {
        X11BackgroundActor: BackgroundActor, WindowType: { DESKTOP: 1, DOCK: 2, NORMAL: 0 }, MaximizeFlags: { BOTH: 3 },
    },
    Cogl: {}, St: {}, GLib,
    Gio: { Settings: class extends Obj { get_string() { return 'LiquidGlass-Dark'; } get_boolean() { return true; } } },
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
Players = load('players', 'setDir, ShaderPlayer, ticking, stopTicker');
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
            for (let e of a.eases.filter(x => x.due <= now)) {
                a.eases = a.eases.filter(x => x !== e);
                a.opacity = e.opacity;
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
    let parent = new Actor(), behind = new Actor();
    let p = new Players.ShaderPlayer(parent, scene.id, Object.assign({ behind }, size));
    ok(p.behind.actor.width === 342 && !(p.behind.actor.scale_x > 1), `${scene.id}: the copy for the glass is small`);
    let f = p.front.actor, k = f.scale_x;
    ok(f.x <= 0 && f.y <= 0 && f.x + f.width * k >= 1366 && f.y + f.height * k >= 768, `${scene.id}: it covers the screen`);
    ok(k === 1 || (f.x < 0 && f.x + f.width * k > 1366), `${scene.id}: a stretched edge stays off the screen`);
    parent.redraws = behind.redraws = 0;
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
    ok(behind.redraws <= 7.5 * 10, `${scene.id}: the glass is blurred ${behind.redraws} times in ten seconds`);
    ok(behind.redraws >= 3 * 10, `${scene.id}: but it does follow`);

    // dusk: quick, on the frame clock, and the glass ends on the final light
    p.setDay(1);
    run(0.3);
    ok(Players.ticking() === 1, `${scene.id}: dusk uses the frame clock`);
    run(0.7);
    ok(p.front.fx.uniforms.u_day[0] === 1 && p.behind.fx.uniforms.u_day[0] === 1, `${scene.id}: day everywhere`);
    p.pause();
    ok(sources.size === 0 && timelines.size === 0, `${scene.id}: a pause leaves no clock running`);
    ok(p.behind.fx.uniforms.u_time[0] === p.front.fx.uniforms.u_time[0], `${scene.id}: the glass stops at the same moment`);
    parent.redraws = 0;
    let stopped = p.t;
    run(5);
    ok(parent.redraws === 0, `${scene.id}: nothing is drawn while paused`);
    p.setDay(0);
    ok(p.behind.fx.uniforms.u_day[0] === 0, `${scene.id}: a paused scene changes at once`);
    p.play();
    run(0.2);
    ok(p.t - stopped < 0.3, `${scene.id}: the pause does not count as time`);
    p.destroy();
    ok(sources.size === 0 && timelines.size === 0 && behind.children.length === 0, `${scene.id}: destroy leaves nothing`);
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
    ok(p.behind === null && p.actor.width === 212, 'a preview is drawn at its own size');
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
    ok(glassBefore.children.length === 2 && glassBefore.children[0].source === c.back, 'glass that was there shows the back');
    ok(glassBefore.children[0].width === 1366, 'stretched to the screen');

    let overview = gi.Meta.X11BackgroundActor.new_for_display({});
    let glass = gi.Meta.X11BackgroundActor.new_for_display({});
    glass._blurCinnamonGroup = new Actor();
    glass.add_child(glass._blurCinnamonGroup);
    run(0.1);
    ok(overview.children[0].source === c.wall, 'the overview shows the wall');
    ok(glass.children[0].source === c.back, 'new glass shows the back');
    run(1);
    ok(c.wall.children.length === 1 && c.back.children.length === 1, 'one layer after the fade');
    ok(c.back.children[0].opacity === 255 && c.back.opacity === 0, 'the back is only seen through clones');

    glass.redraws = overview.redraws = 0;
    run(5);
    near(overview.redraws, 100, 4, 'the overview follows every frame');
    ok(glass.redraws >= 28 && glass.redraws <= 38, `the glass is blurred ${glass.redraws} times in five seconds`);

    c.show({ kind: 'shader', id: 'iris' });
    run(1);
    ok(!player.playing && c.wall.children.length === 1 && c.back.children.length === 1, 'the old scene is gone');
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
    let half = x => aWindow({ get_frame_rect: () => ({ x, y: 40, width: 683, height: 650 }) });
    windows = [half(0), half(683)];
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
    run(0.1);
    c.show({ kind: 'shader', id: 'smoke' });
    run(1);
    ok(c.layer && c.layer.player.playing && c.wall.opacity === 255, 'a new choice during the last fade');
    c._release();
    run(1);
    ok(c.wall === null && c.back === null && c.clones.size === 0, 'a still picture leaves nothing of ours');
    ok(sources.size === 0 && timelines.size === 0, 'and no clock');
    [overview, glass].forEach(a => a.destroy());
    ok(live.size === before, `no actor is left behind (${live.size - before})`);
}

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
