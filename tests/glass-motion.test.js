// Springs, the frame ticker, the bar and dock maths and the glass sway, without a shell.
// Run: cjs tests/glass-motion.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
imports.searchPath.unshift(ROOT + '/extensions/mac-dock-fx@liquid-glass');

const errors = [];
globalThis.global = { logError: e => errors.push(String(e)), settings: { get_boolean: () => true } };
globalThis.require = path => imports[path.replace('./', '')];   // Cinnamon provides this to extensions

const { Spring, Stretch, PRESETS } = imports.spring;
const { Ticker } = imports.ticker;
const M = imports.maths;
const { Sway } = imports.sway;

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }
const near = (a, b, eps, what) => check(Math.abs(a - b) <= eps, `${what}: ${a} != ${b}`);

// runs a spring to rest at 60 Hz
function settle(spring, dt = 1 / 60) {
    let t = 0, low = spring.x, high = spring.x;
    while (spring.step(dt)) {
        t += dt;
        low = Math.min(low, spring.x);
        high = Math.max(high, spring.x);
        check(t < 5, 'never settles');
    }
    return { t, low, high };
}

test('every preset lands exactly on its target within 1.5 s', () => {
    for (const name in PRESETS) {
        const s = new Spring(name, 0, 0.001);
        s.to(1);
        const r = settle(s);
        check(s.x === 1 && s.v === 0 && !s.moving, name + ' not exactly at rest');
        check(r.t < 1.5, `${name} took ${r.t.toFixed(2)} s`);
    }
});

test('a retarget keeps the velocity, so nothing jumps', () => {
    const s = new Spring('hover', 0);
    s.to(100);
    for (let i = 0; i < 6; i++) s.step(1 / 60);
    const x = s.x, v = s.v;
    s.to(-50);
    check(s.x === x && s.v === v, 'retarget moved the spring');
    s.step(1 / 60);
    check(s.x > x - 20, 'turned around at once instead of carrying on');
});

test('a stalled frame cannot blow a spring up', () => {
    const s = new Spring('magnify', 1);
    s.to(1.55);
    s.step(10);
    check(s.x > 0.9 && s.x < 1.7, 'x = ' + s.x);
});

test('frame rate does not change where a spring is', () => {
    const a = new Spring('settle', 0), b = new Spring('settle', 0);
    a.to(200); b.to(200);
    for (let i = 0; i < 12; i++) a.step(1 / 60);
    for (let i = 0; i < 6; i++) b.step(1 / 30);
    near(a.x, b.x, 2, '60 Hz against 30 Hz');
});

test('the gliding pill stretches forward, then both edges arrive', () => {
    const p = new Stretch();
    p.set(0, 40);
    p.to(200, 240);
    let longest = 0;
    for (let i = 0; i < 120; i++) { p.step(1 / 60); longest = Math.max(longest, p.b.x - p.a.x); }
    check(longest > 55, 'did not stretch: ' + longest);
    check(p.a.x === 200 && p.b.x === 240, 'did not arrive');
});

// ---- ticker -----------------------------------------------------------------------------------
function fakeClock() {
    const env = { now: 0, made: 0, frame: null, running: false };
    env.makeTimeline = () => {
        env.made++;
        return {
            connect: (_, fn) => { env.frame = fn; return 1; },
            disconnect: () => { env.frame = null; },
            start: () => { env.running = true; },
            stop: () => { env.running = false; },
        };
    };
    env.tick = (seconds = 1 / 60) => { env.now += seconds; if (env.frame) env.frame(); };
    env.ticker = new Ticker({ now: () => env.now, makeTimeline: env.makeTimeline });
    return env;
}

test('the ticker runs only while a job moves', () => {
    const env = fakeClock();
    check(!env.ticker.running && env.made === 0, 'a timeline before any job');
    let left = 3;
    env.ticker.add('a', () => --left > 0);
    check(env.running, 'not started');
    env.tick(); env.tick(); env.tick();
    check(!env.running && !env.ticker.running && !env.ticker.busy, 'still ticking at rest');
});

