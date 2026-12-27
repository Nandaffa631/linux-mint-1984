// Motion of the bundled surfaces without a shell: press, glides, picker fades, StandBy's styles.
// Run: cjs tests/surfaces.test.js
const GLib = imports.gi.GLib;
const ByteArray = imports.byteArray;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
imports.searchPath.unshift(ROOT + '/desklets/glass-widgets@liquid-glass');
const Cards = imports.cards;

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }
const read = path => ByteArray.toString(GLib.file_get_contents(ROOT + '/' + path)[1]);

// a shell file as a function of the few things it asks its surroundings for
function load(path, names, shell = {}) {
    let fake = { gi: { GLib }, ui: { applet: { IconApplet: class {} }, desklet: { Desklet: class {} } }, misc: {} };
    Object.assign(fake.gi, shell);
    let fn = new Function('imports', 'require', 'global', `${read(path)}\nreturn { ${names} };`);
    return fn(fake, () => ({}), {});
}

const actor = () => ({ scale_x: 1, opacity: 255, set_scale(x) { this.scale_x = x; } });

function press(animate = true) {
    let { PressSprings, PRESS_SCALE } = load('applets/control-center@liquid-glass/applet.js', 'PressSprings, PRESS_SCALE');
    let env = { t: 0, on: false };
    env.s = new PressSprings({ frames: on => { env.on = on; }, now: () => env.t, animate: () => animate });
    env.run = (secs, each) => {
        for (let end = env.t + secs; env.t < end && env.on;) { env.t += 1 / 60; env.s.frame(); if (each) each(); }
    };
    env.dip = PRESS_SCALE;
    return env;
}

test('a held bubble dips; letting go springs past its size, settles at 1 and stops the clock', () => {
    let env = press(), a = actor(), top = 0;
    env.s.aim(a, true);
    check(env.on, 'no clock');
    env.run(1);
    check(a.scale_x === env.dip && !env.on, `held ${a.scale_x} ${env.on}`);
    env.s.aim(a, false);
    env.run(1, () => { top = Math.max(top, a.scale_x); });
    check(top > 1.002 && top < 1.05, 'overshoot ' + top);
    check(a.scale_x === 1 && !env.on, `rest ${a.scale_x} ${env.on}`);
});

test('a late frame moves the bubble no further than 1/30 s does', () => {
    let a = actor(), b = actor(), late = press(), even = press();
    late.s.aim(a, true); late.t += 0.5; late.s.frame();
    even.s.aim(b, true); even.t += 1 / 30; even.s.frame();
    check(Math.abs(a.scale_x - b.scale_x) < 1e-9 && a.scale_x > late.dip, `${a.scale_x} ${b.scale_x}`);
});

test('with animations off a press changes nothing and starts no clock', () => {
    let env = press(false), a = actor();
    env.s.aim(a, true); env.s.aim(a, false);
    check(a.scale_x === 1 && !env.on, 'moved');
});

// An St.Button as the real shell has it: `pressed` changes without a word, only the style is announced.
function stButton() {
    let on = {}, style = new Set();
    let set = (name, add) => { add ? style.add(name) : style.delete(name); for (let f of on['notify::pseudo-class'] || []) f(); };
    return {
        pressed: false, connect(signal, f) { (on[signal] = on[signal] || []).push(f); return 1; },
        has_style_pseudo_class: name => style.has(name), hover(yes) { set('hover', yes); },
        down() { set('active', true); this.pressed = true; }, up() { this.pressed = false; set('active', false); },
    };
}

test('a tile answers a press of its button, and nothing else', () => {
    let { ControlCenterApplet } = load('applets/control-center@liquid-glass/applet.js', 'ControlCenterApplet');
    let b = stButton(), aimed = [], self = Object.create(ControlCenterApplet.prototype);
    self.press = { aim: (icon, down) => aimed.push(down) };
    self._answers(b, { set_pivot_point() {} });
    b.hover(true); b.down(); b.hover(false); b.hover(true); b.up(); b.hover(false);
    check(aimed.join() === 'true,false', aimed.join());
});

test('a button on a card lets the card go when it comes up', () => {
    let { GlassWidgets } = load('desklets/glass-widgets@liquid-glass/desklet.js', 'GlassWidgets');
    let b = stButton(), seen = [], self = Object.create(GlassWidgets.prototype);
    self.onPressed(b, down => seen.push(down));
    b.hover(true); b.down(); b.up(); b.down(); b.hover(false); b.up();
    check(seen.join() === 'true,false,true,false', seen.join());
});

