#!/usr/bin/cjs
// Notification banners and panel tooltips of mac-dock-fx, without a shell: the real functions cut out of
// extension.js, driven by the real ticker on a fake clock with late frames.  cjs tests/banners.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const here = GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null);
const read = path => imports.byteArray.toString(GLib.file_get_contents(here + '/../' + path)[1]);
const dir = 'extensions/mac-dock-fx@liquid-glass/';
const src = read(dir + 'extension.js');

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}

// ---- just enough shell ----
let effects = true, errors = [], clock = 100, timeline = null, laters = [], removedSources = [];
let pointer = [500, 700];
const global = {
    settings: { get_boolean: () => effects },
    logError: e => errors.push(String(e)),
    get_pointer: () => [...pointer, 0],
};
const { Spring, tween } = new Function(read(dir + 'spring.js') + '; return { Spring, tween };')();
const Ticker = new Function('imports', 'global', read(dir + 'ticker.js') + '; return Ticker;')(imports, global);
const newTicker = () => new Ticker({
    now: () => clock,
    makeTimeline: () => (timeline = {
        connect(sig, fn) { this.fn = fn; return 1; }, disconnect() { this.fn = null; },
        start() {}, stop() { if (timeline === this) timeline = null; },
    }),
});
const frame = (ms = 1000 / 60) => {
    clock += ms / 1000;
    if (timeline && timeline.fn) timeline.fn();
    const run = laters; laters = []; run.forEach(f => f());
};
const frames = (n, ms) => { for (let i = 0; i < n; i++) frame(ms); };