test('dt starts at the first delivered frame and is clamped', () => {
    const env = fakeClock(), seen = [];
    env.ticker.add('a', dt => { seen.push(dt); return seen.length < 3; });
    env.tick(0.5);          // a busy main loop before the first frame
    env.tick(0.2);
    env.tick(0.01);
    near(seen[0], 1 / 60, 1e-9, 'first frame');
    near(seen[1], 1 / 30, 1e-9, 'stall');
    near(seen[2], 0.01, 1e-9, 'normal frame');
});

test('a broken job is dropped and logged once, the others go on', () => {
    const env = fakeClock();
    errors.length = 0;
    let good = 0;
    for (let i = 0; i < 3; i++) {
        env.ticker.add('bad', () => { throw new Error('boom'); });
        env.ticker.add('good', () => ++good < 100);
        env.tick();
    }
    check(errors.length === 1, 'logged ' + errors.length);
    check(good === 3, 'the good job stopped');
    env.ticker.stop();
    check(!env.running, 'stop leaves it running');
});

// ---- geometry ---------------------------------------------------------------------------------
test('the swell: full under the pointer, smooth to nothing at the reach', () => {
    near(M.falloff(0, 100), 1, 1e-9, 'centre');
    near(M.falloff(50, 100), 0.5, 1e-9, 'half way');
    check(M.falloff(100, 100) === 0 && M.falloff(-300, 100) === 0, 'outside');
    check(M.falloff(99.9, 100) < 1e-5, 'a step at the edge');
    near(M.falloff(-30, 100), M.falloff(30, 100), 1e-12, 'symmetry');
});

test('the wave: the integral is that of the falloff', () => {
    let sum = 0;
    for (let d = 0.05; d < 150; d += 0.1) {
        sum += M.falloff(d, 100) * 0.1;
        near(M.falloffIntegral(d + 0.05, 100), sum, 1e-3, 'at ' + d);
        near(M.falloffIntegral(-d, 100), -M.falloffIntegral(d, 100), 1e-12, 'odd');
    }
});

test('the wave: the solved place is drawn where the pointer is', () => {
    const w = 50, reach = 2.3 * w, first = 25, last = 625, gain = 0.55;
    for (let seen = -40; seen <= 690; seen += 3) {
        const p = M.solvePointer(seen, gain, first, last, w, reach);
        near(p - gain * M.centreShift(p, first, last, w, reach), seen, 1, 'at ' + seen);
        check(M.solvePointer(seen, 0, first, last, w, reach) === seen, 'no wave, no shift');
    }
    near(M.centreShift(325, first, last, w, reach), 0, 1e-9, 'the middle does not move');
    // the icon the pointer is on in the drawn row is the biggest one
    for (let seen = 5; seen < 640; seen += 1) {
        const p = M.solvePointer(seen, gain, first, last, w, reach);
        const scales = Array.from({length: 13}, (_, i) => 1 + gain * M.falloff(25 + i * w - p, reach));
        const shifts = M.spreadShifts(scales, scales.map(() => w));
        const under = scales.findIndex((s, i) => Math.abs(seen - (25 + i * w + shifts[i])) < s * w / 2 - 1);
        if (under >= 0) check(scales[under] === Math.max(...scales), `at ${seen}: icon ${under} is not the biggest`);
    }
});

test('scaled icons never overlap and the row stays centred', () => {
    const widths = [50, 50, 50, 50, 50], scales = [1, 1.2, 1.55, 1.2, 1];
    const shifts = M.spreadShifts(scales, widths);
    for (let i = 1; i < 5; i++) {
        const prev = (i - 1) * 50 + 25 + shifts[i - 1] + 25 * scales[i - 1];
        const here = i * 50 + 25 + shifts[i] - 25 * scales[i];
        near(here - prev, 0, 1e-9, 'gap between ' + (i - 1) + ' and ' + i);
    }
    near(shifts[0], -shifts[4], 1e-9, 'centred');
    check(M.spreadShifts([1, 1], [50, 50]).every(s => s === 0), 'at rest');
});