function glides() {
    let env = { t: 0, on: false };
    env.g = new Cards.Glides({ frames: on => { env.on = on; }, now: () => env.t });
    env.frame = dt => { env.t += dt; env.g.frame(); };
    return env;
}

test('a glide starts at 0, ends at exactly 1 and stops; late frames do not skip it', () => {
    let env = glides(), seen = [];
    env.g.go('a', 200, p => seen.push(p));
    env.frame(1);
    check(seen[0] === 0 && seen[1] < 0.5 && env.on, 'late frame: ' + seen);
    for (let i = 0; i < 20; i++) env.frame(1 / 60);
    check(seen[seen.length - 1] === 1 && !env.on, 'end ' + seen);
});

test('finish lands everything at once', () => {
    let env = glides(), p = -1;
    env.g.go('a', 200, v => { p = v; });
    env.g.finish();
    check(p === 1 && !env.on, `${p} ${env.on}`);
});

const settings = on => ({ get_boolean: () => on });

function card(seen = true, animate = true) {
    let { GlassWidgets } = load('desklets/glass-widgets@liquid-glass/desklet.js', 'GlassWidgets');
    let env = glides();
    let self = Object.assign(Object.create(GlassWidgets.prototype), { seen, iface: settings(animate), glides: env.g });
    return { self, env };
}
const bar = () => ({ value: { text: '' }, fill: { width: 0, scale_x: 1 }, track: { width: 200 }, px: 0 });

test('a bar glides from where it was, by scale, with its new width set once', () => {
    let { self, env } = card(), b = bar();
    self.setBar(b, 0.25, '25%');
    check(b.fill.width === 50 && b.fill.scale_x === 1 && !env.on, 'first value is just there');
    self.setBar(b, 0.5, '50%');
    check(b.fill.width === 100 && Math.abs(b.fill.width * b.fill.scale_x - 50) < 1e-9 && env.on, 'starts where it was');
    for (let i = 0; i < 20; i++) env.frame(1 / 60);
    check(b.fill.scale_x === 1 && !env.on, 'landed');
});

test('a covered card, reduced motion and jitter do not glide', () => {
    for (let [seen, animate, next] of [[false, true, 0.5], [true, false, 0.5], [true, true, 0.255]]) {
        let { self, env } = card(seen, animate), b = bar();
        self.setBar(b, 0.25, 'a');
        self.setBar(b, next, 'b');
        check(b.fill.scale_x === 1 && !env.on, `${seen} ${animate} ${next}`);
    }
});

test('noisy readings mostly start no clock; a real change still glides', () => {
    let { self, env } = card(), b = bar(), started = 0;
    b.track.width = 230;
    self.setBar(b, 0.2, '');
    // CPU wandering between 10 and 24 %, as at rest
    let noise = [14, 17, 12, 19, 15, 11, 18, 13, 22, 16, 10, 21, 15, 24, 17, 12, 20, 14, 18, 13];
    for (let v of noise) {
        self.setBar(b, v / 100, '');
        if (env.on) started++;
        for (let i = 0; i < 20; i++) env.frame(1 / 60);
        check(b.fill.scale_x === 1 && b.fill.width === b.px, 'not landed at ' + v);
    }
    check(started <= noise.length / 5, started + ' of ' + noise.length + ' glided');
    self.setBar(b, 0.6, '');
    check(env.on, 'a jump from 13 to 60 % did not glide');
});

test('a value set directly ends the glide still running on that bar', () => {
    for (let cover of [false, true]) {
        let { self, env } = card(), b = bar();
        self.setBar(b, 0.2, '');
        self.setBar(b, 0.6, '');
        env.frame(1 / 60);
        if (cover) self.seen = false;
        self.setBar(b, cover ? 0.2 : 0.605, '');
        check(b.fill.scale_x === 1 && !env.on, `${cover}: ${b.fill.scale_x} ${env.on}`);
        env.frame(1 / 60);
        check(b.fill.scale_x === 1, 'the old glide wrote again: ' + b.fill.scale_x);
    }
});

test('a new cover and a new play icon fade in; the same ones do nothing', () => {
    let { self, env } = card();
    Object.assign(self, {
        title: { text: '' }, artist: { text: '' }, artUrl: '', art: { opacity: 255, style: null, child: { visible: true } },
        playBtn: { child: { icon_name: 'media-playback-start-symbolic', opacity: 255 } },
    });
    let track = { name: 'p', status: 'Playing', title: 't', artist: 'a', art: 'file:///tmp/c.png' };
    self.showTrack(track);
    check(self.art.opacity === 0 && self.playBtn.child.opacity === 0 && env.on, 'no fade');
    for (let i = 0; i < 20; i++) env.frame(1 / 60);
    check(self.art.opacity === 255 && self.playBtn.child.opacity === 255 && !env.on, 'not landed');
    self.showTrack(track);
    check(!env.on && self.art.opacity === 255, 'faded again');
});

