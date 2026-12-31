#!/usr/bin/cjs
// The dock under a moving pointer: the real dock.js and the real show and hide code of the dock patch
// on a made-up 60 Hz desktop that delivers pointer events only where X would. Both move on Clutter
// timelines; the stand-in calls them once a frame and can deliver a frame late.
//   cjs tests/dock-pointer.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const EXT = GLib.build_filenamev([GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null), '..', 'extensions']);
const read = f => imports.byteArray.toString(GLib.file_get_contents(`${EXT}/${f}`)[1]);
const W = 1366, H = 768;
function World({icons = 13, maximized = false, guard = false, up = true, position = 1, boxScale = true} = {}) {
    const w = {now: 0, ptr: [683, 300], buttons: 0, laters: [], timers: [], timelines: new Set(), stall: 0, unredirect: 0, chrome: new Set(), log: [], kicks: 0, rebuilds: 0, idles: 0};
    let ids = 0;
    class Actor {
        constructor(p = {}) { this.h = new Map(); this.kids = []; this.t = {}; Object.assign(this, {_x: 0, _y: 0, _w: 0, _h: 0, _o: 255, _v: true, sx: 1, sy: 1, tx: 0, ty: 0, reactive: false, parent: null}); for (const k in p) this[k] = p[k]; }
        connect(n, f) { this.h.set(++ids, [n, f]); return ids; }
        disconnect(id) { if (!this.h.delete(id)) throw new Error('unknown id'); }
        emit(n, ...a) { let r = false; for (const [s, f] of [...this.h.values()]) if (s === n) r = f(this, ...a) || r; return r; }
        prop(k, v, n) { if (this[k] === v) return; this[k] = v; this.emit('notify::' + n); if (n === 'y' || n === 'width') this.emit('notify::allocation'); }
        // like Clutter: 0 until the next layout
        get x() { return this.waits ? 0 : this._x; } set x(v) { this.prop('_x', v, 'x'); }
        get y() { return this._y; } set y(v) { this.prop('_y', v, 'y'); }
        get width() { return this._w; } set width(v) { this.prop('_w', v, 'width'); }
        get height() { return this._h; } set height(v) { this.prop('_h', v, 'height'); }
        get opacity() { return this._o; } set opacity(v) { this.prop('_o', Math.trunc(v), 'opacity'); }
        get visible() { return this._v; } set visible(v) { this.prop('_v', !!v, 'visible'); }
        get scale_x() { return this.sx; } get scale_y() { return this.sy; }
        get translation_x() { return this.tx; } set translation_x(v) { this.tx = v; }
        get translation_y() { return this.ty; } set translation_y(v) { this.ty = v; }
        show() { this.visible = true; } hide() { this.visible = false; }
        // Cinnamon's panel places itself anew when raised: at the screen edge, without the height offset
        raise_top() { if (this.name === 'panel' && position === 1) this.y = H - this._h; }
        set_position(x, y) { this.x = x; this.y = y; } set_size(a, b) { this.width = a; this.height = b; }
        set_scale(a, b) { if (this.sx !== a) { this.sx = a; this.sy = b; this.emit('notify::scale-x'); } }
        set_pivot_point() {}
        get_parent() { return this.parent; } get_children() { return this.kids; }
        add_child(c) { c.parent = this; this.kids.push(c); }
        contains(a) { for (; a; a = a.parent) if (a === this) return true; return false; }
        destroy() { this.emit('destroy'); this.dead = true; } has_allocation() { return !this.waits; } get needs_allocate() { return false; }
        has_style_class_name() { return false; }
        // no ease(): the dock may not go back to Clutter's wall clock
        remove_transition() {} remove_all_transitions() {}
        // geometry: boxes scale round their bottom centre
        get_transformed_position() {
            let chain = []; for (let a = this; a; a = a.parent) chain.push(a);
            let px = 0, py = 0;
            for (const a of chain) {
                if (a.pivot) { const cx = a._w / 2, cy = a._h; px = cx + (px - cx) * a.sx; py = cy + (py - cy) * a.sy; }
                else if (a.item && a === this) { px = a._w / 2 * (1 - a.sx); py = a._h * (1 - a.sy); }
                px += a._x + a.tx; py += a._y + a.ty;
            }
            return [px, py];
        }
        get_transformed_size() { let s = 1; for (let a = this; a; a = a.parent) s *= a.sx; return [this._w * s, this._h * s]; }
        get_preferred_width() { return [0, this === w.centre ? 670 : 0]; }
    }
    class Widget extends Actor {}
    class Icon extends Actor {}
    const Clutter = {EVENT_PROPAGATE: false, EVENT_STOP: true, ModifierType: {BUTTON1_MASK: 256}, EventType: {BUTTON_PRESS: 1, BUTTON_RELEASE: 2}, PickMode: {REACTIVE: 1}};
    Clutter.Timeline = class {
        connect(_, f) { this.f = f; return 1; }
        disconnect() { this.f = null; }
        start() { w.timelines.add(this); }
        stop() { w.timelines.delete(this); }
    };
    const Meta = {disable_unredirect_for_display: () => { w.unredirect++; }, enable_unredirect_for_display: () => { w.unredirect--; }, later_add: (_, f) => { w.laters.push({f}); return w.laters.length; }, later_remove: () => {}, LaterType: {BEFORE_REDRAW: 0}};
    const motion = w.motion = {animations_enabled: true, slow_down_factor: 1};
    const St = {Widget, Icon, Settings: {get: () => motion}};
    const clock = {get_monotonic_time: () => Math.round(w.now * 1e6)};
    const pw = 710, monitor = {x: 0, y: 0, width: W, height: H};
    const dock = w.dock = new Actor({_x: 328, _y: H - 50 - 10, _w: pw, _h: 50, reactive: true, name: 'panel'});
    const centre = w.centre = new Actor({_x: 20, _y: 1, _w: 670, _h: 50, pivot: boxScale}); dock.add_child(centre);
    const applet = new Actor({_w: 670, _h: 50, name: 'applet'}); centre.add_child(applet);
    const row = new Actor({_w: 670, _h: 50}); applet.add_child(row);
    w.items = [];
    for (let i = 0; i < icons; i++) {
        const it = new Actor({_x: i * 51.5, _w: 51.5, _h: 50, item: true, name: 'item' + i});
        it._delegate = {groupState: {metaWindows: [1], pressed: false}, iconBox: null, animate() {},
            onAppButtonPress() { it._delegate.groupState.pressed = true; },
            onAppButtonRelease() { if (it._delegate.groupState.pressed) w.log.push('activate ' + i); it._delegate.groupState.pressed = false; }};
        row.add_child(it); w.items.push(it);
    }
    const panel = w.panel = {actor: dock, panelPosition: position, panelId: 1, monitor, _leftBox: new Actor(), _centerBox: centre, _rightBox: new Actor()};
    if (position === 0) { dock._y = 0; }
    applet._applet = {on_panel_height_changed: () => { w.rebuilds++; }};
    const layoutManager = {addChrome: (a, p) => { a.chromeParams = p; w.chrome.add(a); }, removeChrome: a => { if (!w.chrome.delete(a)) throw new Error('not chrome'); }, primaryMonitor: monitor, primaryIndex: 0};
    const Main = {layoutManager, panelManager: {panels: [panel]}, uiGroup: new Actor()};
    const settings = {heightOffset: -10, autoHide: false, hideOnFullscreen: true, hoverPixels: 6, animationTime: 250, hideDelay: 2670, zoomEnabled: false, minWidth: 50, showIndicator: false};
    const Mainloop = {timeout_add: (ms, f) => { w.timers.push({id: ++ids, at: w.now + ms / 1000, ms, f}); return ids; }, source_remove: id => { w.timers = w.timers.filter(t => t.id !== id); }};
    const pick = w.pick = () => {
        const [x, y] = w.ptr;
        const hit = (a, x0, y0, ww, hh) => a.visible && x >= x0 && x < x0 + ww && y >= y0 && y < y0 + hh;
        for (const a of w.chrome) if (a.reactive && hit(a, a.x, a.y, a.width, a.height)) return a;
        if (dock.visible && dock.sx > 0) {
            for (const it of w.items) { const [ix, iy] = it.get_transformed_position(), [iw, ih] = it.get_transformed_size(); if (hit(it, ix, iy, iw, ih)) return it; }
            if (hit(dock, dock.x, dock.y, dock.width, dock.height)) return dock;
        }
        return null;
    };
    const global = w.global = {get_pointer: () => [...w.ptr, w.buttons], window_manager: new Actor(), display: new Actor(), ui_scale: 1, stage: {get_actor_at_pos: () => pick()}, logError: e => { throw e; }};
    // --- centered dock ---
    const src = read('centered-cinnamon-dock-patched.js');
    const grab = n => { const i = src.indexOf('\nfunction ' + n + '('); const j = src.indexOf('\n}\n', i); return src.slice(i, j + 3); };
    const names = ['lgWatchTick', 'showPanel', 'hidePanel', 'lgOutCubic', 'lgInCubic', 'lgInQuad', 'lgOutBack', 'lgEase', 'lgPlace', 'lgDrop',
        'lgStopEase', 'lgMoving', 'lgStartClock', 'lgStopClock', 'lgFrame', 'lgStopMotion', 'liquidGlassPop', 'lgSyncStrip', 'isMouseInTriggerZone', 'isMouseOverDockOrMenus', 'lgStillWatching', 'lgWake', 'lgIndicator', 'checkAndApplyStyle', 'lgRestY', 'lgWorkspaceSwitched'];
    const mk = new Function('imports', 'Clutter', 'St', 'Main', 'Mainloop', 'global', 'env', 'Meta', 'GLib',
        `let lgMoves = [], lgClock = null;
         let panelStates = env.states, isInEditMode = false, pointerWatcher = null, lgWakeIds = [1];
         const shouldApplyToPanel = () => true, getPanelSetting = (p, k) => env.settings[k], hasMaximizedOrFullscreenWindow = () => env.max(), hasActiveMenus = () => false,
         liquidGlassGameGuard = () => env.guard, resetAllAppletZoom = () => {}, getMonitorGeometry = () => env.monitor, applyStyle = () => env.applyStyle(), updateIndicator = () => {}, createIndicator = () => {};
         ${names.map(grab).join('\n')}
         return {lgWake, showPanel, hidePanel, lgWorkspaceSwitched, lgStopMotion, moves: () => lgMoves.length};`);
    const state = w.state = {isEnabled: true, isHidden: false, isHiding: false, isShowing: false, location: 'bottom', lastWidth: 710, lastHeight: 50, lgAppletHeight: 50, originalY: H - 50, previousWidth: 710};
    w.max = maximized;
    const env = {states: {1: state}, settings, monitor, guard, max: () => w.max,
        applyStyle: () => { const ty = H - 60; if (dock.y !== ty && !state.lgRising) dock.y = ty; }};
    const cd = w.cd = mk({ui: {panel: {PanelLoc: {top: 0, bottom: 1}}}}, Clutter, St, Main, Mainloop, Object.assign(Object.create(global), {stage: {get_actor_at_pos: () => pick(), get_children: () => [], toString: () => ''}}), env, Meta, clock);
    Main.uiGroup.get_children = () => [];
    // --- dock fx ---
    const mod = (f, req) => new Function('imports', 'require', 'global', read(`mac-dock-fx@liquid-glass/${f}.js`) + `; return {${f === 'dock' ? 'Dock' : f === 'ticker' ? 'Ticker' : f === 'spring' ? 'Spring, Stretch' : 'falloff, centreShift, solvePointer, spreadShifts, hop'}};`)(
        {gi: {Clutter, GLib, Meta, St}, ui: {appletManager: {getRunningInstancesForUuid: () => [w.applet]}, main: Main}}, req, global);
    const Sp = mod('spring'), M = mod('maths'), T = mod('ticker'), D = mod('dock', n => n === './spring' ? Sp : M);
    w.frames = 0;
    const ticker = w.ticker = new T.Ticker({now: () => w.now, makeTimeline: () => { const o = {connect: (_, f) => { o.f = f; return 1; }, disconnect() { o.f = null; }, start() { w.tl = o; }, stop() { if (w.tl === o) w.tl = null; }}; return o; }});
    w.applet = {panel, actor: applet};
    const fx = w.fx = new D.Dock(ticker, {kick: () => { w.kicks++; }});
    fx._patchAnimate = () => {};
    const step = fx._step.bind(fx); fx._step = dt => { w.steps = (w.steps || 0) + 1; return step(dt); };
    fx._attach(w.applet);
    if (!up) { state.isHidden = true; dock._o = 0; dock.sx = dock.sy = 0; }
    // pointer events: only inside the input region (the panel and the tracked chrome), like X does
    let over = null;
    const region = () => {
        const [x, y] = w.ptr, inr = a => x >= Math.round(a.x) && x < Math.round(a.x) + a.width && y >= Math.round(a.y) && y < Math.round(a.y) + a.height;
        if (dock.visible && dock.sx > 0 && inr(dock)) return true;
        for (const a of w.chrome) if (a.chromeParams.affectsInputRegion && a.visible && inr(a)) return true;
        return false;
    };
    const top = a => a && (applet.contains(a) ? applet : w.chrome.has(a) ? a : null);
    w.point = (moved, x, y) => {
        if (moved) w.ptr = [x, y];
        const a = region() ? pick() : null;
        if (a !== over) {
            for (const it of [over, a]) if (it && it.item) it.waits = true;   // the hover style asks for a new layout
            if (top(over)) top(over).emit('leave-event', {});
            if (top(a)) top(a).emit('enter-event', {});
            over = a;
        } else if (moved && top(a)) top(a).emit('motion-event', {});
    };
    w.button = down => {
        w.buttons = down ? 256 : 0;
        const a = region() ? pick() : null, ev = {type: () => down ? 1 : 2, get_coords: () => w.ptr, get_source: () => a, get_button: () => 1};
        w.eaten = false;
        if (!a) { w.log.push('window gets ' + (down ? 'press' : 'release')); return; }
        if (applet.contains(a)) { applet.emit('captured-event', ev); if (a.item) down ? a._delegate.onAppButtonPress() : a._delegate.onAppButtonRelease(); }
        else a.emit(down ? 'button-press-event' : 'button-release-event', ev);
    };
    w.frame = (x, y) => {
        w.now += w.stall || 1 / 60;
        w.stall = 0;
        const [ox, oy] = w.ptr;
        if (x !== undefined && (x !== ox || y !== oy)) for (let k = 1; k <= 4; k++) w.point(true, Math.round(ox + (x - ox) * k / 4), Math.round(oy + (y - oy) * k / 4));
        for (const t of w.timers.filter(t => t.at <= w.now + 1e-9).sort((a, b) => a.at - b.at)) {
            if (!w.timers.includes(t)) continue;
            if (t.f()) t.at = w.now + t.ms / 1000; else w.timers = w.timers.filter(q => q !== t);
        }
        for (const t of [...w.timelines]) if (w.timelines.has(t) && t.f) t.f();
        if (w.tl) { w.frames++; w.tl.f(); }
        for (const it of w.items) it.waits = false;                           // layout comes after the timelines
        const l = w.laters; w.laters = []; for (const q of l) q.f();
        w.point(false);
    };
    w.scales = () => w.items.map(i => i.sx);
    w.centreOf = i => 348 + w.items[i]._x + 25.75;
    // the scale an icon should have for the pointer where it is
    w.ideal = () => {
        const reach = 2.3 * 51.5, rest = i => w.items[i]._x + 25.75;
        const wave = M.solvePointer(w.ptr[0] - 348, 0.55, rest(0), rest(w.items.length - 1), 51.5, reach);
        return w.items.map((_, i) => 1 + 0.55 * M.falloff(rest(i) - wave, reach));
    };
    // where each icon is drawn: [left, right]
    w.boxes = () => w.items.map(it => { const [x] = it.get_transformed_position(), [wd] = it.get_transformed_size(); return [x, x + wd]; });
    w.addIcon = width => {
        const i = w.items.length, it = new Actor({_x: w.items[i - 1]._x + w.items[i - 1]._w, _w: width, _h: 50, item: true, name: 'item' + i});
        it._delegate = {groupState: {metaWindows: [1]}, iconBox: null, animate() {}};
        row.add_child(it); w.items.push(it); row.width += width;
        applet.emit('queue-relayout');
    };
    w.removeIcon = () => { const it = w.items.pop(); row.kids.pop(); row.width -= it._w; applet.emit('queue-relayout'); };
    w.big = () => { const s = w.scales(), m = Math.max(...s); return m < 1.02 ? '-' : s.indexOf(m) + ':' + m.toFixed(2); };
    w.under = () => Math.max(-1, Math.min(12, Math.floor((w.ptr[0] - 348) / 51.5)));
    w.run = (seconds, path) => { const n = Math.round(seconds * 60), a = [...w.ptr]; for (let i = 1; i <= n; i++) { const p = path ? path(i / n, a) : a; w.frame(Math.round(p[0]), Math.round(p[1])); if (w.each) w.each(); } };
    w.run(0.3);
    return w;
}
const to = (x, y) => (p, a) => [a[0] + (x - a[0]) * p, a[1] + (y - a[1]) * p];

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}
// what the swell does wrong: frames in which it stands still on the wrong icon, steps, and beats under a still pointer
function watch(w) {
    const r = {n: 0, frozen: 0, step: 0, flips: 0};
    let last = w.scales(), lp = [...w.ptr], dir = last.map(() => 0);
    w.each = () => {
        const s = w.scales(), id = w.ideal(), [x, y] = w.ptr;
        const inside = y >= 676 && y <= 768 && x > 304 && x < 1062 && w.dock.opacity === 255;
        const err = Math.max(...s.map((v, i) => Math.abs(v - (inside ? id[i] : 1))));
        const step = Math.max(...s.map((v, i) => Math.abs(v - last[i])));
        r.n++;
        if (err > 0.05 && step < 1e-6) r.frozen++;
        r.step = Math.max(r.step, step);
        const still = lp[0] === x && lp[1] === y;
        s.forEach((v, i) => {
            const q = v - last[i];
            if (!still) { dir[i] = 0; return; }
            if (Math.abs(q) < 0.004) return;
            if (dir[i] && Math.sign(q) !== dir[i]) r.flips++;
            dir[i] = Math.sign(q);
        });
        last = s; lp = [x, y];
    };
    return r;
}
let w, r;

