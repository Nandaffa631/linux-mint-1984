// The dock: magnification on a critically damped spring, press with a ripple in the glass, launch hop,
// sharp icons and running-app dots. Only visual transforms of the window-list icons, never their layout.
const AppletManager = imports.ui.appletManager;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Main = imports.ui.main;
const { Spring } = require('./spring');
const Maths = require('./maths');

const APPLET_UUID = 'grouped-window-list@cinnamon.org';
const MAX_SCALE = 1.55;      // the icon right under the pointer
const REACH = 2.3;           // how many icon widths the swell reaches on each side
const PRESS_SCALE = 0.92;
const HOP_HEIGHT = 0.4;      // of the icon
const HOP_SECONDS = 0.38;
const RESTITUTION = 0.36;    // the small last rebound
const MAX_HOPS = 3;          // while waiting for the window

var Dock = class {
    constructor(ticker, sway) {
        this._ticker = ticker;
        this._sway = sway;
        this.applet = null;
        this._ids = [];               // [object, signal id]
        this._items = new Map();      // item actor -> {grow, press, x, w, h}
        this._row = null;             // last good geometry of the icon row
        this._sharpened = new Set();  // icons loaded at high resolution
        this._hops = new Set();       // jobs of running launch hops
        this._layer = null;           // chrome layer for the running dots
        this._dots = new Map();
        this._findId = 0;
        this._syncLaterId = 0;
        this._proto = null;
        this._animate = null;
        this._hovering = false;
        this._pressed = null;
        this._job = {};               // ticker key
        this.onAttached = () => {};
    }

    enable() { this._find(0); }

    disable() {
        if (this._findId) { GLib.source_remove(this._findId); this._findId = 0; }
        this._detach();
        this._unsharpen();
        for (const job of [...this._hops]) job.finish();
    }

    // ---- finding the window list (it may load after us, or be reloaded later) ----
    _find(tries) {
        const list = AppletManager.getRunningInstancesForUuid(APPLET_UUID);
        const found = list.find(a => a.panel && a.panel.panelPosition === 1) || list[0] || null;
        if (found && this._itemActors(found).length > 0) {
            this._attach(found);
            return;
        }
        // applets finish loading after extensions and give no signal for it: look a bounded number of times
        if (tries < 60) {
            this._findId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
                this._findId = 0;
                this._find(tries + 1);
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _connect(object, signal, handler) {
        this._ids.push([object, object.connect(signal, handler)]);
    }

    _attach(applet) {
        this.applet = applet;
        const actor = applet.actor, panel = applet.panel.actor;
        const wake = () => { this._wake(); return Clutter.EVENT_PROPAGATE; };
        const sync = () => this._queueSync();

        this._connect(actor, 'enter-event', wake);
        this._connect(actor, 'motion-event', wake);
        this._connect(actor, 'leave-event', wake);
        this._connect(actor, 'captured-event', (a, event) => this._captured(event));
        this._connect(actor, 'queue-relayout', sync);
        this._connect(actor, 'destroy', () => {      // the applet was reloaded: look for the new one
            this._ids = this._ids.filter(([object]) => object !== actor);
            this._detach();
            this._find(0);
        });
        for (const name of ['notify::y', 'notify::opacity', 'notify::scale-x', 'notify::visible', 'notify::allocation'])
            this._connect(panel, name, sync);
        const box = actor.get_parent();
        if (box) {
            for (const name of ['notify::scale-x', 'notify::translation-y', 'notify::opacity'])
                this._connect(box, name, sync);
        }
        // whatever changes which apps run
        for (const name of ['map', 'destroy', 'switch-workspace'])
            this._connect(global.window_manager, name, sync);
        this._connect(global.display, 'notify::focus-window', sync);
        this._connect(global.display, 'in-fullscreen-changed', sync);

        this._patchAnimate(this._itemActors(applet)[0]);
        this._layer = new St.Widget({ reactive: false });
        Main.layoutManager.addChrome(this._layer,
            { visibleInFullscreen: false, affectsInputRegion: false, affectsStruts: false });
        this._queueSync();
        this.onAttached();
    }

    _detach() {
        for (const [object, id] of this._ids) object.disconnect(id);
        this._ids = [];
        this._ticker.remove(this._job);
        this._reset();
        if (this._syncLaterId) { Meta.later_remove(this._syncLaterId); this._syncLaterId = 0; }
        if (this._proto) this._proto.animate = this._animate;
        this._proto = this._animate = null;
        if (this._layer) {
            Main.layoutManager.removeChrome(this._layer);
            this._layer.destroy();
            this._layer = null;
        }
        this._dots.clear();
        this.applet = null;
    }

    _itemActors(applet) {
        const items = [];
        for (const box of applet.actor.get_children()) {
            for (const child of box.get_children()) {
                if (child._delegate && child._delegate.groupState && child.visible) items.push(child);
            }
        }
        return items.sort((p, q) => p.x - q.x);
    }

    // ---- one look per burst of changes, just before the redraw ----
    _queueSync() {
        if (this._syncLaterId) return;
        this._syncLaterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._syncLaterId = 0;
            if (this.applet) {
                this._sharpen();
                this._syncDots();
                if (this._hovering) this._wake();   // a click elsewhere may have left the pointer behind
            }
            return false;
        });
    }

    // ---- running-app dots (in their own layer: the window list lays out every child it has) ----
    _syncDots() {
        if (!this._layer || !this.applet) return;
        const panel = this.applet.panel.actor, box = this.applet.actor.get_parent();
        if (!panel.visible || panel.scale_x <= 0.01 || panel.opacity === 0) {
            this._layer.hide();
            return;
        }
        this._layer.show();
        this._layer.opacity = Math.round(panel.opacity * (box ? box.opacity : 255) / 255);
        const [, py] = panel.get_transformed_position();
        const [, ph] = panel.get_transformed_size();
        const alive = new Set();
        for (const item of this._itemActors(this.applet)) {
            if (!(item._delegate.groupState.metaWindows.length > 0)) continue;
            alive.add(item);
            let dot = this._dots.get(item);
            if (!dot) {
                dot = new St.Widget({ style_class: 'lg-dock-dot', reactive: false });
                this._layer.add_child(dot);
                this._dots.set(item, dot);
            }
            const [ix] = item.get_transformed_position();
            const [iw] = item.get_transformed_size();
            dot.set_position(Math.round(ix + iw / 2 - 2.5), Math.round(py + ph - 6));
        }
        for (const [item, dot] of this._dots) {
            if (!alive.has(item)) {
                dot.destroy();
                this._dots.delete(item);
            }
        }
    }

    // ---- crisp magnification: load each icon at MAX_SCALE x its size but keep its layout size ----
    _sharpen() {
        for (const item of this._itemActors(this.applet)) {
            const icon = item._delegate.iconBox && item._delegate.iconBox.get_child();
            if (!(icon instanceof St.Icon)) continue;
            const size = icon.icon_size;
            if (size <= 0 || (icon._macHi && size === icon._macHi)) continue;
            const px = Math.round(size * global.ui_scale);
            icon._macBase = size;
            icon._macHi = Math.ceil(size * MAX_SCALE);
            icon.set_size(px, px);
            icon.icon_size = icon._macHi;
            if (!this._sharpened.has(icon)) {
                this._sharpened.add(icon);
                icon.connect('destroy', () => this._sharpened.delete(icon));
            }
        }
    }

    _unsharpen() {
        for (const icon of this._sharpened) {
            if (icon._macBase) icon.icon_size = icon._macBase;
            icon.set_size(-1, -1);
            delete icon._macHi;
            delete icon._macBase;
        }
        this._sharpened.clear();
    }

    // ---- magnification and press ----
    _wake() {
        if (this.applet) this._ticker.add(this._job, dt => this._step(dt));
    }

    _state(item) {
        let s = this._items.get(item);
        if (!s) {
            s = { grow: new Spring('magnify', 1, 0.001), press: new Spring('press', 1, 0.001), x: 0, w: 1, h: 1 };
            this._items.set(item, s);
        }
        return s;
    }

    _itemAt(actor) {
        for (let a = actor; a && a !== this.applet.actor; a = a.get_parent()) {
            if (a._delegate && a._delegate.groupState) return a;
        }
        return null;
    }

    _captured(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            const item = this._itemAt(event.get_source());
            if (item) {
                this._pressed = item;
                this._state(item).press.to(PRESS_SCALE);
                const [x, y] = event.get_coords();
                this._sway.kick(this.applet.panel.actor, { x, y, amplitude: 4, bendY: 40, hang: [0, -1] });
                this._wake();
            }
        } else if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._release();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _release() {
        if (!this._pressed) return;
        const s = this._items.get(this._pressed);
        if (s) s.press.to(1);
        this._pressed = null;
        this._wake();
    }

    _step(dt) {
        const items = this._itemActors(this.applet);
        if (!items.length) return false;
        const [px, py, mods] = global.get_pointer();
        const dragging = (mods & Clutter.ModifierType.BUTTON1_MASK) !== 0;
        // released outside the dock (drag, menu): the release event never reached us
        if (this._pressed && !dragging) this._release();

        // While the dock restyles, the window list reports bogus sizes for a frame: only trust a
        // finished allocation, else the icons "beat"
        const parent = items[0].get_parent();
        if (parent.has_allocation() && parent.width > 1 && !parent.needs_allocate) {
            const [wx, wy] = parent.get_transformed_position();
            this._row = { wx, wy, pw: parent.width, ph: parent.height };
        }
        if (!this._row) return false;
        const geom = items.map(item => {
            const s = this._state(item);
            if (item.has_allocation() && item.width > 1) Object.assign(s, { x: item.x, w: item.width, h: item.height });
            return s;
        });

        const { wx, wy, pw, ph } = this._row;
        const w = geom[0].w, h = geom[0].h;
        // no swell while the dock itself rises or sinks: the moving row would cross a resting pointer
        const dock = this.applet.panel.actor;
        const moving = !!dock.get_transition('y') || dock.opacity < 255;
        const inside = !moving && !(dragging && !this._pressed) &&
            px >= wx - w && px <= wx + pw + w &&
            py >= wy - h * (MAX_SCALE - 1) - 6 && py <= wy + ph + 10;
        if (inside && !this._hovering)
            this._sway.kick(dock, { x: px, y: py, amplitude: 4, bendY: -50, hang: [0, -1] });
        this._hovering = inside;

        let busy = moving && dock.opacity > 0;
        const scales = geom.map((s, i) => {
            s.grow.to(inside ? Maths.magnifyScale(px - (wx + s.x + s.w / 2), REACH * s.w, MAX_SCALE) : 1);
            if (s.grow.step(dt)) busy = true;
            return s.grow.x;
        });
        const shifts = Maths.spreadShifts(scales, geom.map(s => s.w));
        items.forEach((item, i) => {
            const s = geom[i];
            if (s.press.step(dt)) busy = true;
            item.set_pivot_point(0.5, 1.0);
            item.set_scale(scales[i] * s.press.x, scales[i] * s.press.x);
            item.translation_x = shifts[i];
        });
        this._syncDots();
        // At rest under a still pointer nothing ticks; the next motion event wakes us. Not while a button
        // is held: dragging an icon out hands every event to the drag, so nothing would tell the dock to
        // drop its swell.
        return busy || !!this._pressed;
    }

    _reset() {
        for (const item of this._items.keys()) {
            if (item.is_finalized && item.is_finalized()) continue;
            item.set_scale(1, 1);
            item.translation_x = 0;
        }
        this._items.clear();
        this._row = null;
        this._pressed = null;
    }

    // ---- launch hop (replaces the window list's small pulse) ----
    _patchAnimate(item) {
        if (this._proto || !item) return;
        const proto = Object.getPrototypeOf(item._delegate);
        if (!proto || typeof proto.animate !== 'function') return;
        this._proto = proto;
        this._animate = proto.animate;
        const dock = this;
        proto.animate = function () { dock._hop(this); };
    }

    _hop(group) {
        const icon = group.iconBox;
        if (!icon || group._macHopping) return;
        group._macHopping = true;
        const before = group.groupState.metaWindows.length;
        const height = Math.max(16, icon.height) * HOP_HEIGHT;
        let t = 0, hops = 0, last = false;
        const job = {};
        job.finish = () => {
            this._ticker.remove(job);
            this._hops.delete(job);
            group._macHopping = false;
            if (icon.get_stage()) icon.translation_y = 0;
        };
        this._hops.add(job);
        this._sway.kick(this.applet.panel.actor, { bendY: 60, hang: [0, -1] });
        this._ticker.add(job, dt => {
            if (!icon.get_stage()) { job.finish(); return false; }
            t += dt;
            const seconds = last ? HOP_SECONDS * Math.sqrt(RESTITUTION) : HOP_SECONDS;
            icon.translation_y = -Maths.hop(t, last ? height * RESTITUTION : height, seconds);
            if (t < seconds) return true;
            t = 0;
            if (last) { job.finish(); return false; }
            hops++;
            const opened = group.groupState && group.groupState.metaWindows.length > before;
            if (opened || hops >= MAX_HOPS) last = true;
            return true;
        });
    }
};
