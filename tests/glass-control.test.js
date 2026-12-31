// The look of the glass (extensions/blur-cinnamon-patched/6.0/live.js) against stand-ins for the shell:
// one apply per frame, glides, the file, and nothing left after disable.  Run: cjs tests/glass-control.test.js
// The same module on a real message bus: tests/glass_control_test.py
const { Gio, GLib } = imports.gi;
const ByteArray = imports.byteArray;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
const source = ByteArray.toString(GLib.file_get_contents(ROOT + '/extensions/blur-cinnamon-patched/6.0/live.js')[1]);
const TMP = GLib.dir_make_tmp('glass-look-XXXXXX');

let failed = 0, count = 0;
function test(name, fn) {
    count++;
    try { fn(); print('ok   ' + name); }
    catch (e) { failed++; print('FAIL ' + name + ': ' + e.message + '\n' + e.stack); }
}
function check(cond, what) { if (!cond) throw new Error(what); }
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;

// a shell of our own: a clock, frames, and a bus that only writes down what happens
let homes = 0;
function shell({ file = null, motion = true, apply = null, taken = false } = {}) {
    const env = { now: 5e6, laters: new Map(), applied: [], told: [], exported: null, errors: [], ids: 0, motion };
    const dir = `${TMP}/${++homes}`;
    env.path = dir + '/liquid-glass/look.json';
    if (file !== null) {
        GLib.mkdir_with_parents(dir + '/liquid-glass', 0o755);
        GLib.file_set_contents(env.path, file);
    }
    const gi = {
        GLib: {
            get_user_config_dir: () => dir, get_monotonic_time: () => env.now,
            file_get_contents: p => GLib.file_get_contents(p), file_set_contents: (p, t) => GLib.file_set_contents(p, t),
            mkdir_with_parents: (p, m) => GLib.mkdir_with_parents(p, m), path_get_dirname: p => GLib.path_get_dirname(p),
            Bytes: GLib.Bytes, Variant: GLib.Variant,
        },
        Gio: {
            File: Gio.File, FileCreateFlags: Gio.FileCreateFlags, Cancellable: Gio.Cancellable, DBus: { session: 'cinnamon' },
            DBusExportedObject: { wrapJSObject: (iface, impl) => {
                Gio.DBusNodeInfo.new_for_xml(iface);        // throws when it is not a valid description
                return {
                    export: (bus, path) => {
                        if (taken) throw new Error('taken');
                        env.exported = { bus, path, impl };
                    },
                    unexport: () => { check(env.exported, 'was not exported'); env.exported = null; },
                    emit_signal: (name, value) => env.told.push([name, JSON.parse(value.deep_unpack()[0])]),
                };
            } },
        },
        Meta: {
            LaterType: { BEFORE_REDRAW: 7 },
            later_add: (type, fn) => { check(type === 7, 'wrong moment'); env.laters.set(++env.ids, fn); return env.ids; },
            later_remove: id => check(env.laters.delete(id), 'removed something that is gone'),
        },
    };
    const module = new Function('imports', 'global', "'use strict';" + source + '\nreturn { KEYS, DEFAULTS, PRESETS, clean, Live };')(
        { gi, byteArray: ByteArray }, { logError: e => env.errors.push(String(e)) });
    env.live = new module.Live({ apply: apply || (look => env.applied.push(look)), motion: () => env.motion });
    env.call = (method, arg, sender = ':1.7') => {
        const reply = { error: null, done: false };
        const call = { get_sender: () => sender, return_value: () => { reply.done = true; },
                       return_dbus_error: (name, text) => { reply.done = true; reply.error = text; } };
        const impl = env.exported.impl;
        if (impl[method]) return impl[method]();
        impl[method + 'Async'](arg === undefined ? [] : [arg], call);
        check(reply.done, method + ' was not answered');
        return reply;
    };
    env.set = part => env.call('Set', JSON.stringify(part));
    env.frame = (ms = 1000 / 60) => {
        env.now += Math.round(ms * 1000);
        const due = [...env.laters];
        env.laters.clear();
        due.forEach(([, fn]) => check(fn() === false, 'a later that repeats itself'));
        return due.length;
    };
    env.last = () => env.applied[env.applied.length - 1];
    env.saved = () => JSON.parse(ByteArray.toString(GLib.file_get_contents(env.path)[1]));
    env.written = () => {                      // let the write in the background finish
        for (let n = 0; env.live._writing && n < 500; n++) GLib.MainContext.default().iteration(true);
        check(!env.live._writing, 'still writing');
    };
    return Object.assign(env, module);
}
function started(options) {
    const env = shell(options);
    env.live.enable();
    env.applied.length = env.told.length = 0;
    return env;
}