// along the very bottom edge, where the dock itself gets no events
w = World(); w.run(0.3, to(450, 733)); w.run(0.3, to(450, 767)); w.run(0.5); r = watch(w);
w.run(1, to(850, 767));
ok(r.frozen === 0, `sliding along the edge after a pause: the swell froze in ${r.frozen} of ${r.n} frames`);
ok(w.big().startsWith(w.under() + ':'), `the big icon is under the pointer: ${w.big()}, pointer over ${w.under()}`);
r = watch(w); w.run(0.1, to(850, 750)); w.run(0.3);
ok(r.step < 0.06, `going up onto the pill does not jump (${r.step.toFixed(3)} per frame)`);
w.run(0.1, to(850, 767)); w.run(0.5); w.run(0.5, to(1300, 767)); w.run(1);
ok(w.big() === '-' && !w.ticker.running, 'leaving sideways along the edge: everything shrinks and stops');
w = World(); w.run(0.01, to(200, 767)); r = watch(w); w.run(1.5, to(1150, 767));
ok(r.frozen <= 5, `coming in from the side along the edge: ${r.frozen} of ${r.n} frames frozen`);

// slowly and straight up: no event tells the dock that the pointer has gone
for (const speed of [100, 400, 1500]) {
    w = World(); w.run(0.3, to(605, 733)); w.run(0.6); w.run(333 / speed, to(605, 400)); w.run(1.5);
    ok(w.big() === '-' && !w.ticker.running, `up and away at ${speed} px/s: ${w.big()}`);
}
// a resting pointer costs nothing, on the pill and in the float
for (const y of [733, 766]) {
    w = World(); w.run(0.3, to(605, y)); w.run(1); w.steps = 0; w.run(2);
    ok(w.steps === 0 && w.big() !== '-', `resting at y ${y}: ${w.steps} steps, ${w.big()}`);
}
// a click at the edge belongs to the icon above it
w = World(); w.run(0.3, to(605, 767)); w.run(0.5); w.log.length = 0; w.button(true); w.run(0.1); w.button(false); w.run(0.3);
ok(w.log.join() === 'activate ' + w.under(), 'a click at the edge: ' + w.log.join());
ok(w.kicks === 1, `the glass gives way to the press and not to the pointer: ${w.kicks} kicks`);

