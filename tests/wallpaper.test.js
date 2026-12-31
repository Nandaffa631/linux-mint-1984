#!/usr/bin/cjs
// Headless tests of the pure logic of glass-wallpaper@liquid-glass:  cjs tests/wallpaper.test.js
const GLib = imports.gi.GLib;
const System = imports.system;

const here = GLib.path_get_dirname(System.programInvocationName);
imports.searchPath.unshift(GLib.build_filenamev([GLib.canonicalize_filename(here, null), '..', 'extensions', 'glass-wallpaper@liquid-glass']));
const Lib = imports.lib;

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);

// state.json
eq(Lib.parseState(''), { kind: 'static', paused: false }, 'no file is a still picture');
eq(Lib.parseState('{broken').kind, 'static', 'a broken file is a still picture');
eq(Lib.parseState('{"kind":"shader","id":"nope"}').kind, 'static', 'unknown scene');
eq(Lib.parseState('{"kind":"shader","id":"iris","paused":1}').paused, true, 'paused');
eq(Lib.parseState('{"kind":"frames","id":"v1"}').kind, 'static', 'clip without frames');
eq(Lib.parseState('{"kind":"frames","frames":"/x","fps":30,"width":4,"height":4}').kind, 'frames', 'clip');
ok(Lib.sameShow({ kind: 'shader', id: 'iris' }, { kind: 'shader', id: 'iris', paused: true }), 'same show');
ok(!Lib.sameShow({ kind: 'shader', id: 'iris' }, { kind: 'shader', id: 'smoke' }), 'other show');

// what to do when picture-uri changes
const lib = 'file:///home/u/.local/share/glass-wallpaper/';
const live = { kind: 'shader', id: 'iris', posters: { night: lib + 'stills/n.jpg', day: lib + 'stills/d.jpg' } };
const still = { kind: 'static' };
const act = (uri, state, slideshow = false, exists = true) => Lib.pictureAction({ uri, state, slideshow, libPrefix: lib, exists });
eq(act('file:///tmp/own.jpg', still), 'adopt', 'a picture from anywhere is adopted');
eq(act(lib + 'stills/a.jpg', still), 'none', 'our own copy');
eq(act(lib + 'stills/a.jpg', still, false, false), 'adopt', 'our copy is gone: the login guard runs');
eq(act('file:///tmp/own.jpg', still, false, false), 'adopt', 'a missing file: the login guard runs');
eq(act(lib + 'stills/d.jpg', live), 'none', 'the poster of the live wallpaper');
eq(act(lib + 'stills/d.jpg', live, false, false), 'adopt', 'the poster was deleted');
eq(act('file:///tmp/new.jpg', live), 'adopt', 'another program takes over from the live wallpaper');
eq(act('file:///tmp/slide.jpg', still, true), 'none', 'slideshow is left alone');
eq(act('file:///tmp/slide.jpg', live, true), 'adopt', 'slideshow ends the live wallpaper');

// pause rules
eq(Lib.pauseReason({}), null, 'visible: plays');
for (let k of ['paused', 'gaming', 'locked', 'covered', 'reducedMotion'])
    ok(typeof Lib.pauseReason({ [k]: true }) === 'string', 'pauses when ' + k);

// out of sight: full screen, maximised on every monitor, or together hiding the work area
const screen = [{ x: 0, y: 0, width: 1366, height: 768 }];
const win = (x, y, width, height, more) => Object.assign({ x, y, width, height, monitor: 0, fullscreen: false, maximized: false }, more);
eq(Lib.uncovered(screen[0], []), 1366 * 768, 'an empty desktop');
eq(Lib.uncovered(screen[0], [win(100, 100, 200, 100), win(200, 150, 200, 100)]), 1366 * 768 - 35000, 'overlaps count once');
eq(Lib.outOfSight([], screen), false, 'no windows');
eq(Lib.outOfSight([win(100, 50, 900, 600)], screen), false, 'one ordinary window');
eq(Lib.outOfSight([win(0, 0, 1366, 768, { maximized: true })], screen), true, 'maximised');
eq(Lib.outOfSight([win(0, 0, 683, 768), win(683, 0, 683, 768)], screen), true, 'two tiled halves');
eq(Lib.outOfSight([win(0, 0, 683, 768), win(683, 0, 683, 384)], screen), false, 'a free quarter');
const two = screen.concat([{ x: 1366, y: 0, width: 1920, height: 1080 }]);
eq(Lib.outOfSight([win(0, 0, 1366, 768, { maximized: true })], two), false, 'the other monitor still shows it');
eq(Lib.outOfSight([win(0, 0, 1366, 768, { fullscreen: true })], two), true, 'a full screen game on either monitor');