test('every preset is complete, inside 0..1, and unlike the others', () => {
    const { KEYS, PRESETS, DEFAULTS } = shell();
    const names = Object.keys(PRESETS);
    check(KEYS.length === 9 && names.length >= 4 && names.includes('1984'), names.join());
    check(JSON.stringify(DEFAULTS) === JSON.stringify({ depth: .66, refraction: .72, clarity: .72, dispersion: .52,
        light: .66, reflection: .68, iridescence: .24, tint: .12, touch: .60 }), 'the default look');
    for (const a of names) {
        check(Object.keys(PRESETS[a]).join() === KEYS.join(), a + ' is not complete');
        check(KEYS.every(k => PRESETS[a][k] >= 0 && PRESETS[a][k] <= 1), a + ' is out of range');
        for (const b of names) {
            const apart = Math.max(...KEYS.map(k => Math.abs(PRESETS[a][k] - PRESETS[b][k])));
            check(a === b || apart >= 0.3, `${a} and ${b} look alike`);
        }
    }
});

test("Cinnamon's require() finds everything the extension needs", () => {
    // it exports what is declared at the start of a line, see createExports in misc/fileUtils.js
    const names = [...source.matchAll(/^(?:const|var|let|function|class)\s+([a-zA-Z0-9_$]+)/gm)].map(m => m[1]);
    check(['KEYS', 'DEFAULTS', 'PRESETS', 'clean', 'Live'].every(name => names.includes(name)), names.join());
    check(source.includes('liquid-glass patch'), 'the installer would not know it as ours');
});

test('clean keeps known, finite numbers and puts them between 0 and 1', () => {
    const { clean } = shell();
    const look = clean({ depth: 2, tint: -1, light: .4, clarity: NaN, refraction: '0.5', reflection: Infinity, other: 1 });
    check(JSON.stringify(look) === '{"depth":1,"light":0.4,"tint":0}', JSON.stringify(look));
    check([null, undefined, 3, 'x', []].every(v => Object.keys(clean(v)).length === 0), 'odd input');
});

test('without a file the default look is applied at once and nothing is written', () => {
    const env = shell();
    env.live.enable();
    check(env.applied.length === 1 && JSON.stringify(env.last()) === JSON.stringify(env.DEFAULTS), JSON.stringify(env.applied));
    check(env.exported.path === '/org/liquidglass/Look' && env.exported.bus === 'cinnamon', 'not on the bus');
    check(env.laters.size === 0 && !GLib.file_test(env.path, GLib.FileTest.EXISTS), 'something was started or written');
    check(env.told.length === 1, 'an open panel is not told');
});

test('a broken file never stops the glass', () => {
    for (const file of ['', '{', '[]', 'null', '7', '"x"', '{"preset": 5}', '{"preset": "constructor"}', '{"depth": "a", "tint": null}']) {
        const env = shell({ file });
        env.live.enable();
        check(JSON.stringify(env.last()) === JSON.stringify(env.DEFAULTS), file);
    }
});

test('the file: a flat look, a preset by name, or a preset with changes', () => {
    let env = started({ file: '{"depth": 0.1, "tint": 5}' });
    check(env.live.look.depth === .1 && env.live.look.tint === 1 && env.live.look.light === env.DEFAULTS.light, 'flat');
    check(JSON.parse(env.call('Get')).preset === 'custom', 'has a name');
    env = started({ file: '{"preset": "water"}' });
    check(JSON.stringify(env.live.look) === JSON.stringify(env.PRESETS.water), 'by name');
    check(JSON.parse(env.call('Get')).preset === 'water', 'lost its name');
    env = started({ file: '{"preset": "marble", "tint": 0.5}' });
    const state = JSON.parse(env.call('Get'));
    check(state.look.tint === .5 && state.look.depth === env.PRESETS.marble.depth, 'with changes');
    check(state.preset === 'custom' && state.base === 'marble' && state.saved.tint === .5, JSON.stringify(state));
});

test('many Sets between two frames are one apply, right before the redraw, exactly as given', () => {
    const env = started();
    for (let i = 0; i <= 50; i++) env.set({ depth: i / 50 });
    env.set({ light: .123 });
    check(env.applied.length === 0 && env.laters.size === 1, 'applied too early, or asked twice');
    check(env.live.look.depth === env.DEFAULTS.depth, 'look runs ahead of the glass');
    env.frame();
    check(env.applied.length === 1 && env.last().depth === 1 && env.last().light === .123, JSON.stringify(env.applied));
    check(Object.keys(env.last()).length === 9, 'not a complete look');
    check(env.frame() === 0, 'a frame is asked for although nothing moves');
    check(env.told.length === 1 && env.told[0][0] === 'Changed' && env.told[0][1].look.depth === 1 && env.told[0][1].by === ':1.7',
        JSON.stringify(env.told));
    env.set({ depth: 1 });
    check(env.laters.size === 0, 'the same value again costs a redraw');
    check(!GLib.file_test(env.path, GLib.FileTest.EXISTS), 'Set saves');
});