// coming up over a maximised window: one movement, no beating icons
w = World({maximized: true, up: false}); w.cd.lgWake(); r = watch(w); w.kicks = 0;
w.run(0.05, to(600, 767)); w.cd.lgWake(); w.run(1.5);
ok(r.flips === 0 && w.kicks === 0 && w.big() !== '-' && w.dock.y === 708, `the rise: ${r.flips} flips, ${w.kicks} kicks, ${w.big()}, y ${w.dock.y}`);
// resting anywhere on the dock or in its float keeps it
for (const y of [740, 757, 758, 760, 762, 767]) {
    w = World({maximized: true}); w.cd.lgWake(); w.run(0.3, to(605, y));
    let low = 255; w.each = () => { low = Math.min(low, w.dock.opacity); }; w.run(3.6);
    ok(low === 255, `resting at y ${y}: opacity fell to ${low}`);
}
// away: it does leave, after its delay
w = World({maximized: true}); w.cd.lgWake(); w.run(0.1, to(605, 740)); w.run(0.2, to(605, 400)); w.run(2.4);
ok(w.dock.opacity === 255, 'it waits before it leaves'); w.run(0.8);
ok(w.dock.opacity === 0, 'and then leaves');
// back while it sinks: it turns round where it is
for (const y of [740, 767]) for (const after of [0.03, 0.08]) {
    w = World({maximized: true}); w.cd.lgWake(); w.run(0.1, to(605, 740)); w.run(0.2, to(605, 400));
    while (!w.state.isHiding) w.frame(605, 400);
    w.run(after);
    let low = 255, jump = 0, ly = w.dock.y;
    w.each = () => { low = Math.min(low, w.dock.sx ? w.dock.opacity : 0); jump = Math.max(jump, Math.abs(w.dock.y - ly)); ly = w.dock.y; };
    w.run(1 / 60, to(605, y)); w.run(1.5);
    ok(low > 200 && jump < 4 && w.dock.opacity === 255 && w.dock.y === 708, `called back at y ${y}: opacity ${low}, step ${jump.toFixed(1)} px, y ${w.dock.y}`);
}
// another workspace: a dock hidden by a maximised window is back where there is none, and the other way round
w = World({maximized: true, up: false}); w.cd.lgWake(); w.run(0.5);
ok(w.dock.opacity === 0, 'hidden to begin with');
w.max = false; w.cd.lgWorkspaceSwitched(); w.run(1);
ok(w.dock.opacity === 255 && w.dock.sx === 1 && w.dock.y === 708, `on an empty workspace: opacity ${w.dock.opacity}, scale ${w.dock.sx}, y ${w.dock.y}`);
let lowest = 255; w.each = () => { lowest = Math.min(lowest, w.dock.opacity); }; w.cd.lgWorkspaceSwitched(); w.run(1); w.each = null;
ok(lowest === 255, `it does not blink between two empty ones (${lowest})`);
w.max = true; w.cd.lgWorkspaceSwitched(); w.run(1);
ok(w.dock.opacity === 0 && w.state.isHidden, 'and it leaves on one with a maximised window');
w.run(0.05, to(600, 767)); w.cd.lgWake(); w.run(1);
ok(w.dock.opacity === 255, 'where the edge still brings it up');
// in a game the dock stays away from a pointer resting at the edge
w = World({maximized: true, guard: true}); w.cd.lgWake(); w.run(0.1, to(605, 764)); w.run(6);
ok(w.dock.opacity === 0, 'gone in the game profile');
// ---- the rise and the sink run on delivered frames ----
// what a viewer sees of the dock, per frame, until it is still; frame `late` arrives `by` seconds after the last
function motion(start, late, by) {
    const w = World({maximized: true, up: start === 'hide'}), seen = [];
    if (start === 'show') { w.run(0.3); w.cd.showPanel(w.panel); }
    else { w.run(0.3); w.cd.hidePanel(w.panel); }
    const box = w.centre;
    for (let i = 0; i < 60; i++) {
        if (i === late) w.stall = by;
        w.frame(605, 300);
        seen.push([w.dock.y, w.dock.opacity, box.sx]);
    }
    return {w, seen};
}
const steps = seen => seen.slice(1).reduce((m, f, i) => f.map((v, k) => Math.max(m[k], Math.abs(v - seen[i][k]))), [0, 0, 0]);
for (const start of ['show', 'hide']) {
    for (const late of [1, 3, 8, 12]) {
        const slow = motion(start, late, 0.034).seen, stalled = motion(start, late, 0.15).seen;
        const a = steps(slow), b = steps(stalled);
        ok(b.every((v, k) => v <= a[k] + 1e-6), `${start}, frame ${late} 150 ms late: steps ${b.map(v => v.toFixed(2))} against ${a.map(v => v.toFixed(2))} at 33 ms`);
        ok(stalled.every((f, i) => f.every((v, k) => Math.abs(v - slow[i][k]) < 1e-6)), `${start}, frame ${late}: a 150 ms frame counts as a 34 ms one, both capped at 1/30`);
    }
    const {w: end, seen} = motion(start, -1);
    const want = start === 'show' ? [708, 255, 1] : [708 + 57, 0, 0.9];
    const rest = seen[start === 'show' ? 30 : 16];
    ok(rest.every((v, k) => Math.abs(v - want[k]) < 1e-6), `${start} ends at ${rest.map(v => v.toFixed(2))}, wanted ${want}`);
    ok(end.cd.moves() === 0 && end.timelines.size === 0 && end.unredirect === 0, `${start}: no timeline at rest (${end.timelines.size}, ${end.unredirect})`);
}
r = motion('show', -1).seen;
ok(Math.min(...r.map(f => f[0])) < 706 && Math.max(...r.map(f => f[2])) > 1.005, 'the spring overshoot is still there');
// half way down and back, at several depths: the first frame after the turn goes up from where it was seen
const rise = motion('show', -1).seen;
const normal = Math.max(...rise.slice(1).map((f, i) => Math.abs(f[0] - rise[i][0])));
for (const sunk of [0.08, 0.13, 0.18, 0.22]) {
    w = World({maximized: true}); w.run(0.3); w.cd.hidePanel(w.panel); w.run(sunk);
    const before = [w.dock.y, w.dock.opacity, w.centre.sx]; w.cd.showPanel(w.panel); w.frame(605, 300);
    const up = before[0] - w.dock.y;
    ok(up > 0 && up <= normal && w.dock.opacity >= before[1] && Math.abs(w.centre.sx - before[2]) < 0.03 && w.state.lgRising,
        `turning round ${sunk} s down: y ${before[0].toFixed(1)} to ${w.dock.y.toFixed(1)} (a rise steps ${normal.toFixed(1)} at most), opacity ${before[1]} to ${w.dock.opacity}`);
    w.run(1); ok(w.dock.y === 708 && w.dock.opacity === 255 && !w.state.lgRising && !w.state.isShowing && !w.state.isHiding, 'and arrives');
}
// stopped half way (disable, edit mode, a new screen layout): at rest, nothing ticks
for (const start of ['show', 'hide']) {
    w = World({maximized: true, up: start === 'hide'}); w.run(0.3); w.cd[start + 'Panel'](w.panel); w.run(0.08);
    w.cd.lgStopMotion();
    ok(w.cd.moves() === 0 && w.timelines.size === 0 && w.unredirect === 0 && w.dock.y === 708 && w.centre.sx === 1 &&
        !w.state.lgRising && !w.state.isShowing && !w.state.isHiding, `stopped during ${start}: y ${w.dock.y}, scale ${w.centre.sx}`);
    w = World({maximized: true, up: start === 'hide'}); w.run(0.3); w.cd[start + 'Panel'](w.panel); w.run(0.08);
    for (const a of [w.panel._leftBox, w.panel._centerBox, w.panel._rightBox, w.dock]) a.destroy();
    ok(w.cd.moves() === 0 && w.timelines.size === 0 && w.unredirect === 0, `destroyed during ${start}: ${w.cd.moves()} moves left`);
}
// the thin line of a dock that is already hidden stays when motion is stopped (edit mode); else it is cleared
w = World({maximized: true, up: false}); w.state.indicator = {opacity: 255}; w.cd.lgStopMotion();
ok(w.state.indicator.opacity === 255, `stopped while hidden: the line stays (${w.state.indicator.opacity})`);
w = World({maximized: true}); w.state.indicator = {opacity: 90}; w.cd.lgStopMotion();
ok(w.state.indicator.opacity === 0, `stopped while shown: no line (${w.state.indicator.opacity})`);
// with effects switched off it simply is there, or gone
w = World({maximized: true, up: false}); w.motion.animations_enabled = false; w.cd.showPanel(w.panel);
ok(w.dock.y === 708 && w.dock.opacity === 255 && w.timelines.size === 0 && !w.state.isShowing && !w.state.lgRising, 'no effects: shown at once');
w.cd.hidePanel(w.panel);
ok(w.dock.opacity === 0 && w.state.isHidden && w.timelines.size === 0, 'no effects: hidden at once');

