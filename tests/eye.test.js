// The eye's brain and its host, without a shell. Run: cjs tests/eye.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
const EXT = ROOT + '/extensions/big-brother-eye@liquid-glass';
const DESK = ROOT + '/desklets/glass-widgets@liquid-glass';
imports.searchPath.unshift(EXT);
const E = imports.glassEye, Host = imports.eyeHost;

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }
function near(a, b, tol, what) { check(Math.abs(a - b) <= tol, `${what}: ${a} not within ${tol} of ${b}`); }
function read(path) { return new TextDecoder().decode(GLib.file_get_contents(path)[1]); }

// Park-Miller, so every run sees the same blinks.
function seeded(seed) { return () => (seed = seed * 16807 % 2147483647) / 2147483647; }

const FPS = 60;
const QUIET = { x: 900, y: 500, dx: 200, dy: 300, hovered: false, menuOpen: false, gaming: false, busy: false };

// Drive a brain frame by frame for `secs`, the pointer and states given by input(t). Returns the
// largest change between two frames of each pose value.
function drive(brain, secs, input, each) {
    let worst = {}, prev = null;
    for (let f = 0; f < secs * FPS; f++) {
        let t = 100 + f / FPS;
        let r = brain.step(Object.assign({ t }, QUIET, input(f / FPS)));
        let p = brain.pose;
        for (let [k, v] of Object.entries(p)) {
            if (typeof v !== 'number') continue;
            check(isFinite(v), 'not a number: ' + k);
            if (prev) worst[k] = Math.max(worst[k] || 0, Math.abs(v - prev[k]));
        }
        prev = Object.assign({}, p);
        if (each) each(f / FPS, r, p);
    }
    return worst;
}
const brain = (opts) => new E.EyeBrain(Object.assign({ random: seeded(7) }, opts));

test('both folders carry the same eye and host', () => {
    for (let f of ['glassEye.js', 'eyeHost.js']) check(read(EXT + '/' + f) === read(DESK + '/' + f), f + ' differs');
});

test('the modules load as Cinnamon loads them (strict mode)', () => {
    for (let f of ['glassEye.js', 'eyeHost.js']) new Function("'use strict';" + read(EXT + '/' + f))();
});

// Limits are per 60 fps frame. gaze runs -1..1, moods 0..1, the shake is in box units.
const LIMIT = { gx: 0.2, gy: 0.2, angry: 0.12, lazy: 0.12, happy: 0.12, pupil: 0.07, shakeX: 0.16, shakeY: 0.24 };
function smooth(worst, what) {
    for (let [k, max] of Object.entries(LIMIT)) check((worst[k] || 0) <= max, `${what}: ${k} jumps ${worst[k].toFixed(3)} (limit ${max})`);
}

test('no pose value jumps: pointer circling and flicking', () => {
    smooth(drive(brain(), 10, t => ({ x: 700 + 300 * Math.cos(t * 3), dx: 300 * Math.cos(t * 3), dy: 200 * Math.sin(t * 3) })), 'circle');
    smooth(drive(brain(), 10, t => ({ x: Math.floor(t) % 2 ? 0 : 1300, dx: Math.floor(t) % 2 ? -700 : 600 })), 'flick');
});

test('no pose value jumps: menu, hover, game and busy cut into one another', () => {
    smooth(drive(brain(), 40, t => ({
        menuOpen: (t > 1 && t < 1.15) || (t > 3 && t < 5),
        hovered: t > 0.9 && t < 3.2,
        gaming: t > 6 && t < 30,
        busy: (t > 4 && t < 4.4) || (t > 31 && t < 34),
    })), 'states');
});

test('looks towards the pointer in all four directions', () => {
    for (let [dx, dy, gx, gy] of [[-900, 0, -1, 0], [900, 0, 1, 0], [0, -900, 0, -1], [0, 900, 0, 1]]) {
        let b = brain();
        drive(b, 1.5, () => ({ x: 700 + dx, y: 400 + dy, dx, dy }));
        near(b.pose.gx, gx, 0.02, 'gx');
        near(b.pose.gy, gy, 0.02, 'gy');
    }
});

test('menu open turns angry, closing turns it back, exactly', () => {
    let b = brain();
    drive(b, 1.5, () => ({ menuOpen: true }));
    check(b.pose.angry === 1, 'angry ' + b.pose.angry);
    drive(b, 1.5, () => ({}));
    check(b.pose.angry === 0, 'still angry ' + b.pose.angry);
});

