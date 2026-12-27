// Window animation driver, morph maths and the extension against stand-ins, without a shell.
// Run: cjs tests/glass-windows.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
imports.searchPath.unshift(ROOT + '/extensions/glass-motion@liquid-glass');
const D = imports.driver;

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }

function fake() {
    const env = { now: 1000, made: 0, running: false, frame: null, errors: 0, held: 0, holds: 0, timeouts: new Map() };
    let ids = 0;
    env.options = {
        now: () => env.now,
        onError: () => env.errors++,
        makeTimeline: () => {
            env.made++;
            return {
                connect: (_, fn) => { env.frame = fn; return 1; },
                disconnect: () => { env.frame = null; },
                start: () => { env.running = true; },
                stop: () => { env.running = false; },
            };
        },
        addTimeout: (ms, fn) => { env.timeouts.set(++ids, { at: env.now + ms, fn }); return ids; },
        removeTimeout: id => { check(env.timeouts.delete(id), 'removed a timeout that is gone'); },
        hold: () => { env.held++; env.holds++; },
        release: () => { env.held--; check(env.held >= 0, 'released more than held'); },
    };
    env.driver = new D.Driver(env.options);
    // time passes: due timeouts fire; tick() also delivers a frame
    env.wait = ms => {
        env.now += ms;
        for (const [id, t] of [...env.timeouts])
            if (t.at <= env.now) { env.timeouts.delete(id); t.fn(); }
    };
    env.tick = ms => { env.wait(ms); if (env.frame) env.frame(); };
    return env;
}

test('nothing runs before an animation or after the last one', () => {
    const env = fake(), seen = [];
    let done = 0;
    check(env.made === 0 && env.holds === 0, 'a timeline at rest');
    env.driver.run(100, p => seen.push(Math.round(p * 1000) / 1000), () => done++);
    env.driver.run(40, () => {}, () => done++);
    check(env.made === 1, 'one timeline per animation');
    env.tick(500 - 100);           // the busy first moments count as one frame
    env.tick(25);
    check(done === 1 && env.running, 'the short one ends alone');
    env.tick(25);
    env.tick(25);
    env.tick(25);
    check(done === 2 && !env.running && !env.driver.running && !env.timeouts.size, 'still running');
    check(seen.join() === '0,0.167,0.417,0.667,0.917,1', 'progress ' + seen.join());
});

test('a late frame moves the window by at most 1/30 s', () => {
    const env = fake(), seen = [];
    let done = 0;
    env.driver.run(200, p => seen.push(p), () => done++);
    env.tick(16);
    env.tick(400);                 // the app redraws at its new size
    check(!done && Math.abs(seen[2] - (1000 / 60 + 1000 / 30) / 200) < 1e-9, 'leapt to ' + seen[2]);
    for (let i = 0; i < 9 && !done; i++) env.tick(1000 / 60);
    check(done === 1 && seen[seen.length - 1] === 1, 'did not end');
});

test('frames worth exactly the duration end it', () => {
    const env = fake();
    let done = 0;
    env.driver.run(100, () => {}, () => done++);
    for (let i = 0; i < 6; i++) env.tick(1000 / 60);
    check(done === 1, 'a hair short');
});

test('the ceiling ends it when no frame ever comes', () => {
    const env = fake(), seen = [];
    let done = 0;
    env.driver.run(100, p => seen.push(p), () => done++);
    env.wait(799);
    check(!done && env.held === 1, 'ended early');
    env.wait(1);
    check(done === 1 && seen.join() === '0,1', 'progress ' + seen.join());
    check(!env.running && env.held === 0 && !env.timeouts.size, 'left something behind');
});

test('the ceiling ends it when frames crawl', () => {
    const env = fake(), seen = [];
    let done = 0;
    env.driver.run(1000, p => seen.push(p), () => done++);
    env.timeouts.get(1).at = Infinity;   // the frame alone must notice, too
    for (let i = 0; i < 6; i++) env.tick(700);
    check(done === 1 && seen[seen.length - 1] === 1 && env.held === 0, 'done ' + done);
});

test('unredirect is held once while anything runs, and released in every path', () => {
    const env = fake();
    const a = env.driver.run(100, () => {}, () => {});
    env.driver.run(100, () => {}, () => {});
    check(env.held === 1 && env.holds === 1, 'held ' + env.held);
    a.finish();
    check(env.held === 1, 'released with one still running');
    env.driver.finishAll();
    check(env.held === 0, 'finishAll');
    env.driver.run(100, p => { if (p > 0) throw new Error('boom'); }, () => {});
    env.tick(16);
    check(env.held === 0, 'failed frame');
    env.driver.run(100, () => {}, () => { throw new Error('boom'); });
    for (let i = 0; i < 6; i++) env.tick(17);
    check(env.held === 0 && env.holds === 3 && !env.timeouts.size, 'failed callback');
});

test('stopping early calls done exactly once', () => {
    const env = fake();
    let done = 0;
    const a = env.driver.run(100, () => {}, () => done++);
    a.finish(); a.finish();
    env.tick(200);
    check(done === 1 && !env.running, 'done ' + done);
});

