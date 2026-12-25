// Window animation driver and morph maths, without a shell. Run: cjs tests/glass-windows.test.js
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
    const env = { now: 1000, made: 0, running: false, frame: null, errors: 0 };
    env.driver = new D.Driver({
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
    });
    env.tick = ms => { env.now += ms; if (env.frame) env.frame(); };
    return env;
}

test('nothing runs before an animation or after the last one', () => {
    const env = fake(), seen = [];
    let done = 0;
    check(env.made === 0, 'a timeline at rest');
    env.driver.run(100, p => seen.push(p), () => done++);
    env.driver.run(40, () => {}, () => done++);
    check(env.made === 1, 'one timeline per animation');
    env.tick(500);                 // the busy first moments do not count
    env.tick(50);
    check(done === 1 && env.running, 'the short one ends alone');
    env.tick(60);
    check(done === 2 && !env.running && !env.driver.running, 'still running');
    check(seen.join() === '0,0,0.5,1', 'progress ' + seen.join());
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

print(`${count - failed}/${count} passed`);
System.exit(failed ? 1 : 0);
