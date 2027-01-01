#!/usr/bin/cjs
// The glass under the pointer (touch.js) on a made-up clock, and the glass effect (refraction.js) with
// stand-ins for the shell: one look for every surface, exact rectangles, nothing left behind.
//   cjs tests/glass-touch.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const DIR = GLib.build_filenamev([GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null),
    '..', 'extensions', 'blur-cinnamon-patched', '6.0']);
const read = f => imports.byteArray.toString(GLib.file_get_contents(`${DIR}/${f}`)[1]);

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; print('FAIL ' + what); }
}

// ---- touch.js on the shell: a look that fails is tried again, also when it fails twice ---------------
{
    const due = [], logged = [];
    let broken = false;
    const GLib2 = { PRIORITY_DEFAULT: 0, SOURCE_REMOVE: false, get_monotonic_time: () => 0,
        timeout_add: (prio, ms, fn) => { due.push([ms, fn]); return due.length; }, source_remove() {} };
    const monitor = { add_idle_watch: () => 1, add_user_active_watch: () => 2, remove_watch() {} };
    const { start } = new Function('imports', 'global', read('touch.js') + '\nreturn { start };')(
        { gi: { GLib: GLib2, Clutter: { ModifierType: { BUTTON1_MASK: 256 } }, Meta: { IdleMonitor: { get_core: () => monitor } } }, ui: { main: {} } },
        { get_pointer() { if (broken) throw new Error('no pointer'); return [1, 1, 0]; }, logError: e => logged.push(e) });
    const touch = start({ surfaces: () => [], motion: () => true });
    const tick = () => { const [ms, fn] = due.shift(); fn(); return ms; };
    broken = true;
    ok(tick() === 83 && tick() === 1000 && tick() === 1000 && due.length === 1, 'it goes on trying, once a second');
    ok(logged.length === 1, 'and says so once');
    broken = false;
    ok(tick() === 1000 && tick() === 83 && due.length === 1, 'and then looks as before');
    touch.destroy();
}

// ---- touch.js on the shell: what lies over a widget -------------------------------------------------
{
    const workspace = {};
    const win = more => ({ contains: () => false, meta_window: { minimized: false, get_window_type: () => 0, located_on_workspace: w => w === workspace,
        showing_on_its_workspace: () => true, get_frame_rect: () => ({ x: 0, y: 0, width: 1366, height: 768 }), ...more } });
    let windows = [], glass = null;
    const card = { _blurCinnamonVisibleRect: [25, 68, 302, 107], mapped: true, opacity: 255, get_parent: () => null };
    const { shellEnv } = new Function('imports', 'global', read('touch.js') + '\nreturn { shellEnv };')(
        { gi: { GLib: {}, Clutter: {}, Meta: { WindowType: { DESKTOP: 1 } } }, ui: { main: { deskletContainer: { isModal: false } } } },
        { desklet_container: { contains: a => a === card }, window_group: { contains: () => false }, get_window_actors: () => windows,
            workspace_manager: { get_active_workspace: () => workspace } });
    const env = shellEnv({ surfaces: () => [[{}, glass || card]] });
    const answers = (what, yes, ...list) => { windows = list; ok(!!env.glassAt(100, 100) === yes, what); };
    answers('a widget answers on the bare desktop', true, win({ get_window_type: () => 1 }));
    answers('not under a window', false, win({}));
    answers('but when that window is minimized', true, win({ minimized: true }));
    answers('or on another workspace', true, win({ located_on_workspace: () => false }));
    answers('or put away by "show desktop", which does not minimize it', true, win({ showing_on_its_workspace: () => false }));
    // the top bar floats 6 px below the edge of the screen
    glass = { ...card, _blurCinnamonVisibleRect: [557, 6, 252, 34] };
    ok(env.glassAt(600, 0) && env.glassAt(600, 39) && !env.glassAt(600, 40) && !env.glassAt(500, 0), 'the gap above the bar is the bar');
    glass = { ...card, _blurCinnamonVisibleRect: [25, 68, 302, 107] };
    ok(!env.glassAt(100, 0) && !env.glassAt(100, 67), 'but a widget ends where it ends');
}

// ---- touch.js ----------------------------------------------------------------------------------
const { Touch } = new Function('imports', 'global', read('touch.js') + '\nreturn { Touch };')({}, {});