test('a frame that throws finishes its window instead of leaving it half drawn', () => {
    const env = fake();
    let done = 0;
    env.driver.run(100, p => { if (p > 0) throw new Error('boom'); }, () => done++);
    env.tick(10);
    env.tick(10);
    check(done === 1 && env.errors === 1 && !env.running, 'done ' + done);
});

test('the morph follows the curve, swells once and ends exactly', () => {
    const curve = q => 1 - (1 - q) * (1 - q);
    check(D.morph(0, 270, 360, 0.01, curve) === 0, 'start');
    check(D.morph(100, 270, 360, 0.01, curve) === curve(100 / 270), 'no swell early');
    check(D.morph(300, 270, 360, 0.01, curve) > 1, 'no settle');
    check(D.morph(360, 270, 360, 0.01, curve) === 1, 'end');
    let high = 0;
    for (let t = 0; t <= 360; t++) high = Math.max(high, D.morph(t, 270, 360, 0.01, curve));
    check(high <= 1.01, 'overshoot ' + high);
});

test('the swell is a few pixels whatever the distance', () => {
    check(Math.abs(D.overshoot(1000) * 1000 - 6) < 1e-9, 'long travel');
    check(D.overshoot(100) === 0.015, 'short travel');
    check(D.overshoot(0) === 0.015, 'no travel');
});

const SCREEN = { x: 0, y: 0, width: 1366, height: 768 };
const rect = (x, y, width, height) => ({ x, y, width, height });
const WORK = rect(0, 0, 1366, 728), FLOAT = rect(420, 140, 520, 520), CORNER = rect(900, 300, 400, 400);

test('edges that touch the monitor are never passed, nor left by the swell', () => {
    const targets = [SCREEN, WORK, rect(0, 0, 683, 728), rect(683, 0, 683, 728), rect(0, 364, 1366, 404)];
    for (const src of [FLOAT, CORNER, rect(0, 0, 300, 200), SCREEN, WORK]) {
        for (const dst of targets) {
            for (const e of [1.001, 1.015]) {
                const r = D.rectAt(src, dst, e, SCREEN);
                const at = JSON.stringify([src, dst, e, r]);
                // the contents are dst.width x dst.height and start at r.x, r.y
                if (dst.x <= 0) check(Math.abs(r.x) < 1e-9, 'left ' + at);
                if (dst.y <= 0) check(Math.abs(r.y) < 1e-9, 'top ' + at);
                if (dst.x + dst.width >= 1366)
                    check(r.x >= dst.x && Math.abs(r.x + r.width - 1366) < 1e-9, 'right ' + at);
                if (dst.y + dst.height >= 768)
                    check(r.y >= dst.y && Math.abs(r.y + r.height - 768) < 1e-9, 'bottom ' + at);
            }
        }
    }
});

test('a floating window still swells on its way back', () => {
    const r = D.rectAt(SCREEN, FLOAT, 1.01, SCREEN);
    check(r.x > FLOAT.x && r.y > FLOAT.y && r.width < FLOAT.width && r.height < FLOAT.height, JSON.stringify(r));
    check(D.covers(SCREEN, SCREEN) && !D.covers(WORK, SCREEN) && !D.covers(SCREEN, null), 'covers');
});

// ---- extension.js itself, with stand-ins for Cinnamon ------------------------------------------------------------
function actorStub(extra = {}) {
    const a = Object.assign({
        handlers: {}, next: 1, translation_x: 0, translation_y: 0, scale: 1, opacity: 255, clip: null,
        connect(name, fn) { this.handlers[this.next] = [name, fn]; return this.next++; },
        disconnect(id) { delete this.handlers[id]; },
        emit(name) { Object.values(this.handlers).filter(h => h[0] === name).forEach(h => h[1]()); },
        set_clip(...c) { this.clip = c; },
        remove_clip() { this.clip = null; },
        set_scale(x) { this.scale = x; },
        set_position(x, y) { this.x = x; this.y = y; },
        set_pivot_point() {},
        show() {},
    }, extra);
    return a;
}

