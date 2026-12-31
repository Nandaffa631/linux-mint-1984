// The widget cards without a shell: visibility, motion and touch. Run: cjs tests/desklet.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
imports.searchPath.unshift(ROOT + '/desklets/glass-widgets@liquid-glass');
const Cards = imports.cards, E = imports.glassEye;

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }
const rect = (x, y, width, height) => ({ x, y, width, height });

test('a card is covered only when windows hide all of it', () => {
    let card = rect(100, 100, 260, 120);
    check(!Cards.covered(card, []), 'no window');
    check(Cards.covered(card, [rect(0, 0, 1366, 768)]), 'maximised window');
    check(!Cards.covered(card, [rect(0, 0, 230, 768)]), 'half of it shows');
    check(Cards.covered(card, [rect(0, 0, 230, 768), rect(230, 0, 683, 768)]), 'two tiles side by side');
    check(!Cards.covered(card, [rect(0, 0, 230, 768), rect(231, 0, 683, 768)]), 'a 1 px gap shows');
    check(!Cards.covered(card, [rect(120, 120, 100, 50)]), 'window inside the card');
    check(Cards.covered(card, [rect(0, 0, 400, 160), rect(0, 160, 400, 100)]), 'stacked windows');
    check(!Cards.covered(card, [rect(500, 500, 100, 100)]), 'window elsewhere');
});

function motion() {
    let env = { t: 0, on: false, s: 1, a: 0, peak: 0, low: 1 };
    env.m = new Cards.Motion(E.Spring, {
        frames: on => { env.on = on; },
        apply: (s, a) => { env.s = s; env.a = a; env.peak = Math.max(env.peak, Math.abs(a)); env.low = Math.min(env.low, s); },  // a: sideways px
        now: () => env.t,
    });
    env.run = secs => { for (let end = env.t + secs; env.t < end && env.on;) { env.t += 1 / 60; env.m.frame(); } };
    return env;
}

test('press shrinks to .97, release settles back to exactly flat and stops', () => {
    let env = motion();
    env.m.press(true); env.run(1);
    check(env.s === 0.97 && !env.on, `pressed ${env.s} running ${env.on}`);
    env.m.press(false); env.run(1);
    check(env.s === 1 && env.a === 0 && !env.on, `released ${env.s}`);
});

test('hover lifts a little; leaving drops press and lift', () => {
    let env = motion();
    env.m.hover(true); env.run(1);
    check(env.s === Cards.LIFT, 'lift ' + env.s);
    env.m.press(true); env.run(1);
    env.m.hover(false); env.run(1);
    check(env.s === 1 && !env.on, 'left ' + env.s);
});

test('a drop sways a few pixels, carrying on the way it was going, and is still within 1.5 s', () => {
    for (let [vx, sign] of [[900, 1], [-900, -1], [0, 1], [5000, 1]]) {
        let env = motion(), first = 0;
        env.m.sway(vx);
        env.t += 1 / 60; env.m.frame(); first = env.a;
        env.run(1.5);
        check(Math.sign(first) === sign, `vx ${vx}: leans ${first}`);
        check(env.peak > 3 && env.peak < 10, 'peak ' + env.peak);
        check(!env.on && env.a === 0 && env.s === 1, `still moving: ${env.a}`);
    }
});

test('reset is flat at once', () => {
    let env = motion();
    env.m.press(true); env.m.sway(500);
    env.t += 0.05; env.m.frame();
    env.m.reset();
    check(env.s === 1 && env.a === 0 && !env.on, 'reset');
});

test('nothing runs until something happens', () => {
    let env = motion();
    check(!env.on, 'running at birth');
});

test('cards move below the bar together, and only as far as needed', () => {
    check(Cards.topShift([40, 168, 40, 264], 58) === 18, 'by what the highest is missing');
    check(Cards.topShift([58, 200], 58) === 0 && Cards.topShift([300], 58) === 0, 'already clear');
    check(Cards.topShift([], 58) === 0, 'no cards');
});

test('a card tells the glass where the pointer goes in and presses, once each', () => {
    const file = ROOT + '/desklets/glass-widgets@liquid-glass/desklet.js';
    const source = imports.byteArray.toString(GLib.file_get_contents(file)[1]);
    const Clutter = {
        EventType: { BUTTON_PRESS: 1, BUTTON_RELEASE: 2 }, EVENT_PROPAGATE: false,
        Timeline: class { set_repeat_count() {} connect() {} start() {} stop() {} },
    };
    const shell = { gi: { GLib, Clutter, St: {}, Gio: {}, CinnamonDesktop: {} }, misc: { util: {} },
                    ui: { desklet: { Desklet: class {} }, main: {}, settings: {} } };
    const touched = [], desktop = { get_pointer: () => [70, 80, 0], lgRipple: (...a) => touched.push(a.slice(0, 4)) };
    const GlassWidgets = new Function('imports', 'require', 'global', source + '; return GlassWidgets;')(
        shell, name => name === './cards' ? Cards : name === './glassEye' ? E : {}, desktop);
    const handlers = {}, card = Object.create(GlassWidgets.prototype);
    card.actor = { hover: false, connect: (name, fn) => { handlers[name] = fn; }, set_pivot_point() {}, set_scale() {} };
    card.setupMotion();
    const hover = on => { card.actor.hover = on; handlers['notify::hover'](); };
    const button = (type, n = 1) => handlers['captured-event'](card.actor, { type: () => type, get_button: () => n });
    hover(true);
    check(button(1) === false && button(2) === false, 'the click goes on to the card');
    button(1, 3);                                   // the right button opens the menu
    hover(false);
    check(touched.map(t => t[1]).join() === 'enter,press', touched.map(t => t[1]).join());
    check(touched.every(t => t[0] === card.actor && t[2] === 70 && t[3] === 80), 'at the pointer');
    delete desktop.lgRipple;                         // Mac Dock FX is switched off
    hover(true);
    button(1);
    check(touched.length === 2, 'and nothing breaks without it');
});

print(`${count - failed}/${count} passed`);
if (failed) System.exit(1);
