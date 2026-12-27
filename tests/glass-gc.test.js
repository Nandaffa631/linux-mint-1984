#!/usr/bin/cjs
// When the patched Blur Cinnamon collects garbage, on a fake clock, idle monitor and gc; and the
// tooltips the dock hides as it leaves.
//   cjs tests/glass-gc.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const EXT = GLib.build_filenamev([GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null), '..', 'extensions']);
const read = f => imports.byteArray.toString(GLib.file_get_contents(`${EXT}/${f}`)[1]);
const MB = 1048576;

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}

function World() {
    const w = {now: 0, lastInput: 0, busy: false, gcs: [], looks: [], timers: new Map(), gcMs: 84};
    let ids = 0;
    const fakeGLib = {PRIORITY_LOW: 300, SOURCE_REMOVE: false,
        get_monotonic_time: () => w.now * 1000,
        timeout_add: (_, ms, f) => { w.timers.set(++ids, {at: w.now + ms, ms, f}); return ids; },
        source_remove: id => { if (!w.timers.delete(id)) throw new Error('unknown source'); }};
    w.GLib = fakeGLib;
    const GrabOp = {NONE: 0, MOVING: 1, RESIZING_SE: 24577, KEYBOARD_RESIZING_UNKNOWN: 769};
    Object.assign(w, {GrabOp, grab: GrabOp.NONE, windows: [], handlers: new Map()});
    const fakeImports = {gi: {GLib: fakeGLib, Cogl: {}, Meta: {GrabOp, IdleMonitor: {get_core: () => ({get_idletime: () => w.now - w.lastInput})}}},
        system: {gc: () => { w.gcs.push(w.now); w.now += w.gcMs; }}};
    w.stage = {kids: [], get_children() { return this.kids; }};
    const global = w.global = {lgBusy: () => w.busy, get_window_actors: () => w.windows, stage: w.stage,
        display: {get_grab_op: () => w.grab,
            connect: (name, f) => { w.handlers.set(++ids, {name, f}); return ids; },
            disconnect: id => { if (!w.handlers.delete(id)) throw new Error('unknown handler'); }}};
    w.window = (width, height) => {
        const win = {width, height, get_size() { return [this.width, this.height]; }};
        w.windows.push(win);
        return win;
    };
    w.endGrab = op => { w.grab = GrabOp.NONE; for (const h of w.handlers.values()) if (h.name === 'grab-op-end') h.f({}, {}, {}, op); };
    const U = w.U = new Function('imports', 'global', 'logError', read('blur-cinnamon-patched/6.0/utils.js') +
        '\nreturn {extendOffscreenViewport, cancelFramebufferGC};')(fakeImports, global, e => { throw e; });
    w.system = fakeImports.system;
    w.actor = (effects = 1) => {
        const actor = {effects, get_effects() { return Array(this.effects).fill({}); }, get_stage: () => null,
            get_children: () => []};
        w.stage.kids.push(actor);
        return actor;
    };
    // one paint of a glass surface that reaches past the screen
    w.paint = (actor, width, height) => U.extendOffscreenViewport({get_framebuffer: () =>
        ({get_width: () => width, get_height: () => height, get_viewport4fv: () => [0, 0, width, height]})}, actor);
    w.run = (ms, each) => {
        const end = w.now + ms;
        for (;;) {
            let next = null;
            for (const [id, t] of w.timers) if (!next || t.at < next[1].at) next = [id, t];
            const step = each ? Math.min(end, w.now + 16) : end;
            if (next && next[1].at <= step) {
                w.timers.delete(next[0]); w.now = Math.max(w.now, next[1].at); w.looks.push(w.now);
                ok(!next[1].f(), 'a source repeats');
            } else {
                w.now = Math.max(w.now, step);
                if (w.now >= end) return;
            }
            if (each) each();
        }
    };
    w.now = 10000; w.lastInput = 10000;
    return w;
}
const gaps = l => l.slice(1).map((t, i) => t - l[i]);
let w, a;

// little pinned: not while the user is at it, then once, after 4 s without input
w = World(); a = w.actor();
w.paint(a, 800, 128);
ok(w.global.lgGC.pinnedMB === 800 * 128 * 4 / MB && w.global.lgGC.count === 0, 'what one texture pins');
for (let i = 0; i < 20; i++) { w.run(1000); w.lastInput = w.now; }
ok(w.gcs.length === 0, `collected while there was input (${w.gcs.length})`);
ok(Math.min(...gaps(w.looks)) >= 2000, `looked ${Math.min(...gaps(w.looks))} ms after the look before`);
let left = w.lastInput;
w.run(20000);
ok(w.gcs.length === 1 && w.gcs[0] - left >= 4000 && w.gcs[0] - left <= 6000, `once, ${w.gcs[0] - left} ms after the last input`);
const g = w.global.lgGC;
ok(g.count === 1 && g.lastMs === 84 && g.at === w.gcs[0] + 84 && g.pinnedMB === 0, 'the record: ' + JSON.stringify(g));
ok(w.timers.size === 0, 'nothing is left waiting');
const looks = w.looks.length; w.run(60000);
ok(w.looks.length === looks, 'no polling with nothing pending');