function shell() {
    const env = fake(), signals = [], actors = [];
    env.completed = [];
    env.animate = true;
    const wm = {
        _mapping: new Set(), _destroying: new Set(), _resizing: new Set(), _resizePending: new Set(),
        desktop_effects_map_type: 'traditional', desktop_effects_close_type: 'traditional', window_effect_multiplier: 1,
        _shouldAnimate: () => env.animate,
        _checkDimming() {},
        _mapWindowDone(c, a) { if (this._mapping.delete(a)) { a.scale = 1; a.opacity = 255; } },
        _destroyWindowDone(c, a) { this._destroying.delete(a); },
        _sizeChangeWindowDone(c, a) { if (this._resizing.delete(a)) env.completed.push(a); },
    };
    const global = {
        display: { get_grab_op: () => 0, get_monitor_geometry: () => SCREEN },
        window_manager: {
            connect: (name, fn) => { signals.push([name, fn]); return signals.length; },
            disconnect: id => { signals[id - 1] = [null, null]; },
        },
        get_window_actors: () => actors,
        logError: e => { throw new Error(e); },
    };
    const Meta = {
        WindowType: { NORMAL: 0, DIALOG: 3, MODAL_DIALOG: 4 },
        disable_unredirect_for_display: env.options.hold,
        enable_unredirect_for_display: env.options.release,
    };
    const imports_ = {
        ui: { main: { wm, soundManager: { play() {} }, uiGroup: { add_child() {} } } },
        gi: { Meta, Clutter: {}, GObject: { signal_handler_find: () => 0, signal_handler_unblock() {} } },
    };
    const TestDriver = class extends D.Driver {
        constructor(options) {
            super(Object.assign({}, env.options, { hold: options.hold, release: options.release }));
        }
    };
    const [, bytes] = GLib.file_get_contents(ROOT + '/extensions/glass-motion@liquid-glass/extension.js');
    const source = imports.byteArray.toString(bytes);
    const ext = new Function('imports', 'require', 'global', source + '\nreturn { enable, disable };')(
        imports_, () => Object.assign({}, D, { Driver: TestDriver }), global);
    ext.enable();
    env.ext = ext;
    env.wm = wm;
    env.actors = actors;
    env.emit = (name, actor) => signals.filter(s => s[0] === name).forEach(s => s[1]({
        completed_size_change() {}, completed_map() {}, completed_destroy() {},
    }, actor));
    // a window going from `src` to `dst`, with no client side shadow
    env.resize = (src, dst) => {
        const clone = actorStub();
        const actor = actorStub({
            __animationInfo: { clone, oldRect: src },
            meta_window: { get_frame_rect: () => dst, get_buffer_rect: () => dst, get_monitor: () => 0 },
        });
        actors.push(actor);
        env.emit('size-changed', actor);
        return { actor, clone };
    };
    env.play = seen => {
        for (let i = 0; i < 100 && env.running; i++) { env.tick(1000 / 60); if (seen) seen(); }
        check(!env.running && env.held === 0, 'still running or held');
    };
    return env;
}

test('full screen grows the old picture with the window and never opens a gap', () => {
    for (const src of [FLOAT, CORNER, WORK]) {
        const env = shell();
        const { actor, clone } = env.resize(src, SCREEN);
        check(env.held === 1, 'not held');
        let frames = 0;
        env.play(() => {
            frames++;
            if (!actor.clip) return;
            const [, , w, h] = actor.clip, x = actor.translation_x, y = actor.translation_y;
            check(x >= 0 && y >= 0 && x + w <= 1367 && y + h <= 769, 'past the screen ' + [x, y, w, h]);
            // the old picture covers the whole rectangle, one factor for both axes
            check(clone.clip[2] * clone.scale >= w - 1 && clone.clip[3] * clone.scale >= h - 1,
                  'old contents ' + [clone.clip, clone.scale, w, h]);
            check(clone.clip[2] <= src.width && clone.clip[3] <= src.height, 'clip past the old contents');
        });
        check(frames === 18, 'frames ' + frames);
        check(actor.clip === null && actor.translation_x === 0 && actor.translation_y === 0, 'left behind');
    }
});

test('coming back and maximising leave the old picture at its own size', () => {
    for (const [src, dst] of [[SCREEN, FLOAT], [FLOAT, WORK], [SCREEN, WORK]]) {
        const env = shell();
        const { actor, clone } = env.resize(src, dst);
        let past = false;
        env.play(() => {
            check(clone.scale === 1, 'scaled');
            if (actor.clip && dst === FLOAT) past = past || actor.translation_x > 0;
        });
        if (dst === FLOAT) check(past, 'no settle past the old place');
    }
});

test('open, close, destroyed actor and disabling all release unredirect', () => {
    const win = () => actorStub({
        meta_window: {
            window_type: 0, get_window_type: () => 0, connect: () => 1, disconnect() {},
            is_attached_dialog: () => false, get_transient_for: () => null,
        },
    });
    let env = shell(), a = win();
    env.emit('map', a);
    check(env.held === 1, 'open not held');
    env.play();
    env.emit('destroy', a);
    check(env.held === 1, 'close not held');
    env.play();

    a = env.resize(FLOAT, SCREEN).actor;
    a.emit('destroy');
    check(env.held === 0 && !env.running && !env.timeouts.size, 'destroyed actor');

    env.resize(FLOAT, SCREEN);
    env.emit('kill-window-effects', env.actors[env.actors.length - 1]);
    check(env.held === 0, 'kill-window-effects');

    env.resize(FLOAT, SCREEN);
    env.emit('map', win());        // an actor that is not in the list any more
    env.ext.disable();
    check(env.held === 0 && !env.running && !env.timeouts.size, 'disable');
});

test('with window effects off (Gaming Mode) unredirect is never touched', () => {
    const env = shell();
    env.animate = false;
    env.emit('map', actorStub({
        meta_window: { get_window_type: () => 0, connect: () => 1, is_attached_dialog: () => false },
    }));
    // Cinnamon's size-change handler prepares no animation info then
    env.emit('size-changed', actorStub());
    check(env.holds === 0 && env.made === 0, 'held');
});

print(`${count - failed}/${count} passed`);
System.exit(failed ? 1 : 0);