test('an open menu does not blink', () => {
    let closed = 0;
    drive(brain(), 60, () => ({ menuOpen: true }), (t, r, p) => { if (p.open < 0.5) closed++; });
    check(closed === 0, closed + ' closed frames');
});

// Bore a brain, then move the pointer by path(t) for `secs`, sampled at `hz` (the frame clock runs at
// 60, the resting look at 12). Returns how awake it got: the lowest lazy seen.
function playing(hz, secs, path) {
    let b = brain(), least = 1;
    for (let f = 0; f < (4 + secs) * hz; f++) {
        let t = f / hz, p = t < 4 ? [900, 500] : path(t - 4);
        b.step(Object.assign({}, QUIET, { t: 100 + t, gaming: true, x: p[0], y: p[1] }));
        if (t >= 4) least = Math.min(least, b.pose.lazy);
    }
    return least;
}
const shake = a => t => [900 + a * Math.sin(t * 2 * Math.PI * 6), 500];

test('a game bores it; real travel wakes it, at frame rate and at the resting look', () => {
    for (let hz of [60, 12]) {
        let steady = playing(hz, 3, t => [900 - 300 * t, 500]);
        check(steady < 0.05, `${hz} Hz: a steady 300 px/s move did not wake it: ${steady}`);
        let once = playing(hz, 2, t => [900 - 600 * Math.min(1, t), 500]);
        check(once < 0.05, `${hz} Hz: one 600 px move did not wake it: ${once}`);
    }
});

test('a game bores it; jitter and shaking in place do not wake it', () => {
    for (let hz of [60, 12]) {
        for (let a of [3, 20, 40]) {
            let least = playing(hz, 6, shake(a));
            check(least > 0.98, `${hz} Hz: shaking by ${a} px woke it: ${least}`);
        }
    }
});

test('the trail of one game does not wake the next', () => {
    let b = brain();
    drive(b, 2, () => ({ gaming: true, x: 100 }));
    drive(b, 0.2, () => ({ x: 800 }));
    drive(b, 4, () => ({ gaming: true, x: 800 }));
    near(b.pose.lazy, 1, 0.01, 'bored in the second game');
});

test('the menu wakes a bored eye', () => {
    let menu = brain();
    drive(menu, 4, () => ({ gaming: true }));
    drive(menu, 1.5, () => ({ gaming: true, menuOpen: true }));
    check(menu.pose.lazy < 0.05 && menu.pose.angry > 0.99, 'menu did not wake it');
});

test('busy is happy and shakes; afterwards the shake fades and stops', () => {
    let b = brain(), shake = 0;
    drive(b, 2, () => ({ busy: true }), (t, r, p) => { shake = Math.max(shake, Math.abs(p.shakeY)); });
    check(b.pose.happy > 0.99 && shake > 0.3, `happy ${b.pose.happy} shake ${shake}`);
    drive(b, 1.5, () => ({}));
    check(b.pose.happy === 0 && b.pose.shakeX === 0 && b.pose.shakeY === 0, 'did not settle');
});

test('the laugh is never cut off mid-shake, whenever busy ends', () => {
    for (let at = 1; at < 1.4; at += 0.017) {
        let worst = drive(brain(), 2, t => ({ busy: t < at }));
        check(worst.shakeY <= LIMIT.shakeY && worst.shakeX <= LIMIT.shakeX,
              `released at ${at.toFixed(3)} s: shake jumps ${worst.shakeX.toFixed(2)}, ${worst.shakeY.toFixed(2)}`);
    }
});

test('waking in the middle of a slow blink does not jump the lids', () => {
    for (let at = 0.05; at < 0.9; at += 0.05) {
        let b = brain();
        drive(b, 4, () => ({ gaming: true }));
        b.blinkT0 = null; b.blinkNow(200);
        let prev = null, worst = 0;
        for (let f = 0; f < 90; f++) {
            let t = 200 + f / FPS;
            b.step(Object.assign({ t }, QUIET, { gaming: true, menuOpen: f / FPS >= at }));
            if (prev !== null) worst = Math.max(worst, Math.abs(b.pose.open - prev));
            prev = b.pose.open;
        }
        check(worst < 0.35, `menu at ${at.toFixed(2)} s: lid moved ${worst.toFixed(2)} in one frame`);
    }
});

// Blinks against chances to blink, over hours of simulated time.
function blinkRatio(chance, hours) {
    let b = brain({ blinkChance: chance, random: seeded(1234) });
    let due = 0, blinks = 0;
    for (let t = 0; t < hours * 3600; t += 1 / 20) {
        let had = b.blinkT0, was = b.nextBlink;
        b.step(Object.assign({ t }, QUIET));
        if (had === null && was !== null && t >= was) { due++; if (b.blinkT0 !== null) blinks++; }
    }
    return { ratio: blinks / due, due };
}