function World({ motion = true } = {}) {
    const w = { t: 100, ptr: [500, 500, false], pushes: [], glass: [], timers: new Map(), running: false, looks: 0, motion, idle: null };
    let ids = 0;
    w.add = (x, y, width, height) => {
        const g = { owner: {}, rect: [x, y, width, height], sets: [], resets: 0,
            set_touch(...v) { this.sets.push(v); }, reset_touch() { this.resets++; } };
        w.glass.push(g);
        return g;
    };
    w.touch = new Touch({
        pointer: () => { w.looks++; return [...w.ptr]; },
        glassAt: (x, y) => {
            const g = w.glass.find(({ rect: [gx, gy, gw, gh] }) => x >= gx && x < gx + gw && y >= gy && y < gy + gh);
            return g ? { effect: g, owner: g.owner, rect: g.rect } : null;
        },
        rectOf: (g, owner) => w.glass.includes(g) && g.owner === owner ? g.rect : null,
        push: (owner, vx, vy) => w.pushes.push([owner, vx, vy]),
        motion: () => w.motion,
        frames: on => { w.running = on; },
        later: (ms, fn) => { const id = ++ids; w.timers.set(id, { at: w.t + ms / 1000, fn }); return () => w.timers.delete(id); },
        watchIdle: (ms, fn) => { w.idle = fn; return () => { w.idle = null; }; },
        now: () => w.t,
    });
    w.run = (seconds, step = 1 / 60, each = null) => {
        for (let end = w.t + seconds; w.t < end - 1e-9;) {
            w.t += step;
            if (each) each();
            for (const [id, timer] of [...w.timers]) if (timer.at <= w.t) { w.timers.delete(id); timer.fn(); }
            if (w.running) w.touch.frame();
        }
    };
    return w;
}
const last = g => g.sets[g.sets.length - 1];

{
    const w = World(), card = w.add(100, 100, 300, 100);
    w.run(1);
    ok(!w.running && !card.sets.length, 'a pointer elsewhere moves nothing');
    ok(w.looks < 16, `and is looked at slowly (${w.looks} times in a second)`);
    w.ptr = [150, 140, false];
    w.run(0.1);
    ok(w.running && card.sets.length > 0, 'it answers within a tenth of a second');
    ok(card.sets[0][0] === 50 && card.sets[0][1] === 40, 'where the pointer came in, not flying there');
    ok(w.pushes.length === 1 && w.pushes[0][0] === card.owner, 'the glass it went into is pushed, once');
    const [, pushX, pushY] = w.pushes[0];
    ok(pushX < 0 && Math.abs(pushX / pushY - 350 / 360) < 1e-6, 'the way the pointer went');
    ok(Math.abs(Math.hypot(pushX, pushY) - 200) < 1e-6, 'no harder than the limit: ' + Math.hypot(pushX, pushY));
    const rise = card.sets.map(s => s[2]);
    ok(rise.every((v, i) => !i || v >= rise[i - 1]), 'the swell only grows on the way in');
    w.run(1);
    ok(last(card)[2] === 1 && last(card)[3] === 0, `fully there: ${last(card)}`);
    ok(!w.running, 'a resting pointer costs no frames');
    const n = card.sets.length;
    w.run(2);
    ok(card.sets.length === n, 'and no repaints');

    w.ptr = [350, 160, false];
    w.run(0.1);                                  // noticed at the next look
    const xs = card.sets.slice(n).map(s => s[0]);
    w.run(1);
    ok(xs.every((x, i) => !i || x >= xs[i - 1] - 1e-9) && xs[0] > 50 && xs[0] < 250, 'it glides after the pointer: ' + xs[0]);
    ok(last(card)[0] === 250 && last(card)[1] === 60, 'and lands on it: ' + last(card));

    w.ptr = [350, 160, true];
    w.run(0.4);
    ok(last(card)[3] === 1, 'held down');
    w.ptr = [350, 160, false];
    w.run(1);
    ok(last(card)[3] === 0 && last(card)[2] === 1, 'let go');

    w.ptr = [700, 700, false];
    w.run(1.5);
    ok(card.resets === 1 && !w.running && w.touch.drops === 0, 'gone without a trace');
}
{
    const w = World(), a = w.add(0, 0, 100, 100), b = w.add(100, 0, 100, 100);
    w.ptr = [50, 50, false]; w.run(1);
    w.pushes.length = 0;
    w.ptr = [150, 50, false]; w.run(0.12);
    ok(w.pushes.length === 1 && w.pushes[0][0] === b.owner && w.pushes[0][1] >= 110, 'the next surface is pushed too');
    ok(last(a)[2] < 1 && last(b)[2] > 0, 'one swell sinks while the next rises');
    w.run(1.5);
    ok(a.resets === 1 && last(b)[2] === 1 && w.touch.drops === 1, 'only the surface under the pointer keeps it');
    w.glass.splice(1, 1);                        // the menu closes under the pointer
    w.ptr = [151, 50, false]; w.run(0.5);
    ok(b.resets === 1 && w.touch.drops === 0 && !w.running, 'glass that closes is forgotten');
}
{
    const w = World(), card = w.add(0, 0, 200, 200);
    w.ptr = [20, 20, false]; w.run(1);
    let steps = card.sets.length;
    w.ptr = [180, 20, false]; w.run(0.09); w.t += 0.8; w.touch.frame();
    const xs = card.sets.slice(steps).map(s => s[0]);
    ok(Math.max(...xs.slice(1).map((x, i) => x - xs[i])) < 90, 'a late frame does not jump');
    w.run(1);
    w.idle(true);
    w.looks = 0; w.run(3);
    ok(w.looks === 0 && !w.timers.size, 'nobody there: nothing runs at all');
    w.idle(false);
    w.ptr = [30, 30, false]; w.run(0.2);
    ok(last(card)[0] < 180, 'back at once with the first movement');
    w.touch.destroy();
    ok(card.resets === 1 && !w.running && !w.timers.size && !w.idle, 'destroy leaves nothing behind');
}
{
    const w = World({ motion: false }), card = w.add(0, 0, 200, 200);
    w.ptr = [20, 20, true]; w.run(1);
    ok(!card.sets.length && !w.running && !w.pushes.length, 'animations off: the glass is still');
}