test('nonsense from the bus is refused, not applied', () => {
    const env = started();
    check(env.call('Set', '{').error && env.call('Preset', 'gold').error.includes('1984, marble'), 'no error');
    check(env.call('Preset', 'toString').error, 'a name from the prototype');
    check(!env.call('Set', 'null').error && !env.set({ depth: 'x', other: 3 }).error, 'harmless ones');
    check(env.laters.size === 0 && env.applied.length === 0, 'applied');
});

test('a preset glides there in 250 ms, quick first, then rests', () => {
    const env = started();
    const from = env.DEFAULTS.tint, to = env.PRESETS.frosted.tint;
    env.call('Preset', 'frosted');
    let frames = 0;
    while (env.frame()) { if (++frames > 40) throw new Error('never arrives'); }
    const seen = env.applied.map(l => (l.tint - from) / (to - from));
    check(frames === 15 || frames === 16, frames + ' frames');
    check(seen[0] > .1 && seen.every((v, i) => !i || v > seen[i - 1]), seen.join());
    check(seen[Math.floor(frames / 2)] > .8, 'not an ease-out');
    check(JSON.stringify(env.last()) === JSON.stringify(env.PRESETS.frosted), 'did not arrive exactly');
    check(env.told.length === 1 && env.told[0][1].preset === 'frosted' && near(env.told[0][1].look.tint, to), 'told ' + env.told.length);
});

test('a late frame slows the glide and never skips it', () => {
    const env = started();
    env.call('Preset', 'marble');
    env.frame(2000);
    const a = env.last().depth;
    check(a > env.DEFAULTS.depth && a < env.PRESETS.marble.depth - .05, 'jumped to ' + a);
});

test('a slider moved during a glide has its value at once, the others go on', () => {
    const env = started();
    env.call('Preset', 'marble');
    env.frame(); env.frame();
    env.set({ tint: .77 });
    env.frame();
    check(env.last().tint === .77 && env.last().depth < env.PRESETS.marble.depth, JSON.stringify(env.last()));
    while (env.frame());
    check(env.last().tint === .77 && env.last().depth === env.PRESETS.marble.depth, 'end');
});

test('a second preset starts from where the first one has got to', () => {
    const env = started();
    env.call('Preset', 'marble');
    env.frame(); env.frame(); env.frame();
    const at = env.last().depth;
    env.call('Preset', 'frosted');
    env.frame(1);
    check(Math.abs(env.last().depth - at) < .03, 'a jump');
});

test('with animations off a preset is there with the next frame', () => {
    const env = started({ motion: false });
    env.call('Preset', 'water');
    env.frame();
    check(JSON.stringify(env.last()) === JSON.stringify(env.PRESETS.water) && env.frame() === 0, 'glides');
});

test('Save writes the last Set, also one that is not on the glass yet', () => {
    const env = started();
    env.set({ depth: .2 }); env.call('Save'); env.written();
    check(JSON.stringify(env.saved()) === '{"preset":"1984","depth":0.2}', JSON.stringify(env.saved()));
    check(JSON.parse(env.call('Get')).saved.depth === .2, 'saved look');
    const again = shell({ file: JSON.stringify(env.saved()) });
    again.live.enable();
    check(again.live.look.depth === .2 && again.live.look.tint === env.DEFAULTS.tint, 'after a restart');
});

test('Preset saves its name; back at a preset by hand counts as that preset', () => {
    const env = started();
    env.call('Preset', 'bubble'); env.written();
    check(JSON.stringify(env.saved()) === '{"preset":"bubble"}', JSON.stringify(env.saved()));
    env.set(env.PRESETS.water); env.call('Save'); env.written();
    check(JSON.stringify(env.saved()) === '{"preset":"water"}', JSON.stringify(env.saved()));
    env.set({ preset: 'marble', tint: .5 }); env.call('Save'); env.written();
    check(env.saved().preset === 'marble' && env.saved().tint === .5 && env.saved().depth === env.PRESETS.water.depth, JSON.stringify(env.saved()));
});

test('saving many times in a row ends with the last one, and no half file next to it', () => {
    const env = started();
    for (let i = 0; i <= 20; i++) { env.set({ light: i / 20 }); env.call('Save'); }
    env.written();
    check(env.saved().light === 1, JSON.stringify(env.saved()));
    const names = [], dir = Gio.File.new_for_path(GLib.path_get_dirname(env.path)).enumerate_children('standard::name', 0, null);
    for (let f; (f = dir.next_file(null));) names.push(f.get_name());
    check(names.join() === 'look.json', names.join());
});