test('blink chance: 0.69 for minitrue, always for the menu eye', () => {
    let a = blinkRatio(0.69, 6);
    near(a.ratio, 0.69, 0.025, `ratio over ${a.due} chances`);
    check(blinkRatio(1, 1).ratio === 1, 'menu eye skipped a blink');
    print(`     measured ${a.ratio.toFixed(3)} over ${a.due} chances`);
});

test('at rest it asks to sleep, until the next blink or sweep', () => {
    let b = brain();
    let asleep = 0, frames = 0, wake = 0;
    drive(b, 5, () => ({}), (t, r) => { if (t > 1.5) { frames++; if (!r.moving) { asleep++; wake = Math.max(wake, r.wake); } } });
    check(asleep / frames > 0.85, `awake ${frames - asleep} of ${frames} frames`);
    check(wake > 1 && wake < 7, 'wake ' + wake);
});

// ---- the host ----

// A fake shell for Loop: time only passes when advance() says so.
function bench(tick) {
    let env = { t: 0, frames_: false, timers: [], p: [0, 0], ticks: 0 };
    env.loop = new Host.Loop({
        tick: () => { env.ticks++; return tick(env); },
        frames: on => { env.frames_ = on; },
        later: (s, fn) => { let timer = { at: env.t + s, s, fn }; env.timers.push(timer); return () => { env.timers = env.timers.filter(x => x !== timer); }; },
        pointer: () => env.p,
        now: () => env.t,
    });
    env.advance = secs => {
        for (let end = env.t + secs; env.t < end;) {
            env.t += 1 / FPS;
            if (env.frames_) env.loop.frame();
            for (let timer of env.timers.filter(x => x.at <= env.t)) {
                env.timers = env.timers.filter(x => x !== timer);
                timer.fn();
            }
        }
    };
    return env;
}
const resting = () => ({ moving: false, wake: 60 });

test('host at rest: one short timer, no frames, a look at most 12 times a second', () => {
    let env = bench(resting);
    env.loop.poke();
    check(!env.frames_ && env.timers.length === 1, 'timers ' + env.timers.length);
    check(env.timers[0].s >= 1 / 12 - 1e-9, 'looks too often: ' + env.timers[0].s);
    env.advance(3);
    check(env.ticks === 1 && env.timers.length === 1, 'ticked while nothing changed: ' + env.ticks);
});

test('host: a moved pointer is noticed within one look and runs frames until rest', () => {
    let left = 0;
    let env = bench(() => ({ moving: left-- > 0, wake: 60 }));
    env.loop.poke();
    env.p = [5, 5]; left = 10;
    env.advance(0.1);
    check(env.ticks > 1, 'not noticed');
    env.advance(1);
    check(!env.frames_ && env.timers.length === 1, 'did not rest');
});

test('host idle, hidden or locked: nothing runs, and it comes back', () => {
    for (let how of ['setIdle', 'setPaused']) {
        let env = bench(resting);
        env.loop.poke();
        env.loop[how](true);
        check(!env.frames_ && env.timers.length === 0, how + ': something still runs');
        env.p = [9, 9];
        env.advance(30);
        check(env.ticks === 1, how + ': ticked');
        env.loop[how](false);
        check(env.ticks === 2 && env.timers.length === 1, how + ': did not come back');
        env.loop.destroy();
        check(!env.frames_ && env.timers.length === 0, 'destroy left something');
    }
});

test('host idle: a motion under way finishes, then nothing', () => {
    let left = 20;
    let env = bench(() => ({ moving: left-- > 0, wake: 2 }));
    env.loop.poke();
    env.loop.setIdle(true);
    check(env.frames_, 'froze mid-motion');
    env.advance(1);
    check(!env.frames_ && env.timers.length === 0, 'still scheduled');
});

test('real brain on the host: still pointer costs a few frames a second at most', () => {
    let b = brain();
    let env = bench(e => b.step(Object.assign({ t: e.t }, QUIET)));
    env.loop.poke();
    env.advance(1.5);
    let before = env.ticks;
    env.advance(4);                             // before the first sweep
    let rate = (env.ticks - before) / 4;
    check(rate < 12, rate + ' steps a second');
    env.loop.setIdle(true);
    env.advance(1);
    before = env.ticks;
    env.advance(120);
    check(env.ticks === before, 'idle but stepped');
});