{
    // a menu closes under a pointer at rest, and its effect goes to the next surface somewhere else
    const w = World(), menu = w.add(0, 0, 200, 200);
    w.ptr = [150, 150, false]; w.run(1);
    menu.owner = {}; menu.rect = [600, 0, 200, 200];
    w.run(0.2);
    ok(menu.resets === 1 && w.touch.drops === 0 && !w.running, 'reused glass does not keep the old swell');
    w.pushes.length = 0;
    w.add(100, 100, 100, 100); w.run(0.2);
    w.ptr = [151, 150, false]; w.run(0.2);
    ok(w.touch.drops === 1 && !w.pushes.length, 'glass that opens under the pointer is not pushed by it');
    w.ptr = [400, 150, false]; w.run(1.5);
    w.ptr = [190, 150, false]; w.run(0.2);
    ok(w.pushes.length === 1, 'but the next time the pointer comes in it is');
    w.ptr = [610, 10, false]; w.run(0.1);
    ok(last(menu)[0] === 10 && last(menu)[2] < 1, 'and rises anew where the pointer comes in');
}
{
    const w = World(), bar = w.add(0, 0, 300, 40);
    w.ptr = [100, 41, false]; w.run(1);
    w.run(3, 1 / 60, () => { w.ptr = [100, 39 + 2 * (Math.floor(w.t * 16) % 2), false]; });
    ok(w.pushes.length === 1, `a hand that trembles at the edge pushes once, not ${w.pushes.length} times`);
    w.ptr = [100, 200, false]; w.run(1.5);
    w.ptr = [100, 20, false]; w.run(0.2);
    ok(w.pushes.length === 2 && w.touch.drops === 1, 'and a real second visit counts');
}
{
    const w = World(), card = w.add(0, 0, 200, 200);
    w.ptr = [20, 20, false]; w.run(0.1);
    w.touch.fail(); ok(card.resets === 1 && !w.running, 'a failed frame leaves the glass at rest'); w.run(2.2);
    ok(last(card)[2] === 1 && !w.running, 'one failed frame does not end it');
}

