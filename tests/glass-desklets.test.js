#!/usr/bin/cjs
// Which glass keeps a clone of the desklets (Blur Cinnamon patch), without a shell: a widget that moves
// must not make glass blur again that no widget reaches.  cjs tests/glass-desklets.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const here = GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null);
const src = imports.byteArray.toString(GLib.file_get_contents(here + '/../extensions/blur-cinnamon-patched/6.0/extension.js')[1]);

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}

// ---- just enough shell for CloneManager ----
let laters = [];
const Meta = {
    LaterType: { BEFORE_REDRAW: 0 }, WindowType: { DESKTOP: 1 },
    Window: class {},
    later_add: (type, fn) => { laters.push(fn); return laters.length; }, later_remove: () => { laters = []; },
};
const redraw = () => { let run = laters; laters = []; run.forEach(fn => fn()); };
class Signals {                                          // like misc/signalManager.js
    constructor() { this.all = []; }
    connect(obj, sig, fn) { this.all.push([obj, sig, fn]); }
    disconnect(sig, obj) { this.all = this.all.filter(s => !(s[0] === obj && s[1] === sig)); }
    disconnectAllSignals() { this.all = []; }
    emit(obj, sig, ...a) { this.all.filter(s => s[0] === obj && s[1] === sig).forEach(s => s[2](obj, ...a)); }
}
let flips = 0;
class Actor {
    constructor(x = 0, y = 0, width = 0, height = 0, more = {}) { Object.assign(this, { x, y, width, height, _v: true, kids: [], has_clip: false }, more); }
    get visible() { return this._v; } set visible(v) { flips++; this._v = v; }
    get_children() { return [...this.kids]; }
    insert_child_below(c) { this.kids.push(c); }
    get_n_children() { return this.kids.length; }
    remove_child(c) { this.kids = this.kids.filter(k => k !== c); }
    get_clip() { return this.clip; }
    destroy() {}
}
const Clutter = { Clone: class extends Actor { constructor(p) { super(); this.source = p.source; } } };
const container = new Actor();
const global = {
    workspace_manager: { get_active_workspace_index: () => 0 }, screen: {}, window_manager: {}, display: {},
    desklet_container: container, get_window_actors: () => [],
};
const Main = { deskletContainer: { actor: container } };
const cut = (from, to) => { let i = src.indexOf(from), j = src.indexOf(to, i); ok(i > 0 && j > i, 'found ' + from); return src.slice(i, j); };
const code = cut('const DESKLET_REACH', 'class CloneManager') + src.slice(src.indexOf('class CloneManager'), src.indexOf('\n}\n', src.indexOf('class CloneManager')) + 3);
const CloneManager = new Function('Meta', 'Clutter', 'Main', 'global', 'SignalManager', `
    let cloneCount = 0;
    const debugMsg = () => {}, cloneWindowsForBackground = () => {}, cloneWindowsForBackgroundNow = () => {},
        cancelWindowCloneUpdate = () => {}, destroyAllWindowsClones = () => {}, stopArtifactMitigationGuard = () => {};
    ${code}
    CloneManager.prototype._setupWindowListeners = () => {};
    return CloneManager;`)(Meta, Clutter, Main, global, { SignalManager: Signals });

// as on the desktop: the clip is the sampled rectangle, 60 px wider all round than the glass one sees
const glass = (x, y, w, h) => new Actor(0, 0, 1366, 768, {
    has_clip: true, clip: [x - 60, y - 60, w + 120, h + 120], _blurCinnamonGroup: new Actor(),
    _blurCinnamonViewport: { _blurCinnamonVisibleRect: [x, y, w, h] },
});
const clock = new Actor(25, 68, 302, 107, { _delegate: {} }), card = new Actor(536, 58, 302, 80, { _delegate: {} });
const ownGlass = new Actor(0, 0, 1366, 768);             // the glass of the desklets, in the same container
container.kids = [ownGlass, clock, card];

const m = new CloneManager();
const dock = glass(328, 708, 710, 50), bar = glass(557, 6, 252, 34), menu = glass(600, 200, 300, 300);
for (const g of [dock, bar, menu]) m.addBackground(g, null, false);
const shown = g => g._blurCinnamonDeskletClone.visible;
redraw();
ok(!shown(dock), 'the dock has no widget near it');
ok(!shown(bar), 'the card 18 px under the bar is not behind it');
ok(!shown(menu), 'a menu over free desktop');

menu._blurCinnamonViewport._blurCinnamonVisibleRect = [600, 100, 300, 300];
m.backgroundClipChanged(menu);
ok(laters.length === 1, 'the check waits for the redraw');
m.backgroundClipChanged(menu);
ok(laters.length === 1, 'and runs once per frame');
redraw();
ok(shown(menu), 'the menu now opens over the card');

flips = 0;
m.backgroundClipChanged(menu); redraw();
ok(flips === 0, 'nothing is touched when nothing changed');

clock.y = 650; clock.x = 230; m._signalManager.emit(clock, 'notify::allocation'); redraw();
ok(shown(dock), 'a widget dragged next to the dock');
container.kids = [ownGlass, card]; m._signalManager.emit(container, 'actor-removed', clock); redraw();
ok(!shown(dock), 'and removed again');
ok(!m._signalManager.all.some(s => s[0] === clock), 'its signals are gone');
const fresh = new Actor(700, 650, 300, 90, { _delegate: {} });
container.kids.push(fresh); m._signalManager.emit(container, 'actor-added', fresh); redraw();
ok(shown(dock), 'a new widget there');
fresh._v = false; m._signalManager.emit(fresh, 'notify::visible'); redraw();
ok(!shown(dock), 'a hidden one does not count');

// raised desklets paint the glass: a clone of them in it would paint for ever
m.raiseDeskletBackground(glass(0, 0, 0, 0));
ok(![dock, bar, menu].some(shown), 'raised desklets are in no glass, at once');
m.backgroundClipChanged(menu); redraw();
ok(![dock, bar, menu].some(shown), 'also not after a later check');
m.lowerDeskletBackground(glass(0, 0, 0, 0));
ok(shown(menu) && !shown(dock) && !shown(bar), 'lowered: back where they were');
card.y = 30; m._signalManager.emit(card, 'notify::allocation'); redraw();
ok(shown(bar), 'a card pushed under the bar is seen through it');

const unclipped = new Actor(0, 0, 1366, 768, { _blurCinnamonGroup: new Actor() });
m.addBackground(unclipped, null, false); redraw();
ok(shown(unclipped), 'glass without a rectangle keeps the clone');
m.destroy();
ok(m._signalManager.all.length === 0 && m._backgrounds.length === 0, 'disabling leaves nothing');

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