test('minitrue: a click pops happy for about a second', () => {
    let pop = new Host.Pop(brain({ lashes: true }), { chance: 0 });
    pop.click(100);
    let lit = 0, shook = false;
    for (let f = 0; f < 3 * FPS; f++) {
        pop.step(Object.assign({ t: 100 + f / FPS }, QUIET));
        if (pop.brain.pose.happy > 0.55) lit += 1 / FPS;
        if (Math.abs(pop.brain.pose.shakeY) > 0.2) shook = true;
    }
    check(lit > 0.8 && lit < 1.4, 'happy for ' + lit.toFixed(2) + ' s');
    check(shook && pop.brain.pose.happy === 0, 'shake ' + shook + ', after ' + pop.brain.pose.happy);
});

test('minitrue: 7% of ordinary blinks become a happy pop, without a lid jump', () => {
    let pop = new Host.Pop(brain({ lashes: true, blinkChance: 0.69 }), { random: seeded(99) });
    let blinks = 0, pops = 0, prev = 1, worst = 0, popping = 0;
    for (let t = 0; t < 8 * 3600; t += 1 / 30) {
        let had = pop.brain.blinkT0, until = pop.until;
        pop.step(Object.assign({ t }, QUIET));
        if (pop.until !== until) { pops++; popping = t + 0.2; }
        else if (had === null && pop.brain.blinkT0 !== null) blinks++;
        if (t < popping) worst = Math.max(worst, Math.abs(pop.brain.pose.open - prev));
        prev = pop.brain.pose.open;
    }
    let ratio = pops / (pops + blinks);
    near(ratio, 0.07, 0.008, 'pop ratio');
    check(worst < 0.05, 'lid jumped ' + worst);
    print(`     ${pops} pops in ${pops + blinks} blinks = ${(ratio * 100).toFixed(1)}%`);
});

// An eye on glass: every drawing makes the glass beside it blur again.
test('an eye keeps to every second frame while the pointer is far, and misses nothing', () => {
    let b = brain(), drawn = '', lids = '', draws = 0, frames = 0, last = '', late = 0;
    drive(b, 4, t => { let x = Math.min(t, 2) * 400; return { x, y: 760, dx: x - 700, dy: 650 }; }, (t, r) => {
        let key = b.key(), now = key.split(',').slice(3).join();
        frames++;
        if (key !== drawn && Host.drawDue({ distance: 700, moving: r.moving, sameLids: now === lids, beat: frames % 2 === 0 })) {
            drawn = key; lids = now; draws++;
        }
        if (now !== lids) late++;
        if (!r.moving) check(drawn === key, 'it rests on an old picture');
        last = key;
    });
    check(drawn === last, 'the last step is drawn');
    check(late === 0, 'a lid waited ' + late + ' times');
    check(draws < frames * 0.6, `${draws} drawings in ${frames} frames`);
    let due = o => Host.drawDue(Object.assign({ distance: 700, moving: true, sameLids: true, beat: false }, o));
    check(!due({}) && due({ beat: true }), 'every second frame');
    check(due({ distance: 60 }), 'near the pointer: every frame');
});

test('two eyes and the wallpaper that looks at the pointer draw in the same frames, late ones too', () => {
    // each xlet has its own copy of onBeat and its own place in the frame; the count is shared
    let shell = {};
    let copy = f => new Function('global', `${/function onBeat[^]*?\n}/.exec(read(f))[0].replace(/BEAT_GAP/g, '0.006')}; return onBeat;`)(shell);
    let askers = [copy(EXT + '/eyeHost.js'), copy(DESK + '/eyeHost.js'),
        copy(ROOT + '/extensions/glass-wallpaper@liquid-glass/players.js')];
    let t = 50, drawn = 0, split = 0, before = null, same = 0;
    for (let frame = 0; frame < 600; frame++) {
        t += frame % 97 === 0 ? 0.05 : frame % 41 === 0 ? 0.0117 : 1 / 60;
        // not always all three, not always in the same order
        let asked = askers.filter((_, i) => i === 0 || (frame >> i) % 5 !== 0);
        if (frame % 7 === 0) asked.reverse();
        let answers = asked.map((ask, i) => ask(t + i * 0.0012));
        if (answers.some(a => a !== answers[0])) split++;
        if (answers[0] === before) same++;
        before = answers[0];
        if (answers[0]) drawn++;
    }
    check(split === 0, `${split} frames in which they did not agree`);
    check(drawn === 300 && same === 0, `${drawn} of 600 frames, ${same} out of turn`);
});

print(`${count - failed}/${count} passed`);
if (failed) System.exit(1);