// ---- refraction.js -----------------------------------------------------------------------------
function Shell() {
    const s = { scale: 1, themeHandlers: 0 };
    class EffectBase {
        constructor() { this.sent = new Map(); this.repaints = 0; }
        set_uniform_value(name, value) {
            if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name} = ${value}`);
            if (this.sent.get(name) === value) return;
            this.sent.set(name, value);
            this.repaints++;
        }
        get_actor() { return this.actor || null; }
        vfunc_set_actor(actor) { this.actor = actor; }
        vfunc_pre_paint() { return true; }
        queue_repaint() { this.repaints++; }
    }
    const theme = { get scale_factor() { return s.scale; },
        connect: () => { s.themeHandlers++; return 1; }, disconnect: () => { s.themeHandlers--; } };
    const ParamSpec = { double: () => ({}) };
    const fake = { gi: {
        GObject: { registerClass: function (_, cls) { return cls; }, ParamSpec, ParamFlags: {} },
        GLib: { Source: { remove() {} }, timeout_add: () => 1, SOURCE_REMOVE: false },
        St: { ThemeContext: { get_for_stage: () => theme } },
    } };
    const modules = { './effect_base.js': { EffectBase }, './utils.js': {
        get_shader_source: () => '', extendOffscreenViewport() {},
        setup_params(self, params) {
            for (const name in self.constructor.default_params) {
                self['_' + name] = null;
                self[name] = name in params ? params[name] : self.constructor.default_params[name];
            }
        } } };
    s.R = new Function('imports', 'require', 'global', read('refraction.js') +
        '\nreturn { RefractionEffect, set_look, set_legible, surfaces };')(fake, name => modules[name], { stage: {} });
    s.actor = (width, height) => ({ x: 10, y: 20, width, height, has_clip: false, handlers: 0, get_parent: () => null,
        is_mapped: () => true, connect() { return ++this.handlers; }, disconnect() { this.handlers--; } });
    return s;
}
{
    const { R, actor } = Shell();
    R.set_look(Object.fromEntries(new Function('imports', read('live.js') + '\nreturn KEYS;')({ gi: {}, byteArray: {} }).map(k => [k, 0.5])));
    const fresh = new R.RefractionEffect();
    fresh.vfunc_set_actor(actor(300, 200));
    // every surface runs the same program, and a value it has not set itself is that of the surface drawn before
    const needs = [...read('refraction.glsl').matchAll(/^uniform\s+(?!sampler2D)\w+\s+(\w+);/gm)].map(m => m[1]);
    const missing = needs.filter(name => !fresh.sent.has(name));
    ok(needs.length > 30 && !missing.length, `new glass takes nothing from the glass drawn before it: ${missing}`);
    ok([...fresh.sent].filter(([name]) => /^(sway|touch)_/.test(name)).every(([, v]) => v === 0), 'and is at rest');
}
{
    const { R, actor, ...s } = Shell();
    const early = new R.RefractionEffect();
    R.set_look({ depth: 0.5, tint: 0.25 });
    early.vfunc_set_actor(actor(300, 200));
    ok(early.sent.get('lg_depth') === 0.5 && early.sent.get('lg_tint') === 0.25, 'glass made before the look gets it');
    const late = new R.RefractionEffect(), pooled = new R.RefractionEffect();
    late.vfunc_set_actor(actor(100, 50));
    ok(late.sent.get('lg_depth') === 0.5, 'and glass made after it');
    const repaints = pooled.repaints;
    R.set_look({ depth: 0.9, tint: 0.25 });
    ok(early.sent.get('lg_depth') === 0.9 && late.sent.get('lg_depth') === 0.9, 'a new look reaches every surface at once');
    ok(pooled.repaints === repaints, 'glass that is not on the screen is left alone');
    const before = early.repaints;
    R.set_look({ depth: 0.9, tint: 0.25 });
    ok(early.repaints === before, 'the same look again repaints nothing');
    R.set_legible(-1);
    ok(early.sent.get('legible') === -1 && late.sent.get('legible') === -1, 'the theme reaches it too');
    ok(R.surfaces().length === 2, 'two surfaces on the screen');

    ok(early.sent.get('width') === 303 && early.sent.get('height') === 203, 'the texture is 3 px larger than the actor');
    early.follow_rect([30, 40, 200, 100]);
    ok(['clip_x0', 'clip_y0', 'clip_width', 'clip_height'].map(n => early.sent.get(n)).join() === '32,42,200,100',
        'the glass lies exactly on its rectangle');
    early.corner_radius = 80;
    ok(early.sent.get('corner_radius') === 50, 'the radius stays within half the smaller side');
    early.glass_rect = null;
    ok(early.sent.get('clip_width') < 0, 'without a rectangle: the whole actor');

    early.set_touch(5, 6, 0.5, 0); early.reset_touch();
    ok(['touch_x', 'touch_y', 'touch_on', 'touch_press'].every(n => early.sent.get(n) === 0), 'touch goes back to zero');
    early.vfunc_set_actor(null);
    ok(R.surfaces().length === 1, 'glass taken off is forgotten');
    late.actor = null;                           // its actor was destroyed without a word
    ok(R.surfaces().length === 0, 'and so is glass whose actor is gone');
}
{
    // every uniform the shader declares is one that somebody sends, and the other way round
    const declared = new Set([...read('refraction.glsl').matchAll(/^uniform\s+\w+\s+(\w+)\s*;/gm)].map(m => m[1]));
    const { R, actor } = Shell();
    const live = new Function('imports', read('live.js') + '\nreturn { KEYS, DEFAULTS };')
        ({ gi: { Gio: {}, GLib: {}, Meta: {} }, byteArray: {} });
    R.set_look(live.DEFAULTS);
    const e = new R.RefractionEffect();
    e.vfunc_set_actor(actor(300, 200));
    e.set_touch(1, 1, 1, 1);
    const sway = [...read('refraction.js').matchAll(/'(sway_\w+)'/g)].map(m => m[1]);
    const sent = new Set([...e.sent.keys(), ...sway]);
    ok([...declared].filter(n => n !== 'tex' && !sent.has(n)).length === 0, 'never sent: ' + [...declared].filter(n => n !== 'tex' && !sent.has(n)));
    ok([...sent].filter(n => !declared.has(n)).length === 0, 'unknown to the shader: ' + [...sent].filter(n => !declared.has(n)));
}
print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