// the same texture again pins nothing, not even after the collection
for (let i = 0; i < 600; i++) w.paint(a, 800, 128);
ok(w.timers.size === 0 && w.global.lgGC.pinnedMB === 0, 'repaints after a collection ask for nothing');
w.paint(a, 832, 128);
ok(w.global.lgGC.pinnedMB === 832 * 128 * 4 / MB, 'a new size counts');
w.paint(a, 800, 128);
ok(w.global.lgGC.pinnedMB === (832 + 800) * 128 * 4 / MB, 'and going back is a new texture again');

// the size stays with the actor: a WeakMap would lose it with the actor's JS wrapper
ok(a._lgGcSize === '800x128x1', 'kept on the actor: ' + a._lgGcSize);

// springs: no collection while they run, even without input
w = World(); w.busy = true; w.paint(w.actor(), 800, 128);
w.run(30000);
ok(w.gcs.length === 0, 'collected while the springs ran');
w.busy = false; w.run(2000);
ok(w.gcs.length === 1, 'and soon after they rest');

// several effects on one actor, each with a texture: all are counted, repaints are not
w = World(); a = w.actor(3);
for (let i = 0; i < 100; i++) for (let e = 0; e < 3; e++) w.paint(a, 800, 128);
ok(w.global.lgGC.pinnedMB === 3 * 800 * 128 * 4 / MB, `three effects, one size: ${w.global.lgGC.pinnedMB}`);
// a surface going back and forth between sizes makes new textures for every effect, every time
w = World(); a = w.actor(5);
for (const width of [800, 832, 800, 832]) for (let e = 0; e < 5; e++) w.paint(a, width, 128);
ok(w.global.lgGC.pinnedMB === 5 * 2 * (800 + 832) * 128 * 4 / MB, `five effects, A B A B: ${w.global.lgGC.pinnedMB}`);

// from 48 MB: as soon as the springs rest and input pauses
w = World(); w.busy = true;
for (let i = 0; i < 16; i++) w.paint(w.actor(), 1024, 768);   // 3 MB each
ok(w.global.lgGC.pinnedMB === 48, 'at 48 MB');
w.run(10000, () => { w.lastInput = w.now; });
ok(w.gcs.length === 0, 'not in motion');
w.busy = false; let rest = w.now; w.lastInput = w.now;
w.run(5000);
ok(w.gcs.length === 1 && w.gcs[0] - rest >= 500 && w.gcs[0] - rest <= 2000, `at rest, input stopped: after ${w.gcs[0] - rest} ms`);
// steady input puts it off for a few looks only, every time
w = World();
for (let round = 1; round <= 2; round++) {
    for (let i = 0; i < 16; i++) w.paint(w.actor(), 1024, 768);
    rest = w.now; w.looks.length = 0;
    w.run(20000, () => { w.lastInput = w.now; });
    ok(w.gcs.length === round && w.looks.length === 5 && w.gcs[round - 1] - rest <= 9100,
       `steady input, round ${round}: ${w.looks.length} looks, ${w.gcs[round - 1] - rest} ms`);
}

// crossing 48 MB while waiting for quiet
w = World(); w.paint(w.actor(), 1024, 768);
w.run(1500, () => { w.lastInput = w.now; });
for (let i = 0; i < 20; i++) w.paint(w.actor(), 1024, 768);
w.run(12000, () => { w.lastInput = w.now; });
ok(w.gcs.length === 1, 'the pending wait notices the growth');

// Rounded Corners' own collector as installed, in one world with ours: 1 s after the last fetch, or
// at once when 3 s have passed since the first one
function corners(world) {
    let id = 0, since = 0, forced = false;
    return () => {
        const now = world.now;
        if (!since) since = now;
        if (id) {
            if (forced) return;
            world.GLib.source_remove(id);
        }
        forced = now - since >= 3000;
        id = world.GLib.timeout_add(300, forced ? 0 : 1000, () => { id = 0; since = 0; forced = false; world.system.gc(); return false; });
    };
}
const pair = (width, height) => 4 * (width * height + (width + 50) * (height + 50));
const typing = w => () => { if (w.now - w.lastInput >= 1500) w.lastInput = w.now; };