function picker(animate = true, shell = {}) {
    let ticks = new Set();
    // loaded by hand: its require() gives the real springs and a ticker we turn ourselves
    let fn = new Function('imports', 'require', 'global',
        `${read('extensions/glass-wallpaper@liquid-glass/picker.js')}\nreturn Picker;`);
    let Lib = load('extensions/glass-wallpaper@liquid-glass/lib.js', 'Spring, scrollFor');
    let P = fn({ gi: Object.assign({ GLib, Clutter: {} }, shell), ui: shell.ui || {} },
        name => name === './lib' ? Lib : { addTick: f => ticks.add(f), removeTick: f => ticks.delete(f) },
        shell.global || {});
    let p = new P({ iface: settings(animate) }, () => { p.told = true; });
    let now = 0;
    p.frame = dt => { now += dt * 1e6; for (let f of [...ticks]) f(now); };
    p.ticks = ticks;
    return p;
}

test('the picker fade survives a late frame and ends by itself', () => {
    let p = picker(), v = -1;
    p._tween('k', 160, x => x, x => { v = x; });
    p.frame(1 / 60);
    p.frame(0.5);
    check(v > 0 && v < 0.5, 'jumped to ' + v);
    for (let i = 0; i < 20; i++) p.frame(1 / 60);
    check(v === 1 && !p.ticks.size && !p.springs.size, `${v} ${p.ticks.size}`);
});

test('closing drops the opening spring, fades down and only then destroys', () => {
    let p = picker(), destroyed = 0, y = 100;
    let a = { opacity: 255, get y() { return y; }, set_y(v) { y = v; } };
    p.menu = { actor: a };
    p.destroy = () => { destroyed++; };
    p._spring('menuOpen', 136, 100, 0.2, v => a.set_y(v), null, a);
    p.close();
    check(p.told && !destroyed && p.springs.size === 1, 'springs ' + p.springs.size);
    for (let i = 0; i < 20; i++) p.frame(1 / 60);
    check(destroyed === 1 && a.opacity === 0 && y === 116, `${destroyed} ${a.opacity} ${y}`);
});

test('with animations off the picker fades are instant and start no ticker', () => {
    let p = picker(false), v = -1, done = false;
    p._tween('k', 160, x => x, x => { v = x; }, () => { done = true; });
    check(v === 1 && done && !p.ticks.size, 'ticking');
});

// enough of a picker for _fill(): tiles without widgets, thumbnails that arrive when we say so
function row() {
    let pending = [];
    let cache = { load_image_from_file_async: (path, w, h, cb) => pending.push(cb) };
    let p = picker(true, {
        GLib: { file_test: () => true, FileTest: {} },
        St: { BoxLayout: class { set_position() {} }, TextureCache: { get_default: () => cache } },
    });
    let items = [1, 2, 3, 4].map(id => ({ id, thumb: `/t/${id}.png` }));
    p.ctl.items = () => items.slice();
    p.ctl.currentId = () => 1;
    p.ctl.tone = () => 'night';
    p.view = { destroy_all_children() {}, add_child() {} };
    p.viewW = 1000;
    p._mark = () => {};
    p._tile = entry => {
        let tile = { entry, button: {}, frame: {}, picture: { insert_child_at_index: a => { tile.image = a; } } };
        if (entry.id !== null) p._load(tile);
        return tile;
    };
    // what each picture's opacity is in the frame it lands
    p.arrive = () => {
        for (let cb of pending.splice(0)) cb(null, 0, { opacity: 255, set_size() {} });
        return p.tiles.filter(t => t.image).map(t => `${t.entry.id}:${t.image.opacity}`).join(' ');
    };
    p.settle = () => { for (let i = 0; i < 20; i++) p.frame(1 / 60); };
    p.row = {};
    p.items = items;
    return p;
}

test('a rebuilt row fades only pictures that were not on screen', () => {
    let p = row();
    p._fill();
    let got = p.arrive();
    check(got === '1:0 2:0 3:0 4:0', 'opening: ' + got);
    p.settle();
    let [gone] = p.items.splice(1, 1);
    p.refresh();
    got = p.arrive();
    check(got === '1:255 3:255 4:255' && !p.ticks.size, 'after remove: ' + got);
    p.items.splice(1, 0, gone);
    p.refresh();
    got = p.arrive();
    check(got === '1:255 2:0 3:255 4:255', 'after undo: ' + got);
});