class Actor {
    constructor(more = {}) {
        Object.assign(this, {
            opacity: 255, scale_x: 1, scale_y: 1, translation_x: 0, translation_y: 0, x: 0, y: 0, width: 360, visible: false,
            child: null, parent: null, kids: [], handlers: new Map(), nextId: 1, dead: false,
        }, more);
    }
    set_scale(x, y) { this.scale_x = x; this.scale_y = y; }
    set_pivot_point(x, y) { this.pivot = [x, y]; }
    set_position(x, y) { this.x = x; this.y = y; }
    remove_all_transitions() {}
    ease() { throw new Error('the wall clock ease must not run'); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    get_parent() { return this.parent; }
    get_children() { return this.kids; }
    add(kid) { this.kids.push(kid); kid.parent = this; return kid; }
    connect(sig, fn) { const id = this.nextId++; this.handlers.set(id, [sig, fn]); return id; }
    disconnect(id) { this.handlers.delete(id); }
    emit(sig) { for (const [s, fn] of [...this.handlers.values()]) if (s === sig) fn(this); }
    is_finalized() { return this.dead; }
    destroy() { this.emit('destroy'); this.dead = true; }
    get_transformed_position() { return [this.x, this.y]; }
    get_transformed_size() { return [this.width, 48]; }
    get_preferred_size() { return [0, 0, 80, 24]; }
}

// Cinnamon's tray, the parts the banner takes part in (js/ui/messageTray.js)
const State = { HIDDEN: 0, SHOWING: 1, SHOWN: 2, HIDING: 3 };
const MessageTray = { State };
let log = [];
class Tray {
    constructor() {
        this._notificationBin = new Actor();
        this._notificationState = State.HIDDEN;
        this._notification = null;
        this.queue = [];
        this.expired = false;
    }
    notify(n) {
        if (this._notification === n) this._updateShowingNotification();
        else this.queue.push(n);
        this._updateState();
    }
    _updateState() {
        if (this._notificationState === State.HIDDEN && this.queue.length) this._showNotification();
        else if (this._notificationState === State.SHOWN && this.expired) this._hideNotification();
    }
    _showNotification() {
        this._notification = this.queue.shift();
        this._notificationBin.child = this._notification.actor;
        this._notificationBin.opacity = 0;
        this._notificationBin.show();
        this.expired = false;
        this._updateShowingNotification();
    }
    _updateShowingNotification() {}
    _showNotificationCompleted() {
        this._notificationState = State.SHOWN;
        log.push('shown ' + this._notification.name);
    }
    _hideNotification() {
        this._notificationState = State.HIDING;
        this._notificationBin.ease({ y: 0, opacity: 0, duration: 200, onComplete: () => {
            this._hideNotificationCompleted();
            this._updateState();
        } });
    }
    _hideNotificationCompleted() {
        log.push('hidden ' + this._notification.name);
        this._notificationState = State.HIDDEN;
        this._notificationBin.hide();
        this._notificationBin.child = null;
        this._notification = null;
    }
    expire() { this.expired = true; this._updateState(); }
}
const note = name => ({ name, actor: new Actor() });

// Blur Cinnamon: hooks on the prototypes, there before the extension
let blurHides = 0, blurTipHides = 0;
const cinnamonHide = Tray.prototype._hideNotification;
Tray.prototype._hideNotification = function () { blurHides++; cinnamonHide.call(this); };

function Tooltip() {}
Tooltip.prototype.hide = function () { blurTipHides++; this._tooltip.hide(); this.visible = false; };
function PanelItemTooltip(item, orientation = 3) {
    this.item = item;
    this._panelItem = { actor: item };
    this.orientation = orientation;
    this._tooltip = new Actor();
}
PanelItemTooltip.prototype = Object.create(Tooltip.prototype);
PanelItemTooltip.prototype.set_text = function (text) { this.text = text; };
PanelItemTooltip.prototype.show = function () {
    if (!this.text || !this.mousePosition) return;
    this._tooltip.set_position(this.mousePosition[0] - 40, 690);
    this._tooltip.show();
    this.visible = true;
};
const stockShow = PanelItemTooltip.prototype.show, stockText = PanelItemTooltip.prototype.set_text;
const Tooltips = { Tooltip, PanelItemTooltip };

let regions = [];
const Main = {
    animations_enabled: true,
    messageTray: null,
    layoutManager: { _chrome: { modifyActorParams: (actor, params) => regions.push([actor, params]) } },
};
const Meta = { LaterType: { BEFORE_REDRAW: 0 }, later_add: (t, fn) => laters.push(fn) };
const Clutter = { EVENT_PROPAGATE: false, PickMode: { REACTIVE: 1 } };
const St = { Side: { TOP: 0, RIGHT: 1, BOTTOM: 2, LEFT: 3 } };
const fakeGLib = { get_monotonic_time: () => clock * 1e6, source_remove: id => removedSources.push(id) };
let kicks = [];
const sway = { kick: (actor, how) => kicks.push(how) };

const cut = (from, to) => {
    const i = src.indexOf(from), j = to ? src.indexOf(to, i) : src.length;
    ok(i > 0 && j > i, 'found ' + from);
    return src.slice(i, j);
};
const code = cut('// ---- notification banners', '// ---- main menu opens') + cut('// ---- panel tooltips ----');
const fx = new Function('Main', 'Meta', 'MessageTray', 'Tooltips', 'Clutter', 'St', 'GLib', 'global', 'Spring', 'tween', `
    let ticker = null, sway = null, topBar = null, trayPatched = null, originalTooltipShow = null;
    ${code}
    return {
        set(t, s) { ticker = t; sway = s; },
        patchNotifications, unpatchNotifications, patchTooltips, unpatchTooltips,
        busy: () => bannerJob !== null,
    };`)(Main, Meta, MessageTray, Tooltips, Clutter, St, fakeGLib, global, Spring, tween);

let ticker, tray, bin;
function setup() {
    ticker = newTicker();
    fx.set(ticker, sway);
    Main.messageTray = tray = new Tray();
    bin = tray._notificationBin;
    fx.patchNotifications();
    log = []; kicks = []; regions = []; blurHides = 0; effects = true;
}
const teardown = () => { fx.unpatchNotifications(); ticker.stop(); };
const count = what => log.filter(l => l === what).length;
const atRest = () => bin.translation_x === 0 && bin.scale_x === 1 && bin.opacity === 255;
const idle = () => !ticker.busy && !ticker.running;
const look = () => [bin.translation_x, bin.scale_x, bin.opacity];

// runs until nothing moves; returns every frame's look
function run(ms) {
    const seen = [look()];
    for (let i = 0; i < 200 && ticker.busy; i++) { frame(typeof ms === 'function' ? ms(i) : ms); seen.push(look()); }
    return seen;
}
const largest = seen => [0, 1, 2].map(k => Math.max(...seen.slice(1).map((v, i) => Math.abs(v[k] - seen[i][k]))));

// ---- in ----
setup();
tray.notify(note('a'));
ok(bin.translation_x === 36 && bin.scale_x === 0.96 && bin.opacity === 0, 'starts 36 px right, 0.96, clear');
ok(bin.pivot[0] === 1 && bin.pivot[1] === 0, 'grows from the top right');
let t = 0;
while (bin.opacity < 255 && t < 500) { frame(); t += 1000 / 60; }
ok(t <= 141 + 1000 / 60, `opaque within 140 ms (${t.toFixed(0)})`);
ok(tray._notificationState === State.SHOWING && !log.length, 'not shown before it has arrived');
run(1000 / 60);
ok(atRest() && count('shown a') === 1 && tray._notificationState === State.SHOWN, 'arrives, completes once');
ok(idle(), 'nothing ticks afterwards');
ok(kicks.length === 1 && Object.keys(kicks[0]).join() === 'bendY' && kicks[0].bendY <= 90, 'one gentle bend of the glass');
ok(regions.length === 1 && regions[0][0] === bin && Object.keys(regions[0][1]).length === 0,
    'the input region is asked for once, where the banner rests');

// ---- update of a visible banner ----
const same = tray._notification;
tray.notify(same);
ok(atRest(), 'an update does not replay the entrance');
let seen = run(1000 / 60);
ok(seen.every(v => v[0] === 0 && v[1] === 1 && v[2] === 255), 'it stays still');
ok(count('shown a') === 2 && kicks.length === 1 && idle(), 'and re-arms the timeout once, without a kick');
ok(regions.length === 2, 'one input region per arrival');

// ---- out ----
tray.expire();
ok(blurHides === 1, "Blur's hook on the prototype runs");
ok(!Object.prototype.hasOwnProperty.call(bin, 'ease'), 'the bin has its own ease back');
bin.remove_all_transitions();
let n = 0, last = 0, faster = true, prevStep = 0;
while (ticker.busy && n < 100) {
    frame(1000 / 60);
    n++;
    if (ticker.busy && bin.visible) {
        const step = bin.translation_x - last;
        if (step < prevStep) faster = false;
        prevStep = step; last = bin.translation_x;
    }
}
ok(n >= 10 && n <= 12, `out in 180 ms (${n} frames)`);
ok(faster && last > 100, 'accelerating to the right');
ok(count('hidden a') === 1 && !bin.visible && bin.translation_x === 0 && bin.scale_x === 1 && bin.opacity === 0,
    'hidden once, transforms reset');
ok(idle(), 'idle when gone');
teardown();

// ---- late frames ----
function trace(ms) {
    setup();
    tray.notify(note('a'));
    const inn = run(ms);
    tray.expire();
    const out = run(ms);
    const result = { inn, out, shown: count('shown a'), hidden: count('hidden a') };
    teardown();
    return result;
}
const smooth = trace(1000 / 30), late = trace(100), mixed = trace(i => [16, 100, 16, 33, 100][i % 5]);
for (const [name, r] of [['100 ms frames', late], ['uneven frames', mixed]]) {
    for (const way of ['inn', 'out']) {
        // out: the last entry is the reset after hiding, not a step anyone sees
        const a = largest(way === 'out' ? r[way].slice(0, -1) : r[way]);
        const b = largest(way === 'out' ? smooth[way].slice(0, -1) : smooth[way]);
        ok(a.every((v, k) => v <= b[k] + 1e-9), `${name}, ${way}: no step beyond a 33 ms frame (${a} / ${b})`);
    }
    ok(r.shown === 1 && r.hidden === 1, name + ': completes once each way');
}
ok(late.inn.length >= smooth.inn.length && late.out.length >= smooth.out.length, 'late frames take longer, skip nothing');

// ---- a new banner while the old one leaves ----
setup();
tray.notify(note('a')); run(1000 / 60);
tray.expire(); frames(4);
tray.notify(note('b'));
ok(tray._notification.name === 'a' && tray._notificationState === State.HIDING, 'it waits for the old one');
run(1000 / 60);
ok(log.join() === 'shown a,hidden a,shown b' && atRest() && idle(), 'then comes in: ' + log.join());
teardown();

// ---- the leaving banner is updated: it comes back from where it is ----
setup();
const back = note('a');
tray.notify(back); run(1000 / 60);
tray.expire(); frames(8);
const half = look();
ok(half[0] > 20 && half[2] < 200, 'half way out');
tray.notify(back);
ok(Math.abs(bin.translation_x - half[0]) < 1e-9 && bin.opacity === half[2], 'no jump back');
run(1000 / 60);
ok(atRest() && count('shown a') === 2 && count('hidden a') === 0 && idle(), 'back, never hidden');
teardown();

// ---- an update and a hide during the entrance ----
setup();
const early = note('a');
tray.notify(early); frames(3);
const before = look();
tray.notify(early);
ok(look().join() === before.join(), 'an update mid-entrance restarts nothing');
run(1000 / 60);
ok(count('shown a') === 1, 'and it completes once');
teardown();

setup();
const quick = note('a');
tray.notify(quick); tray.notify(quick);
frame();
ok(kicks.length === 1, 'an update before the first frame kicks no second time');
teardown();

setup();
tray.notify(note('a')); frames(4);
const mid = look();
tray._hideNotification();
ok(look().join() === mid.join(), 'hide during the entrance starts where it is');
run(1000 / 60);
ok(log.join() === 'hidden a' && !bin.visible && idle(), 'hidden, never reported shown: ' + log.join());
teardown();

// ---- the notification actor destroyed mid-way ----
setup();
const doomed = note('a');
tray.notify(doomed);
doomed.actor.destroy();
bin.child = null;
frames(1);
ok(kicks.length === 0, 'no kick on a dead card');
run(1000 / 60);
ok(count('shown a') === 1 && atRest() && idle(), 'the state still moves on');
tray.expire(); run(1000 / 60);
ok(count('hidden a') === 1 && idle(), 'and it leaves');
teardown();

// ---- desktop effects off ----
setup();
effects = false;
tray.notify(note('a'));
ok(atRest() && count('shown a') === 1 && idle(), 'there at once');
ok(regions.length === 1, 'effects off: the input region too');
tray.queue.push(note('b'));
tray.expire();
ok(log.join() === 'shown a,hidden a,shown b' && atRest() && idle(), 'gone at once, next one up: ' + log.join());
teardown();
setup();
Main.animations_enabled = false;
tray.notify(note('a'));
ok(atRest() && count('shown a') === 1 && idle(), 'there at once with the main switch off');
Main.animations_enabled = true;
teardown();

// ---- disabled mid-way ----
setup();
tray.notify(note('a')); frames(3);
fx.unpatchNotifications();
ok(atRest() && count('shown a') === 1 && !fx.busy() && idle(), 'mid entrance: finished');
ok(regions.length === 1, 'and the input region is asked for');
ok(!Object.prototype.hasOwnProperty.call(tray, '_hideNotification') &&
   !Object.prototype.hasOwnProperty.call(tray, '_updateShowingNotification'), "Cinnamon's methods again");
setup();
tray.notify(note('a')); run(1000 / 60);
tray.expire(); frames(3);
fx.unpatchNotifications();
ok(count('hidden a') === 1 && bin.translation_x === 0 && bin.scale_x === 1 && !bin.visible && idle(),
    'mid exit: finished');

// ---- tooltips ----
ticker = newTicker();
fx.set(ticker, sway);
fx.patchTooltips();
effects = true;
const box = new Actor();
const item = () => {
    const a = box.add(new Actor({ width: 48 }));
    const tip = new PanelItemTooltip(a, St.Side.BOTTOM);
    tip.set_text('');
    a._delegate = { groupState: { tooltip: tip, appName: 'app', metaWindows: [] } };
    return [a, tip];
};
// the window list's hover menu: names the tooltip after its wait, and empties it again on leave
const open = tip => { tip.set_text('app'); tip.mousePosition = [500, 700]; tip.show(); };
const close = tip => { tip.set_text(''); tip.hide(); };
const [a1, t1] = item(), [a2, t2] = item(), [a3, t3] = item();
const label = t1._tooltip;
open(t1);
ok(label.opacity === 0 && label.scale_x === 0.94 && label.pivot.join() === '0.5,1', 'first one grows from 0.94');
let k = 0, sizes = [label.scale_x];
while (ticker.busy && k < 100) { frame(100); sizes.push(label.scale_x); k++; }
ok(label.opacity === 255 && label.scale_x === 1 && idle(), 'and lands');
ok(k >= 5, `late frames do not skip it (${k} frames)`);
open(t1);
ok(!ticker.busy, 'showing a visible one again is still');

const hidesBefore = blurTipHides;
t1.hide();
ok(blurTipHides === hidesBefore + 1, "Blur's hook on Tooltip's hide runs");
frame(50);
t2._showTimer = 7;
a2.emit('enter-event');
ok(t2._tooltip.visible && t2.text === 'app' && t2._tooltip.opacity === 255 && t2._tooltip.scale_x === 1 && !ticker.busy,
    'the neighbour on the dock is up at once, named, without motion');
ok(removedSources.includes(7) && t2._showTimer === null, "Cinnamon's wait is cancelled");
ok(a1.handlers.size === 0 && a3.handlers.size === 0 && a2.handlers.size === 3,
    'while one is up only its own icon is listened to');
close(t1); frame(250); open(t2);
ok(t2._tooltip.opacity === 255 && t2._tooltip.scale_x === 1 && !ticker.busy, "the window list's own show replays nothing");

t2.hide(); frame(200);
a3.emit('enter-event');
ok(!t3._tooltip.visible, 'after 150 ms the neighbour waits as usual');
ok([a1, a2, a3].every(a => a.handlers.size === 0), 'and the listening ends');
open(t3);
ok(ticker.busy && t3._tooltip.opacity === 0, 'and animates again');
t3.hide();
ok(idle() && t3._tooltip.opacity === 255 && t3._tooltip.scale_x === 1, 'hidden mid-way: reset');
t2.hide();   // never up: no new warm window
t1._tooltip.hide();

frame(500);
open(t1); frame();
t1._tooltip.destroy();
ok(idle(), 'destroyed mid-way: nothing keeps ticking');
effects = false;
frame(500);
open(t2);
ok(t2._tooltip.opacity === 255 && idle(), 'effects off: no motion');
t2.hide();
effects = true;
frame(500);

// an app with windows gets its preview, not a name
a3._delegate.groupState.metaWindows = [{}];
t3.set_text('');
open(t2); t2.hide(); frame(50);
a3.emit('enter-event');
ok(!t3._tooltip.visible && t3.text === '', 'no name over an app with windows');
a3._delegate.groupState.metaWindows = [];

// an ordinary applet keeps its own text
const plain = box.add(new Actor({ width: 48 }));
const plainTip = new PanelItemTooltip(plain, St.Side.BOTTOM);
plainTip.set_text('Sound');
plain._delegate = { _applet_tooltip: plainTip };
frame(500);
open(t2); t2.hide(); frame(50);
plain.emit('enter-event');
ok(plainTip._tooltip.visible && plainTip.text === 'Sound' && !ticker.busy, 'an applet neighbour is instant too');
plainTip.hide();

// one that brings its own show and hide (the eye) is left to animate itself
const eye = new PanelItemTooltip(new Actor(), St.Side.TOP);
eye.set_text('eye');
eye.mousePosition = [1, 1];
eye.show = function () { PanelItemTooltip.prototype.show.call(this); this._tooltip.opacity = 0; };
eye.hide = function () { Tooltip.prototype.hide.call(this); };
frame(500);
eye.show();
ok(eye._tooltip.visible && !ticker.busy && eye._tooltip.opacity === 0 && eye._tooltip.scale_x === 1,
    'its own show is not grown on top');
frame();
ok(eye._tooltip.opacity === 0, 'and nothing writes its opacity afterwards');
eye.hide();

// the dock's wave goes on moving under a name that is up: the name rides on its icon
const dock = new Actor();
const icon = (x, name) => {
    const a = dock.add(new Actor({ x, y: 720, width: 44, size: 44 }));
    // what a transformed actor reports: scaled from the bottom middle, then shifted
    a.get_transformed_position = () => [a.x + a.translation_x - a.width * (a.scale_x - 1) / 2,
                                        a.y - 48 * (a.scale_y - 1)];
    a.get_transformed_size = () => [a.width * a.scale_x, 48 * a.scale_y];
    const tip = new PanelItemTooltip(a, St.Side.BOTTOM);
    tip.set_text('');
    a._delegate = { groupState: { tooltip: tip, appName: name, metaWindows: [] } };
    return [a, tip];
};
// the dock's step: the scale first, then the shift
const wave = (a, scale, shift) => {
    a.set_scale(scale, scale);
    a.emit('notify::scale-y');
    a.translation_x = shift;
    a.emit('notify::translation-x');
};
const centre = a => a.get_transformed_position()[0] + a.get_transformed_size()[0] / 2;
const off = (a, l) => Math.abs(l.x + l.translation_x + 40 - centre(a));    // the label is 80 x 24
const above = (a, l) => a.get_transformed_position()[1] - (l.y + l.translation_y + 24);
const [d1, n1] = icon(500, 'one'), [d2, n2] = icon(544, 'two');
frame(500);
wave(d1, 1.55, -12); wave(d2, 1.2, 9);
open(n1); n1.hide(); frame(50);
d2.emit('enter-event');
const name = n2._tooltip;
ok(name.visible && off(d2, name) <= 1, 'the instant name starts over its icon');
let worst = 0, gap = 0;
for (let i = 1; i <= 15; i++) {
    wave(d2, 1.2 + 0.35 * i / 15, 9 - 9 * i / 15);
    worst = Math.max(worst, off(d2, name));
    gap = Math.max(gap, Math.abs(above(d2, name) - 8));
    frame();
}
ok(worst <= 1 && gap <= 1, `and stays on it while the wave moves (${worst.toFixed(1)}, ${gap.toFixed(1)} px)`);
ok(idle(), 'without ticking');
const seenAt = () => [name.x + name.translation_x, name.y + name.translation_y];
const beforeSecond = seenAt();
open(n2);      // the window list's own show, 250 ms after the crossing
ok(seenAt().every((v, i) => Math.abs(v - beforeSecond[i]) <= 1) && name.translation_x === 0 &&
   name.translation_y === 0, `no jump at the second show (${beforeSecond} / ${seenAt()})`);
ok(d2.handlers.size === 3 && name.handlers.size === 1, 'one set of listeners, not two');
wave(d2, 1.55, 3); d2.scale_x = d2.scale_y = 1.4; d2.emit('notify::scale-y');
ok(off(d2, name) <= 1 && Math.abs(above(d2, name) - 8) <= 1, 'a change of scale alone is followed');
wave(d2, 1.3, 6);
n1.hide();
ok(name.translation_x !== 0, "another tooltip's hide does not let it go");
close(n2);
ok(name.translation_x === 0 && name.translation_y === 0 && d2.handlers.size === 0 && name.handlers.size === 0,
    'hidden: let go and reset');
for (const [what, end] of [['label', () => n1._tooltip.destroy()], ['item', () => d2.destroy()]]) {
    frame(500);
    const [a, tip] = what === 'label' ? [d1, n1] : [d2, n2];
    open(tip); wave(a, 1.1, 2); frame();
    end();
    ok([...a.handlers.values()].every(([sig]) => sig === 'enter-event'), what + ' destroyed: nothing follows');
}
const [d3, n3] = icon(588, 'three');
frame(500);
open(n3); wave(d3, 1.5, 7);
fx.unpatchTooltips();
ok(n3._tooltip.translation_x === 0 && n3._tooltip.translation_y === 0 && d3.handlers.size === 0 &&
   n3._tooltip.handlers.size === 0, 'disabled: the followed name is let go');
fx.patchTooltips();

// ---- between two dock icons the name stays a moment ----
const list = new Actor({ x: 90, y: 715, width: 180 });   // the window list, and the box of its icons
const row = list.add(new Actor());
// what an event would hit: an icon, else the list, else the desktop
global.stage = { get_actor_at_pos: (mode, x, y) => {
    const inside = a => x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + 48;
    return row.kids.find(a => !a.dead && inside(a)) || (inside(list) ? list : new Actor());
} };
const spot = (x, name) => {
    const a = row.add(new Actor({ x, y: 720, width: 48, visible: true }));
    const tip = new PanelItemTooltip(a, St.Side.BOTTOM);
    tip.set_text('');
    a._delegate = { groupState: { tooltip: tip, appName: name, metaWindows: [] } };
    return [a, tip];
};
const [r1, h1] = spot(100, 'one'), [r2, h2] = spot(155, 'two'), [r3, h3] = spot(210, 'three');
const on = x => { pointer = [x, 740]; };
const up = tip => tip._tooltip.visible;
// Cinnamon hides on leave; the window list empties and hides again 50 ms later
const leaveTo = x => { on(x); h1.hide(); };
const startOnOne = () => { frame(500); on(124); open(h1); frames(12); };

startOnOne();
let hides = blurTipHides;
leaveTo(151);
ok(up(h1) && blurTipHides === hides, 'just left, between two icons: the name stays');
h2.hide(); h3.hide();   // Cinnamon hides names that were never up, after a relayout
ok(up(h1), "another icon's hide leaves it alone");
frames(3); close(h1);
ok(up(h1) && h1._tooltip.translation_x === 0 && h1.text === 'app', `and is not emptied 50 ms later (${h1.text})`);
let held = 3;
while (up(h1) && held < 30) { frame(); held++; }
ok(held >= 4 && held <= 6 && blurTipHides === hides + 3 && h1.text === '' && idle(), `gone after 80 ms (${held} frames)`);

startOnOne();
leaveTo(151); frame();
on(170); r2.emit('enter-event');
ok(!up(h1) && up(h2) && h2.text === 'two' && h2._tooltip.opacity === 255 && idle(),
    'the neighbour entered: the old name goes at once and the next is there');
h2.hide();

// the pointer is read ahead of the events: over the neighbour a frame before its enter-event
startOnOne();
leaveTo(151); frame();
on(170); frame();
ok(up(h1) && !up(h2), 'over the neighbour, not yet entered: the old name is still there');
h1.hide();
ok(up(h1), "also through the window list's second hide");
r2.emit('enter-event');
ok(!up(h1) && up(h2) && idle(), 'and swaps when it is');
h2.hide();
startOnOne();
leaveTo(151); frame();
on(170); frames(6);
ok(!up(h1) && idle(), 'no enter-event at all: gone when the hold ends');

startOnOne();
leaveTo(151); frame();
pointer = [151, 650]; frame();
ok(!up(h1) && idle(), 'gone at once when the pointer leaves the row from between them');

startOnOne();
leaveTo(80);
ok(!up(h1) && idle(), 'leaving past the end of the row hides at once');
startOnOne();
on(124); h1.hide();
ok(!up(h1), 'a press on the icon hides at once');
startOnOne();
leaveTo(151); frames(3); close(h1); on(146); r1.emit('enter-event'); frames(8);
ok(up(h1) && h1.text === 'app' && idle(), 'back on its own icon: it stays, named');
h1.hide();
ok(!up(h1), 'and hides as usual afterwards');
// the icon slid back under a resting pointer: no enter-event, so no leave-event would ever hide it
startOnOne();
leaveTo(151); frames(3); on(146); frames(8);
ok(!up(h1) && idle(), 'its own icon under a resting pointer, never entered: gone when the hold ends');

startOnOne();
leaveTo(151); r1.destroy(); h1._tooltip.destroy();
ok(idle(), 'destroyed while held: nothing ticks');
on(175); open(h2); frames(12); on(206); h2.hide();
ok(up(h2), 'held again');
on(230); open(h3);
ok(!up(h2) && up(h3), "another one's own show drops it");
h3.hide();
frame(500);
on(175); open(h2); frames(12); on(206); h2.hide();
fx.unpatchTooltips();
ok(!up(h2) && idle() && PanelItemTooltip.prototype.set_text === stockText, 'disabled while held: hidden, set_text restored');
fx.patchTooltips();
pointer = [500, 700];

frame(500);
open(t3); frame();
fx.unpatchTooltips();
ok(idle() && t3._tooltip.opacity === 255 && t3._tooltip.scale_x === 1, 'disabled mid-way: landed');
ok(PanelItemTooltip.prototype.show === stockShow && !Object.prototype.hasOwnProperty.call(PanelItemTooltip.prototype, 'hide'),
    'prototype restored');
ok([a1, a2, a3].every(a => a.handlers.size === 0), 'no handler left behind');

ok(errors.length === 0, 'no errors logged: ' + errors.join(' | '));
print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