// what they ask for waits like our own, and counts what the windows can have pinned
w = World(); w.busy = true; let ask = corners(w); let win = w.window(900, 600);
ask(); w.run(1500, typing(w));
ok(w.gcs.length === 0 && w.global.lgGC.pinnedMB === pair(900, 600) / MB, `their request: ${w.gcs.length}`);
w.paint(w.actor(), 800, 128);
ok(w.global.lgGC.pinnedMB === (pair(900, 600) + 800 * 128 * 4) / MB && w.timers.size === 1, 'one count and one wait for both');
w.busy = false; w.lastInput = w.now; left = w.now;
w.run(20000);
ok(w.gcs.length === 1 && w.gcs[0] - left >= 4000, `one collection, in quiet: ${w.gcs}`);
ok(w.global.lgGC.count === 1 && w.global.lgGC.pinnedMB === 0, 'and the measuring script sees it');

// a window at the edge that only repaints: at most one collection in 120 s, with and without input
for (const input of [false, true]) {
    w = World(); ask = corners(w); w.window(900, 600);
    for (let i = 0; i < 3600; i++) { ask(); w.run(33, input ? typing(w) : undefined); }
    w.run(20000);
    ok(w.gcs.length === 1 && w.timers.size === 0, `repaints, input ${input}: ${w.gcs.length} collections`);
}
// scrolling in bursts, and workspace switches with the same windows
w = World(); ask = corners(w); w.window(900, 600); w.window(640, 480);
for (let i = 0; i < 12; i++) { ask(); w.busy = true; w.run(300); w.busy = false; w.run(9700, i % 2 ? typing(w) : undefined); }
ok(w.gcs.length === 1, `12 workspace switches: ${w.gcs.length} collections`);
ask(); w.run(1100);
ok(w.timers.size === 0 && w.global.lgGC.pinnedMB === 0, 'nothing new: nothing counted, no timer');
win = w.window(400, 300); ask(); w.run(1100, typing(w));
ok(w.global.lgGC.pinnedMB === pair(400, 300) / MB, 'a new window alone is counted');
w.run(20000);
win.width = 420; ask(); w.run(1100, typing(w));
ok(w.global.lgGC.pinnedMB === pair(420, 300) / MB, 'and one that changed size');

// a resize, against a ledger of what is really pinned: never more than without our wrapper
function resize(wrapped, seconds, rate, width, height, grabOp) {
    const w = World(), ask = corners(w), win = w.window(width, height);
    if (!wrapped) w.U.cancelFramebufferGC();
    let held = 0, peak = 0, seen = 0, freed = null;
    const account = () => {
        typing(w)();
        if (w.gcs.length > seen) { seen = w.gcs.length; held = 0; }
    };
    w.grab = w.GrabOp[grabOp];
    for (let i = 0; i < seconds * rate; i++) {
        win.width = width + i % 200;
        held += pair(win.width, height);
        peak = Math.max(peak, held);
        ask();
        w.run(1000 / rate, account);
    }
    const release = w.now;
    w.endGrab(w.GrabOp[grabOp]);
    w.run(10000, () => { account(); if (freed === null && held === 0) freed = w.now - release; });
    return {peak: peak / MB, held: held / MB, freed};
}
for (const [seconds, rate, width, height, op] of [[3, 30, 900, 600, 'RESIZING_SE'], [6, 60, 1200, 700, 'RESIZING_SE'],
    [15, 30, 900, 600, 'RESIZING_SE'], [2, 30, 900, 600, 'KEYBOARD_RESIZING_UNKNOWN']]) {
    const old = resize(false, seconds, rate, width, height, op), now = resize(true, seconds, rate, width, height, op);
    ok(now.peak <= old.peak, `${seconds} s ${op}: peak ${now.peak} MB, before ${old.peak} MB`);
    ok(now.held === 0 && now.freed !== null && now.freed <= 1200, `${seconds} s ${op}: ${now.held} MB held, freed after ${now.freed} ms`);
}
// only a resize does that, and only for the request that follows it
for (const [op, after, forced] of [['MOVING', 500, false], ['RESIZING_SE', 500, true], ['RESIZING_SE', 60000, false]]) {
    w = World(); w.busy = true; w.window(900, 600);
    w.endGrab(w.GrabOp[op]); w.run(after); w.system.gc(); w.run(0);
    ok(w.gcs.length === (forced ? 1 : 0), `request ${after} ms after ${op}: ${w.gcs.length} collections`);
    w.system.gc(); w.run(0);
    ok(w.gcs.length === (forced ? 1 : 0), 'the resize is used up');
}
// Looking Glass is served at once
w = World();
new Function('system', 'system.gc();\n//# sourceURL=/usr/share/cinnamon/js/ui/lookingGlass.js')(w.system);
ok(w.gcs.length === 1 && w.timers.size === 0, 'the collect button of Looking Glass');
// disabling puts the original back, and a reload without it does not wrap the wrapper
w = World(); const wrapper = w.system.gc, original = wrapper.lgOriginal;
ok(typeof original === 'function' && wrapper !== original, 'wrapped');
w.U.cancelFramebufferGC();
ok(w.system.gc === original, 'the original is back');
ok(w.handlers.size === 0, 'the grab signal is disconnected');
w.system.gc();
ok(w.gcs.length === 1 && w.timers.size === 0, 'and collects at once again');