// ---- the wave under a gliding pointer ----
const centre = (w, i) => Math.round(w.centreOf(i));
// follows a path and notes, per frame, what a viewer would see
function glide(w, seconds, path) {
    const seen = [];
    let last = w.scales();
    w.each = () => {
        const s = w.scales(), boxes = w.boxes(), x = w.ptr[0], peak = Math.max(...s);
        let overlap = 0;
        for (let i = 1; i < boxes.length; i++) overlap = Math.max(overlap, boxes[i - 1][1] - boxes[i][0]);
        const edge = Math.min(...boxes.map(([l]) => Math.abs(x - l)));   // to the nearest icon's edge
        seen.push({peak, edge, big: s.indexOf(peak), under: boxes.findIndex(([l, r]) => x >= l && x < r), overlap,
            step: Math.max(...s.map((v, i) => Math.abs(v - (last[i] ?? v))))});
        last = s;
    };
    w.run(seconds, path);
    w.each = null;
    return seen;
}
const most = (seen, key) => Math.max(...seen.map(f => f[key]));
for (const speed of [200, 400, 800]) for (const [from, dest] of [[0, 12], [12, 0]]) {
    // straight onto the pill and off along it: the wave is still rising when the glide starts
    w = World(); w.point(true, centre(w, from), 733); w.kicks = 0;
    const seen = glide(w, Math.abs(centre(w, dest) - centre(w, from)) / speed, to(centre(w, dest), 733));
    const late = seen.slice(9), right = late.filter(f => f.big === f.under).length / late.length;
    const peak = Math.min(...late.map(f => f.peak)), mean = late.reduce((p, f) => p + f.peak, 0) / late.length;
    print(`glide ${speed} px/s from ${from}: biggest is under the pointer in ${(right * 100).toFixed(1)}% of ${late.length} frames, ` +
        `peak ${peak.toFixed(3)} (mean ${mean.toFixed(3)}), step ${most(late, 'step').toFixed(3)}, overlap ${most(seen, 'overlap').toFixed(3)} px`);
    ok(right >= 0.95, `${speed} px/s: the biggest icon is under the pointer (${(right * 100).toFixed(1)}%)`);
    // Midway between two icons both are 1.488: reach 2.3 and 1.55 allow no more there
    ok(peak > 1.48 && mean > 1.5, `${speed} px/s: the wave does not flatten (${peak.toFixed(3)}, mean ${mean.toFixed(3)})`);
    ok(most(late, 'step') <= 0.12, `${speed} px/s: step ${most(late, 'step').toFixed(3)} per frame`);
    ok(most(seen, 'overlap') < 0.01, `${speed} px/s: icons overlap by ${most(seen, 'overlap').toFixed(2)} px`);
}
// turning round at speed
w = World(); w.run(0.1, to(centre(w, 1), 733)); w.run(0.5);
let seen = glide(w, 1.2, p => [centre(w, 1) + 320 - Math.abs((p * 960 % 640) - 320), 733]);
// the carried speed takes a moment to turn round: a pointer barely over the next icon, where both are
// as big, may still see the one it came from
let astray = seen.map((f, i) => f.big === f.under || (Math.abs(f.big - f.under) === 1 && f.edge <= 2) ? -1 : i).filter(i => i >= 0);
ok(most(seen, 'step') <= 0.12 && most(seen, 'overlap') < 0.01 && !astray.length,
    `reversing: astray in frames ${astray}, step ${most(seen, 'step').toFixed(3)}, overlap ${most(seen, 'overlap').toFixed(2)}`);