test('bar width is content sized and stays on the screen', () => {
    check(M.barWidth([44, 65, 119], 12, 1366) === 252, 'content');
    check(M.barWidth([2000], 12, 1366) === 1326, 'too wide');
    check(M.barWidth([0], 12, 1366) === 24, 'empty');
    check(M.centredX(0, 1366, 252) === 557, 'centred');
    check(M.centredX(1366, 1920, 300) === 2176, 'second monitor');
});

test('a width change springs without overshoot and stays centred on the way', () => {
    const s = new Spring('settle', 252, 0.25);
    s.to(420);
    let last = s.x, frames = 0;
    while (s.step(1 / 60)) {
        check(s.x >= last && s.x <= 420.5, 'not monotonic: ' + s.x);
        const w = Math.round(s.x), x = M.centredX(0, 1366, w);
        near(x + w / 2, 683, 0.5, 'centre');
        last = s.x;
        check(++frames < 120, 'too slow');
    }
    check(s.x === 420, 'end');
});

test('the lean is bounded and the hop starts and ends on the ground', () => {
    check(M.lean(0, 500, 300, 2) === -2 && M.lean(2000, 500, 300, 2) === 2, 'bounds');
    check(M.lean(650, 500, 300, 2) === 0 && M.lean(10, 0, 0, 2) === 0, 'centre');
    check(M.hop(0, 20, 0.4) === 0 && M.hop(0.4, 20, 0.4) === 0, 'ground');
    near(M.hop(0.2, 20, 0.4), 20, 1e-9, 'apex');
});

// ---- sway -------------------------------------------------------------------------------------
// owner: what the actor is: { meta_window } for a window, { _delegate } for a widget card
function fakeGlass(owner = {}) {
    const glass = { sets: [], resets: 0 };
    const effect = { set_sway: v => glass.sets.push(v), reset_sway: () => glass.resets++ };
    const viewport = { _blurCinnamonVisibleRect: [100, 200, 300, 400], get_effect: () => effect,
                       connect: () => 1, disconnect: () => {} };
    glass.actor = Object.assign({ _lgViewport: viewport, get_parent: () => null }, owner);
    // most rings seen at once, and the strongest one
    glass.rings = () => Math.max(0, ...glass.sets.map(v => (v.sway_w0a > 0) + (v.sway_w1a > 0)));
    glass.strongest = () => Math.max(0, ...glass.sets.map(v => Math.max(v.sway_w0a, v.sway_w1a)));
    return glass;
}
const aWindow = name => ({ meta_window: { get_wm_class: () => name } });
const aCard = (kind, uuid = 'glass-widgets@liquid-glass') => ({ _delegate: { kind, metadata: { uuid } } });
const MINISTRY = aWindow('Ministry-of-truth');
const bench = (owner, motion) => {
    const env = fakeClock(), sway = new Sway(env.ticker, () => env.now, motion);
    return { env, sway, glass: fakeGlass(owner) };
};
function rest(env) {
    let frames = 0;
    while (env.ticker.busy) { env.tick(); check(++frames < 150, 'still moving after 2.5 s'); }
}

test('a sway is visible, stays under 9 px and returns to rest within a second or so', () => {
    const { env, sway, glass } = bench();
    sway.kick(glass.actor, { bendY: 400 });
    rest(env);
    check(glass.resets === 1 && !env.running, 'not reset to rest');
    const peak = Math.max(...glass.sets.map(v => Math.abs(v.sway_by)));
    check(peak > 2 && peak < 9, 'bend ' + peak);
});

test('what opens and lands bends the glass by 2 to 5 px', () => {
    for (const speed of [40, 70, 90, 110]) {
        const { env, sway, glass } = bench();
        sway.kick(glass.actor, { bendY: speed });
        rest(env);
        const peak = Math.max(...glass.sets.map(v => Math.abs(v.sway_by)));
        check(peak > 1.5 && peak < 5, `${speed} px/s bends ${peak} px`);
    }
});