// from 256 MB: at once, springs and input or not, and only once
w = World(); w.busy = true;
for (let i = 0; i < 85; i++) w.paint(w.actor(), 1024, 768);
ok(w.timers.size === 1 && [...w.timers.values()][0].ms === 1000, 'below 256 MB nothing is forced');
for (let i = 0; i < 10; i++) w.paint(w.actor(), 1024, 768);
ok(w.timers.size === 1 && [...w.timers.values()][0].ms === 0, 'from 256 MB one source, due now');
ok(w.gcs.length === 0, 'but never inside a paint');
w.run(0);
ok(w.gcs.length === 1 && w.timers.size === 0, 'collected while busy');

// an actor inside the stage is not fetched at all
w = World();
w.U.extendOffscreenViewport({get_framebuffer: () => { throw new Error('fetched'); }},
    {get_stage: () => ({width: 1366, height: 768}), get_paint_box: () => [true, {x1: 0, y1: 0, x2: 100, y2: 100}]});
ok(w.timers.size === 0 && !('lgGC' in w.global), 'nothing pinned inside the stage');

// after a cancel the window sizes are forgotten
w = World(); w.window(900, 600); w.system.gc(); w.run(20000);
w.system.gc();
ok(w.timers.size === 0, 'known window');
const again = w.system.gc;
w.U.cancelFramebufferGC();
again();
ok(w.global.lgGC.pinnedMB === 4 * (900 * 600 + 950 * 650) / MB, 'forgotten on cancel');

// disabling leaves nothing, and counting starts again
w = World(); a = w.actor(); w.paint(a, 800, 128);
const parent = w.actor(), child = w.actor();                  // a painted actor further down the stage
w.stage.kids.pop(); parent.get_children = () => [child];
w.paint(child, 800, 128);
w.U.cancelFramebufferGC();
ok(!('_lgGcSize' in a) && !('_lgGcSize' in child), 'the sizes are taken off the actors');
ok(w.timers.size === 0 && !('lgGC' in w.global), 'cancel drops the source and the record');
w.U.cancelFramebufferGC();
w.run(20000);
ok(w.gcs.length === 0, 'no collection after cancel');
w.paint(a, 800, 128);
ok(w.global.lgGC.pinnedMB === 800 * 128 * 4 / MB && w.global.lgGC.count === 0 && w.timers.size === 1, 'fresh after cancel');

// --- the dock hides tooltips, and only looks among the children of uiGroup ---
const src = read('centered-cinnamon-dock-patched.js');
const i = src.indexOf('\nfunction hidePanel('), body = src.slice(i, src.indexOf('\n}\n', i) + 3);
const actor = (name, visible = true) => ({name, visible, hidden: 0, hide() { this.hidden++; this.visible = false; }});
const kids = [actor('Tooltip'), actor('Tooltip', false), actor('panel'), actor(null), actor('Tooltip')];
const Main = {uiGroup: {get_children: () => kids}};
const untouchable = {get_children: () => { throw new Error('walked the stage'); }, toString: () => { throw new Error('walked the stage'); }};
let walked = false;
const hidePanel = new Function('Main', 'global', 'Clutter', `let isInEditMode = false, panelStates = {1: {isEnabled: true}};
    const hasActiveMenus = () => false, resetAllAppletZoom = () => {}, liquidGlassPop = () => {}, getPanelSetting = () => false,
          lgEase = () => {}, lgInCubic = () => {}, showPanel = () => {};
    ${body} return hidePanel;`)(Main, {stage: new Proxy(untouchable, {get: (t, k) => { walked = true; return t[k]; }})},
    {AnimationMode: {}});
hidePanel({panelId: 1, actor: {}});
ok(kids.map(k => k.hidden).join() === '1,0,0,0,1', 'visible tooltips hidden: ' + kids.map(k => k.hidden).join());
ok(!walked, 'the stage is not walked');

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