// leaving: it sinks where it was, although the pointer goes on
w = World(); w.run(0.1, to(centre(w, 3), 733)); w.run(0.5);
seen = []; w.each = () => { if (Math.max(...w.scales()) > 1.02) seen.push(w.scales().indexOf(Math.max(...w.scales()))); };
w.run(0.1, to(centre(w, 3), 500)); w.run(0.1, to(centre(w, 9), 500)); w.run(0.4); w.each = null;
ok(seen.length > 3 && seen.every(i => i === 3), `the wave sinks where it was: ${seen}`);
// entering at rest it rises in place; back while it sinks it glides on from where it is
w = World(); w.run(0.1, to(centre(w, 2), 733)); w.run(0.5); w.run(0.02, to(centre(w, 2), 500)); w.run(1);
w.point(true, centre(w, 10), 733); seen = glide(w, 0.3);
ok(seen.every(f => f.big === 10), `rises where the pointer came in: ${seen.map(f => f.big)}`);
w.run(0.02, to(centre(w, 10), 500)); w.run(0.05);
w.point(true, centre(w, 4), 733); seen = glide(w, 0.6);
ok(seen[0].big >= 8 && seen[seen.length - 1].big === 4 && seen.every((f, i) => !i || f.big <= seen[i - 1].big),
    `back while sinking it travels there: ${seen.map(f => f.big)}`);