test('no glass, no sway, no frames', () => {
    const env = fakeClock(), sway = new Sway(env.ticker);
    sway.kick({ get_parent: () => null }, { bendY: 50 });
    sway.ripple({ get_parent: () => null, ...MINISTRY }, 'press', 1, 1);
    check(env.made === 0, 'a timeline for nothing');
});

test('disabling resets every swaying surface', () => {
    const { env, sway, glass } = bench(MINISTRY);
    sway.kick(glass.actor, { bendY: 50 });
    sway.ripple(glass.actor, 'press', 150, 250);
    env.tick();
    sway.disable();
    check(glass.resets === 1 && !env.running, 'left bent');
});

test('no motion, no sway and no ripple: the same rule as everything else that moves', () => {
    let motion = false;
    const { env, sway, glass } = bench(MINISTRY, () => motion);
    sway.kick(glass.actor, { bendY: 50 });
    for (const how of ['enter', 'press', 'send']) sway.ripple(glass.actor, how, 150, 250);
    check(env.made === 0, 'moved with motion off');
    motion = true;
    sway.ripple(glass.actor, 'enter', 150, 250);
    check(env.made === 1, 'no ripple with motion on');
    sway.disable();
});

// ---- water ------------------------------------------------------------------------------------
test('only the Ministry of Truth is water: nothing else ever ripples', () => {
    const others = { 'a menu, the dock, a dialog': {}, 'another window': aWindow('Nemo'), 'a window without a name': aWindow(null),
                     'the clock card': aCard('clock'), 'the LocalSend card': aCard('localsend'), 'a desklet of someone else': aCard('ai', 'x@y'),
                     'an applet': { _delegate: { kind: 'ai' } } };
    for (const [what, owner] of Object.entries(others)) {
        const { env, sway, glass } = bench(owner);
        for (const how of ['enter', 'press', 'send']) sway.ripple(glass.actor, how, 150, 250);
        check(env.made === 0, what + ' answers a touch');
    }
    for (const owner of [MINISTRY, aCard('ai')]) {
        const { env, sway, glass } = bench(owner);
        sway.ripple(glass.actor, 'press', 150, 260);
        rest(env);
        check(glass.rings() === 1 && glass.resets === 1, 'the Ministry of Truth does not');
        const [first] = glass.sets;
        check(first.sway_w0x === 50 && first.sway_w0y === 60, 'from where it was touched, in glass coordinates');
    }
});