// the clocks of the scenes
const shader = name => imports.byteArray.toString(GLib.file_get_contents(GLib.build_filenamev(
    [here, '..', 'extensions', 'glass-wallpaper@liquid-glass', 'shaders', name + '.glsl']))[1]);
for (let s of Lib.SCENES) {
    ok(60 % s.fps === 0 && s.fps < Lib.BUSY_FPS, `${s.id}: ${s.fps} fps is a whole number of refreshes`);
    ok(s.fps <= 20, `${s.id}: every frame blurs all the glass again, so not more than it needs`);
}
ok(shader('iris').includes('mod(u_time + 4.0, 12.0), b = mod(u_time + 71.0, 80.0)'), 'blinking() has the clocks of the shader');
ok(!Lib.blinking(7) && Lib.blinking(7.95) && Lib.blinking(8.3) && !Lib.blinking(8.4), 'the first blink');
ok(Lib.blinking(9.2) && !Lib.blinking(20.5), 'the other clock');
ok(Lib.blinking(1199.95) === false && Lib.blinking(7.9 + 12 * 50), 'later blinks');

eq(Lib.toneFor('LiquidGlass-Light'), 'day', 'light appearance');
eq(Lib.toneFor('LiquidGlass-Dark'), 'night', 'dark appearance');
eq(Lib.coverFit(100, 100, 200, 100), [0, -50, 200, 200], 'cover, wide screen');
eq(Lib.coverFit(1366, 768, 1366, 768), [0, 0, 1366, 768], 'cover, same size');
eq(Lib.pointerToShader(10, 100, 768), [10, 668], 'pointer is y-up in the shader');

// 30 fps on a 60 Hz frame clock: every second vblank, also with jitter
let last = 0, frames = 0;
for (let i = 1; i <= 600; i++) {
    let now = i * 16667 + (i % 3 - 1) * 900;
    if (Lib.frameDue(last, now, 30)) { frames++; last = now; }
}
ok(Math.abs(frames - 300) <= 1, '30 fps over 10 s: ' + frames);

// shader time: only while playing, no jump after a stall, wraps at the loop
eq(Lib.advance(5, 33000), 5.033, 'advances');
eq(Lib.advance(5, 5e6), 5.1, 'a stall adds at most 0.1 s');
ok(Math.abs(Lib.advance(Lib.LOOP - 0.01, 33000) - 0.023) < 1e-9, 'wraps');

// springs settle to exactly still, at any frame rate
for (let preset in Lib.SPRINGS) {
    for (let dt of [1 / 60, 1 / 30, 0.5]) {
        let s = new Lib.Spring(preset, 0);
        s.to(100);
        let n = 0, max = 0;
        while (s.step(dt) && n < 600) { n++; max = Math.max(max, s.x); }
        ok(s.x === 100 && s.v === 0 && n < 600 && max < 112, `${preset} settles (dt ${dt.toFixed(3)}, ${n} frames, max ${max.toFixed(1)})`);
    }
}
let s = new Lib.Spring('menuOpen', 0);
s.to(100);
for (let i = 0; i < 5; i++) s.step(1 / 60);
let v = s.v;
s.to(0);
ok(s.v === v && v > 0, 'retargeting keeps the velocity');

eq(Lib.scrollFor(0, 0, 200, 10, 600, 10), 0, 'first tile');
eq(Lib.scrollFor(0, 4, 200, 10, 600, 10), 440, 'tile 4 comes into view');
eq(Lib.scrollFor(1000, 1, 200, 10, 600, 10), 210, 'scrolls back');
eq(Lib.scrollFor(0, 1, 200, 10, 2000, 3), 0, 'everything fits');

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