// the same, but back where it left: it just rises again
w.run(0.02, to(centre(w, 4), 500)); w.run(0.05);
let low = Math.max(...w.scales());
w.point(true, centre(w, 4), 733); seen = glide(w, 0.6);
ok(low > 1.05 && low < 1.45 && seen[0].peak >= low - 0.01 && seen.every(f => f.big === 4) && most(seen, 'step') <= 0.12,
    `back in place while sinking: from ${low.toFixed(2)}, step ${most(seen, 'step').toFixed(3)}`);
// all but sunk counts as at rest: it rises where the pointer comes back and does not sweep across
w = World(); w.run(0.1, to(centre(w, 2), 733)); w.run(0.5); w.run(1 / 60, to(centre(w, 2), 500));
while (Math.max(...w.scales()) >= 1 + 0.55 * 0.09) w.frame(centre(w, 2), 500);
low = Math.max(...w.scales());
w.point(true, centre(w, 10), 733); seen = glide(w, 0.4);
ok(low > 1.001 && seen.every(f => f.big === 10), `all but sunk (${low.toFixed(3)}), back elsewhere: ${seen.map(f => f.big)}`);

// a real mouse: 125 events a second against 60 frames, and in the second case every fifth frame gets
// none, so the next one gets both lots. Then the pointer stops.
for (const lost of [0, 5]) for (const speed of [200, 400, 800]) {
    w = World(); w.point(true, centre(w, 0), 733); w.run(0.5);
    const a = centre(w, 0), b = centre(w, 12), seconds = (b - a) / speed;
    const at = t => Math.round(a + (b - a) * Math.min(1, t / seconds));
    const waves = [], rights = [];
    let event = 1, moving = true;
    for (let f = 1; f <= Math.ceil(seconds * 60); f++) {
        if (!lost || f % lost) for (; event * 0.008 <= f / 60; event++) w.point(true, at(event * 0.008), 733);
        w.frame();
        if (f <= 9) continue;
        waves.push(w.fx._wave);
        const s = w.scales();
        rights.push(s.indexOf(Math.max(...s)) === w.boxes().findIndex(([l, r]) => w.ptr[0] >= l && w.ptr[0] < r));
    }
    for (; event * 0.008 <= seconds + 0.008; event++) w.point(true, at(event * 0.008), 733);
    const stop = w.fx._wave;
    let far = stop, frames = 0;
    for (; w.ticker.running && frames < 120; frames++) { w.frame(); far = Math.max(far, w.fx._wave); }
    const right = rights.filter(Boolean).length / rights.length;
    // unevenness: how much the wave's step changes from frame to frame, against the step itself
    const d = waves.slice(1).map((v, i) => v - waves[i]);
    const uneven = Math.sqrt(d.slice(1).reduce((p, v, i) => p + (v - d[i]) ** 2, 0) / (d.length - 1)) / (speed / 60);
    print(`mouse at ${speed} px/s${lost ? ', frames without events' : ''}: under the pointer ${(right * 100).toFixed(1)}%, ` +
        `uneven ${uneven.toFixed(3)}, carries on ${(far - stop).toFixed(1)} px, settles ${(far - w.fx._wave).toFixed(1)} px back, still after ${frames} frames`);
    ok(right >= 0.95, `${speed} px/s, lost ${lost}: under the pointer ${(right * 100).toFixed(1)}%`);
    ok(uneven < (lost ? 0.6 : 0.15), `${speed} px/s, lost ${lost}: uneven ${uneven.toFixed(3)}`);
    ok(!w.ticker.running && frames < 45 && w.fx._speed === 0, `${speed} px/s: stops (${frames} frames)`);
}

// icons come and go, and differ by a pixel, while the wave is up
w = World(); w.run(0.1, to(centre(w, 11), 733)); w.run(0.5);
w.addIcon(52); w.run(0.05); seen = glide(w, 0.3);   // one frame for the relayout to wake the dock
ok(seen.every(f => f.big === 11) && most(seen, 'overlap') < 0.01 && w.scales()[13] > 1, `an icon added: ${w.big()}`);
w.removeIcon(); w.removeIcon(); w.run(0.05); seen = glide(w, 0.3);
ok(w.scales().length === 12 && w.scales().every(v => v >= 1 && v <= 1.55) && most(seen, 'overlap') < 0.01, `icons removed: ${w.big()}`);
w.run(0.1, to(605, 400)); w.run(1);
ok(w.big() === '-' && !w.ticker.running, 'and nothing keeps ticking');

// a window list on a top panel must never get a strip over the desktop; disabling leaves nothing
w = World({position: 0}); w.run(0.5, to(605, 20)); w.run(0.5, to(605, 400));
ok([...w.chrome].every(a => !a.reactive || !a.visible), 'no strip for a top panel');
w = World(); w.fx._detach();
ok(w.chrome.size === 0, 'nothing is left after disabling');

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