test('a bend never carries a ripple, whatever a caller asks for', () => {
    for (const owner of [{}, MINISTRY]) {
        const { env, sway, glass } = bench(owner);
        sway.kick(glass.actor, { x: 150, y: 250, amplitude: 9, rings: [[0, 9]], bendY: 50 });
        rest(env);
        check(glass.sets.length > 0 && glass.rings() === 0, 'rings: ' + glass.rings());
    }
    // and nobody writes the uniforms of the ripples past sway.js
    const dir = ROOT + '/extensions/mac-dock-fx@liquid-glass/';
    for (const file of ['dock', 'topbar', 'menus', 'extension']) {
        const text = imports.byteArray.toString(GLib.file_get_contents(dir + file + '.js')[1]);
        check(!/amplitude|set_sway|sway_w|\.hover\(/.test(text), file + '.js asks for a ripple');
    }
});

test('one ripple and a push inwards per visit, a stronger one per press', () => {
    const { env, sway, glass } = bench(MINISTRY);
    sway.ripple(glass.actor, 'enter', 102, 400);         // GTK tells one visit twice, the field after the window
    env.tick();
    sway.ripple(glass.actor, 'enter', 110, 400);
    env.tick();
    check(glass.rings() === 1 && glass.strongest() === 6, 'rings on the way in: ' + glass.rings());
    check(glass.sets[1].sway_bx > 0 && glass.sets[1].sway_by === 0, 'pushed away from the left edge');
    sway.ripple(glass.actor, 'press', 250, 300);
    env.tick();
    check(glass.rings() === 2 && glass.strongest() === 9, 'the press adds its own');
    rest(env);
    check(glass.resets === 1 && !env.running, 'not back to exactly zero');
    sway.ripple(glass.actor, 'enter', 102, 400);
    check(env.ticker.busy, 'the next visit counts again');
    sway.disable();
});

test('many quick presses: the newest always shows, and the water comes to rest', () => {
    const { env, sway, glass } = bench(MINISTRY);
    for (let i = 0; i < 12; i++) {
        sway.ripple(glass.actor, 'press', 110 + i, 300);
        env.tick();
        const v = glass.sets[glass.sets.length - 1];
        check([v.sway_w0x, v.sway_w1x].includes(10 + i), `press ${i} is lost`);
        for (let n = 0; n < 5; n++) env.tick();
    }
    rest(env);
    check(glass.resets === 1, 'not back to exactly zero');
});

test('a question is a drop: two rings from one point, the second one later and softer', () => {
    const { env, sway, glass } = bench(MINISTRY);
    sway.ripple(glass.actor, 'send', 2000, 300);         // a point outside is brought to the edge
    let first = 0, second = 0, time = 0;
    while (env.ticker.busy) {
        env.tick();
        time += 1 / 60;
        const v = glass.sets[glass.sets.length - 1];
        if (!first && v.sway_w0a > 0) first = time;
        if (!second && v.sway_w1a > 0) second = time;
        check(v.sway_w0t >= 0 && v.sway_w1t >= 0, 'a negative age reaches the shader');
        check(v.sway_w0a === 0 || v.sway_w0x === 300, 'outside of the glass: ' + v.sway_w0x);
    }
    near(second - first, 0.17, 0.02, 'the second ring');
    check(glass.strongest() === 12, 'the drop is the strongest touch');
    // while another ripple runs, the second ring stays away instead of cutting it
    const b = bench(MINISTRY);
    b.sway.ripple(b.glass.actor, 'press', 250, 300);
    b.env.tick();
    b.sway.ripple(b.glass.actor, 'send', 150, 300);
    b.env.tick();
    const v = b.glass.sets[b.glass.sets.length - 1];
    check(v.sway_w0a === 9 && v.sway_w1a === 12, `${v.sway_w0a} and ${v.sway_w1a}`);
    b.sway.disable();
});

test('what the app says reaches its own window, also under another one, and no other', () => {
    const text = imports.byteArray.toString(GLib.file_get_contents(ROOT + '/extensions/mac-dock-fx@liquid-glass/extension.js')[1]);
    const code = text.slice(text.indexOf('// The windows of the Ministry of Truth'), text.indexOf('// The glass of a dialog'));
    let heard = null;
    const touched = [], logged = [];
    const win = (name, x, y, visible = true) => ({ visible, name, get_parent: () => null,
        meta_window: { get_wm_class: () => name, get_frame_rect: () => ({ x, y, width: 760, height: 200 }) } });
    const bar = win('Ministry-of-truth', 303, 56), hidden = win('Ministry-of-truth', 303, 56, false), nemo = win('Nemo', 300, 50);
    const Gio = { DBusSignalFlags: { NONE: 0 }, DBus: { session: { signal_subscribe: (...a) => { heard = a[6]; return 1; } } } };
    new Function('Gio', 'global', 'sway', 'isWater', `let glassSignalId = 0; ${code}; watchMinistry();`)(Gio, {
        get_pointer: () => [400, 100, 0], get_window_actors: () => [bar, nemo, hidden], logError: e => logged.push(e),
    }, { ripple: (...a) => touched.push(a) }, imports.sway.isWater);
    const say = (name, args) => heard(null, ':1.2', '/p', 'i', name, { deep_unpack: () => args });
    say('PointerEntered');
    say('Touched', ['send', 500, 120]);
    say('Touched', ['press', 10, 10]);
    say('SomethingNew', [1]);
    check(touched.length === 2 && touched.every(t => t[0] === bar), 'touches: ' + touched.length);
    check(touched[0].slice(1).join() === 'enter,400,100' && touched[1].slice(1).join() === 'send,500,120', 'where: ' + touched.join(' '));
    check(logged.length === 0, logged.join());
});

test('an unknown kind of touch is ignored', () => {
    const { env, sway, glass } = bench(MINISTRY);
    sway.ripple(glass.actor, 'kiss', 150, 250);
    check(env.made === 0, 'something moved');
});

// ---- window previews --------------------------------------------------------------------------
function previewBench() {
    const env = fakeClock();
    let ms = 0;
    class PopupMenu {
        open() { this.isOpen = true; this.actor.shown = true; }
        close() { this.isOpen = false; this.actor.shown = false; }
        _calculatePosition() { return [100, 400]; }
        setMaxHeight() {}
    }
    class Item { setActive() {} activate() {} }
    class Section {}
    const PM = { PopupMenu, PopupBaseMenuItem: Item, PopupMenuSection: Section };
    const source = imports.byteArray.toString(GLib.file_get_contents(ROOT + '/extensions/mac-dock-fx@liquid-glass/menus.js')[1]);
    const Main = { wm: { desktop_effects_menus: true }, layoutManager: {} };
    const { Menus } = new Function('imports', 'require', 'global', source + '; return { Menus };')(
        { gi: { Clutter: {}, Meta: {}, St: {}, GLib: { get_monotonic_time: () => ms * 1000 } },
          ui: { main: Main, popupMenu: PM }, mainloop: {} },
        () => imports.spring, globalThis.global);
    const kicks = [];
    const menus = new Menus(env.ticker, { kick: (actor, how) => kicks.push(how) }, { topBar: null, dockTop: () => null });
    menus.enable();
    class AppThumbnailHoverMenu extends PopupMenu {}
    const actor = () => {
        const a = { opacity: 255, scale: 1, pivot: null, handlers: new Map(), n: 0 };
        Object.assign(a, {
            set_scale: s => { a.scale = s; }, set_pivot_point: (x, y) => { a.pivot = [x, y]; },
            get_size: () => [200, 150], remove_transition: () => {},
            connect: (_, f) => { a.handlers.set(++a.n, f); return a.n; },
            disconnect: id => { check(a.handlers.delete(id), 'unknown id'); },
            destroy: () => { for (const f of [...a.handlers.values()]) f(); },
        });
        return a;
    };
    const make = (Class = AppThumbnailHoverMenu) => Object.assign(new Class(), {
        actor: actor(), animating: false, isOpen: false,
        sourceActor: { get_transformed_position: () => [130, 700], get_transformed_size: () => [50, 50] },
    });
    const run = seconds => { for (let i = 0; i < Math.round(seconds * 60); i++) { ms += 1000 / 60; env.tick(); } };
    return { env, menus, make, run, Main, wait: t => { ms += t; }, PopupMenu, kicks };
}
const plain = m => m.actor.opacity === 255 && m.actor.scale === 1;

test('the first preview fades and grows out of its icon in 140 ms', () => {
    const b = previewBench(), a = b.make();
    a.open();
    check(a.actor.opacity === 0 && a.actor.scale === 0.96, 'starts hidden and small');
    near(a.actor.pivot[0], (155 - 100) / 200, 1e-9, 'pivot over the icon');
    check(a.actor.pivot[1] === 1, 'from below');
    b.run(0.07);
    check(a.actor.opacity > 0 && a.actor.opacity < 255 && a.actor.scale > 0.96 && a.actor.scale < 1, 'on the way');
    b.run(0.1);
    check(plain(a) && !b.env.running && a.actor.handlers.size === 0, 'not at rest');
    b.menus.disable();
});

test('from one preview straight to the next is instant', () => {
    const b = previewBench(), a = b.make(), c = b.make(), d = b.make();
    a.open(); b.run(0.3);
    c.open();                       // the neighbour, before the first one is gone
    check(plain(c) && !b.env.running, 'beside an open one');
    a.close(); c.close(); b.wait(100);
    d.open();
    check(plain(d), '100 ms after the last one closed');
    d.close(); b.wait(200);
    a.open();
    check(a.actor.opacity === 0, 'after a pause it animates again');
    b.menus.disable();
    check(plain(a) && !b.env.running, 'disable leaves it half way');
});

test('a preview closed or destroyed half way is left whole, other menus are not touched', () => {
    const b = previewBench(), a = b.make();
    a.open(); b.run(0.05); a.close();
    check(plain(a) && !b.env.running && a.actor.handlers.size === 0, 'closed half way');
    b.wait(500);
    const c = b.make();
    c.open(); b.run(0.05); c.actor.destroy();
    check(!b.env.running, 'still ticking after destroy');
    const other = b.make(class OtherMenu extends b.PopupMenu {});
    b.wait(500);
    other.open();
    check(plain(other) && !b.env.running, 'another menu animates');
    b.Main.wm.desktop_effects_menus = false;
    b.wait(500);
    const d = b.make();
    d.open();
    check(plain(d) && !b.env.running, 'animations switched off');
    b.menus.disable();
});

test('a menu opens with one bend away from its button, and pointing at it moves no glass', () => {
    const b = previewBench();
    for (const [y, way] of [[700, -1], [10, 1]]) {      // its button in the dock, or in the bar
        const menu = b.make(class OtherMenu extends b.PopupMenu {});
        menu._getMenuItems = () => [];
        menu.sourceActor.get_transformed_position = () => [130, y];
        menu.animating = true;
        b.kicks.length = 0;
        menu.open();
        check(JSON.stringify(b.kicks) === JSON.stringify([{ bendY: 110 * way, hang: [0, way] }]), JSON.stringify(b.kicks));
        check(menu.actor.handlers.size === 1, 'it listens to more than its end: ' + menu.actor.handlers.size);
        b.run(1);
        check(plain(menu) && !b.env.running && b.kicks.length === 1, 'not at rest');
    }
    b.menus.disable();
});

// ---- menus closing ----------------------------------------------------------------------------
function closeBench() {
    const b = previewBench();
    const menu = b.make(class OtherMenu extends b.PopupMenu {});
    menu._getMenuItems = () => [];
    menu.close();
    const shut = () => { menu.open(); menu.animating = false; menu.animating = true; menu.close(); };
    return { ...b, menu, shut };
}

test('a menu draws back on the frame clock, and late frames do not skip it', () => {
    const b = closeBench();
    b.shut();
    check(b.env.running && b.menu.actor.scale === 1, 'starts full size');
    let last = 1, frames = 0;
    while (b.env.running) {
        b.env.tick(0.1);
        check(b.menu.actor.scale <= last && last - b.menu.actor.scale < 0.02, 'jumped to ' + b.menu.actor.scale);
        last = b.menu.actor.scale;
        check(++frames < 20, 'never ends');
    }
    check(frames >= 5, 'only ' + frames + ' frames');
    near(b.menu.actor.scale, 0.96, 1e-9, 'where the fade leaves it');
    check(b.menu.actor.handlers.size === 0, 'still connected');
    b.menus.disable();
});

test('opened again, disabled or destroyed during the close, no menu is left scaled', () => {
    let b = closeBench();
    b.shut();
    b.run(0.07);
    b.menu.animating = false;
    b.menu.open();
    check(b.menu.actor.scale === 1 && !b.env.running, 'opened again: ' + b.menu.actor.scale);
    b.menus.disable();
    b = closeBench();
    b.shut();
    b.run(0.07);
    b.menus.disable();
    check(b.menu.actor.scale === 1 && !b.env.running && b.menu.actor.handlers.size === 0, 'disabled half way');
    b = closeBench();
    b.shut();
    b.run(0.07);
    b.menu.actor.destroy();
    check(!b.env.running, 'still ticking after destroy');
    b.menus.disable();
});

print(`${count - failed}/${count} passed`);
System.exit(failed ? 1 : 0);