test('Reload takes what the file says now, or the default when it is gone', () => {
    const env = started({ file: '{"preset": "marble"}', motion: false });
    GLib.file_set_contents(env.path, '{"preset": "water"}');
    env.call('Reload'); env.frame();
    check(env.last().depth === env.PRESETS.water.depth, 'not read');
    GLib.unlink(env.path);
    env.call('Reload'); env.frame();
    check(JSON.stringify(env.last()) === JSON.stringify(env.DEFAULTS) && !GLib.file_test(env.path, GLib.FileTest.EXISTS), 'default');
});

test('an error in apply is reported and changes nothing else', () => {
    const env = shell({ apply: () => { throw new Error('no glass'); } });
    env.live.enable();
    env.call('Preset', 'water');
    while (env.frame());
    check(env.errors.length > 0 && JSON.parse(env.call('Get')).preset === 'water', 'stopped');
});

test('disable leaves nothing: no frame, no object, no write, and the last save is on the disk', () => {
    const env = started();
    env.call('Preset', 'marble');
    env.set({ tint: .9 }); env.call('Save');
    env.live.disable();
    check(env.laters.size === 0 && env.exported === null && !env.live._writing, 'something is left');
    check(env.saved().tint === .9, 'the save was lost');
    for (let n = 0; n < 20; n++) { GLib.usleep(2000); while (GLib.MainContext.default().iteration(false)); }
    check(env.saved().tint === .9 && env.applied.length === 0, 'something still ran');
    env.live.disable();                       // twice does no harm
    env.live.enable();
    check(env.last().tint === .9 && env.exported, 'cannot be switched on again');
});

test('a taken place on the bus costs the panel, not the glass', () => {
    const env = shell({ taken: true });
    env.live.enable();
    check(env.applied.length === 1 && env.errors.length === 1 && env.told.length === 0, env.errors.join());
    env.live.disable();
});

// ---- the way in: a tile of the Control Center ----
class Actor {
    constructor(props = {}) { this.kids = []; this.on = {}; Object.assign(this, props); }
    add_child(kid) { this.kids.push(kid); }
    set_child(kid) { this.kids = [kid]; }
    connect(signal, fn) { this.on[signal] = fn; return 1; }
    find(test) { return test(this) ? this : this.kids.reduce((found, kid) => found || kid.find(test), null); }
}
for (const name of ['set_x_align', 'set_y_align', 'set_size', 'set_pivot_point', 'add_style_class_name', 'remove_style_class_name'])
    Actor.prototype[name] = function () {};

test('the Control Center has one tile that opens the panel', () => {
    const text = ByteArray.toString(GLib.file_get_contents(ROOT + '/applets/control-center@liquid-glass/applet.js')[1]);
    const spawned = [];
    const St = { Button: Actor, BoxLayout: Actor, Bin: Actor, Icon: Actor, Label: Actor, Align: {} };
    const popupMenu = { PopupSliderMenuItem: class extends Actor { constructor() { super(); this.actor = new Actor(); } } };
    const { ControlCenterApplet } = new Function('imports', text + '\nreturn { ControlCenterApplet };')({
        gi: { St, Gio, GLib, Clutter: { ActorAlign: {} } }, misc: { util: { spawn: argv => spawned.push(argv.join(' ')) } },
        ui: { applet: { IconApplet: class {} }, popupMenu },
    });
    const applet = Object.create(ControlCenterApplet.prototype);
    let root = null, closed = 0;
    applet.menu = { addActor: actor => { root = actor; }, close: () => closed++ };
    applet._build();
    const tiles = [];
    root.find(actor => { if (actor.on.clicked && actor.find(a => a.text === 'Liquid Glass')) tiles.push(actor); return false; });
    check(tiles.length === 1, tiles.length + ' tiles');
    check(tiles[0].on['notify::pseudo-class'], 'it does not answer a press');
    tiles[0].on.clicked();
    check(closed === 1 && spawned.join() === GLib.get_home_dir() + '/.local/bin/glass-control', spawned.join());
    check(tiles[0].find(a => a.icon_name === 'glass-control-symbolic') &&
        GLib.file_test(ROOT + '/apps/glass-control/glass-control-symbolic.svg', GLib.FileTest.EXISTS), 'no icon');
    check(root.kids[4].kids[0] === tiles[0] && root.kids[4].kids.length === 1 && root.kids[3].kids.length === 2, 'its row');
});

print(`${count - failed}/${count} passed`);
GLib.spawn_command_line_sync(`rm -rf ${TMP}`);
System.exit(failed ? 1 : 0);