// a closing picker with one-shot timers we fire by hand
function closing(animate) {
    let timers = new Map(), next = 0, chrome = [], modes = [];
    let p = picker(animate, {
        GLib: {
            timeout_add: (prio, ms, fn) => { timers.set(++next, { ms, fn }); return next; },
            source_remove: id => timers.delete(id),
        },
        Cinnamon: { StageInputMode: { NORMAL: 'normal' } },
        ui: { main: { layoutManager: { untrackChrome: a => chrome.push(a) } } },
        global: { set_stage_input_mode: m => modes.push(m) },
    });
    let gone = 0;
    let a = { opacity: 255, y: 100, set_y(v) { this.y = v; } };
    p.menu = { actor: a, isOpen: false, destroy: () => gone++ };
    p.anchor = { destroy() {} };
    p._chrome = true;
    return Object.assign(p, { timers, state: () => `${gone} ${chrome.length} ${modes}` });
}

test('the sheet goes even if the ticker stops while it closes', () => {
    let p = closing(true);
    p.close();
    p.frame(1 / 60);
    p.ticks.clear();                    // the extension was switched off
    check(p.timers.size === 1 && p.state() === '0 0 ', p.state());
    let [{ ms, fn }] = p.timers.values();
    p.timers.clear();                   // a one-shot source is gone once it has fired
    check(ms >= 300 && ms <= 1000 && fn() === undefined, 'ms ' + ms);
    check(p.state() === '1 1 normal' && p.closed, p.state());
});

test('a close that runs through leaves no timer behind', () => {
    for (let animate of [true, false]) {
        let p = closing(animate);
        p.close();
        for (let i = 0; i < 20; i++) p.frame(1 / 60);
        check(p.state() === '1 1 normal' && !p.timers.size, `${animate}: ${p.state()} ${p.timers.size}`);
    }
});

test('with animations off the picker springs are there at once and start no ticker', () => {
    let p = picker(false), seen = [], done = 0;
    p._spring('menuOpen', 136, 100, 0.2, v => seen.push(v), () => done++, 'sheet');
    check(seen.join() === '100' && done === 1 && !p.ticks.size && !p.springs.size, `${seen} ${done}`);
    // switched off while one is moving: it goes, and does not write again
    let on = true, q = picker(), v = 0;
    q.ctl.iface = { get_boolean: () => on };
    q._spring('menuOpen', 0, 50, 0.2, x => { v = x; }, null, 'k');
    q.frame(1 / 60);
    on = false;
    q._spring('menuOpen', v, 80, 0.2, x => { v = x; }, null, 'k');
    q.frame(1 / 60);
    check(v === 80 && !q.springs.size, `${v} ${q.springs.size}`);
});

test('StandBy keeps to the tempo and lets hidden faces stand still', () => {
    let html = read('standby/standby.html');
    let css = html.slice(html.indexOf('<style>'), html.indexOf('/* leaving to the lock screen'));
    check(/\.face:not\(\.on\) \*[^{]*\{ animation-play-state: paused/.test(css), 'hidden faces run');
    check(css.includes('opacity 0.24s cubic-bezier(0.22, 1, 0.36, 1)'), 'face entrance');
    check(!/@keyframes sheen[^\n]*left:/.test(css), 'sheen moves layout');
    check(html.includes('@media (prefers-reduced-motion: reduce)'), 'reduce motion');
    check(/reduce\) \{\n\s*\.face,[^{]*body\.leaving \.face \{ transform: none; \}/.test(css + html.slice(css.length)), 'leaving stands still');
    for (let line of css.split('\n'))
        for (let [, secs] of line.matchAll(/transition:[^;]*?([0-9.]+)s/g))
            if (!line.includes('#dim')) check(Number(secs) <= 0.24, line.trim());
    check(html.includes('requestAnimationFrame(() => requestAnimationFrame(() => show(idx, false)))'), 'first face');
    let fade = 1000 * Number(html.match(/body\.closing \.face[^\n]*opacity ([0-9.]+)s/)[1]);
    let wait = Number(html.match(/classList\.add\('closing'\); setTimeout\(\(\) => post\('exit'\), (\d+)\)/)[1]);
    check(wait >= fade && wait - fade <= 25, `fade ${fade} ms, exit ${wait} ms`);
});

print(`${count - failed}/${count} passed`);
if (failed) System.exit(1);
