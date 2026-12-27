// The dock: one wave of magnification that follows the pointer on critically damped springs, press
// with a ripple in the glass, launch hop, sharp icons and running-app dots. Only visual transforms of
// the window-list icons, never their layout.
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
const MAX_FLOAT = 40;        // px between a floating dock and the screen edge
const CARRY = 0.5;           // of an icon width: the most the wave is carried along in one frame
const CARRY_TAU = 0.03;      // s, how fast the carried speed follows the pointer's
const CARRY_DONE = 5;        // px/s, a carried speed that has died out
const SUNK = 0.1;            // of the wave's rise: below this it counts as at rest

var Dock = class {
    constructor(ticker, sway) {
        this._ticker = ticker;
        this._sway = sway;
        this.applet = null;
        this._ids = [];               // [object, signal id]
        this._items = new Map();      // item actor -> {press, x, w, h}
        this._row = null;             // last good geometry of the icon row
        this._sharpened = new Set();  // icons loaded at high resolution
        this._hops = new Set();       // jobs of running launch hops
        this._layer = null;           // chrome layer for the running dots
        this._strip = null;           // the float under the dock, where the dock itself gets no events
        this._stripItem = null;
        this._dots = new Map();
        this._findId = 0;
        this._syncLaterId = 0;
        this._proto = null;
        this._animate = null;
        this._hovering = false;
        // the whole swell is these two: where the pointer is, and how far the wave has risen (0..1)
        this._at = new Spring('track', 0, 0.1);
        this._rise = new Spring('influence', 0, 0.001);
        this._pointerX = 0;           // at the last step inside
        this._speed = 0;              // px/s, the pointer's, smoothed: it carries the wave
        this._wave = 0;               // middle of the wave on the resting row; stays put while it sinks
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
        // The float under the dock belongs to its icons: a pointer thrown to the screen edge works
        this._strip = new St.Widget({ reactive: true, visible: false });
        Main.layoutManager.addChrome(this._strip,
            { visibleInFullscreen: false, affectsInputRegion: true, affectsStruts: false });
        for (const name of ['enter-event', 'motion-event', 'leave-event']) this._strip.connect(name, wake);
        this._strip.connect('button-press-event', (a, event) => this._stripPress(event));
        this._strip.connect('button-release-event', (a, event) => this._stripRelease(event));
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
        for (const actor of [this._layer, this._strip]) {
            if (!actor) continue;
            Main.layoutManager.removeChrome(actor);
            actor.destroy();
        }
        this._layer = this._strip = this._stripItem = null;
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
        // An icon that waits for its layout says x = 0, and every change of hover makes the icon left and
        // the one entered wait. Go by where such an icon last stood: taken for the first of the row, it
        // threw all the others sideways for a frame each time the pointer went from one icon to the next.
        const at = item => (item.has_allocation() || !this._items.has(item) ? item.x : this._items.get(item).x);
        return items.sort((p, q) => at(p) - at(q));
    }

    // ---- one look per burst of changes, just before the redraw ----
    _queueSync() {
        if (this._syncLaterId) return;
        this._syncLaterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._syncLaterId = 0;
            if (this.applet) {
                this._sharpen();
                this._syncDots();
                this._placeStrip();
                if (this._hovering) this._wake();   // a click elsewhere may have left the pointer behind
            }
            return false;
        });
    }

    // ---- the float under the dock ----
    // Only under a floating bottom dock that is fully there: a sinking one gives the edge back
    _placeStrip() {
        const panel = this.applet.panel, dock = panel.actor, monitor = panel.monitor;
        const [x, y] = dock.get_transformed_position();
        const top = Math.round(y + dock.height), gap = monitor.y + monitor.height - top;
        const wanted = panel.panelPosition === 1 && gap > 0 && gap <= MAX_FLOAT &&
            dock.visible && dock.scale_x > 0.01 && dock.opacity === 255;
        if (wanted) {
            this._strip.set_position(Math.round(x), top);
            this._strip.set_size(Math.round(dock.width), gap);
            if (!this._strip.visible) this._wake();   // the dock just came up: the pointer may be waiting there
        }
        this._strip.visible = wanted;
    }

    _itemAtX(x) {
        return this._itemActors(this.applet).find(item => {
            const [left] = item.get_transformed_position(), [width] = item.get_transformed_size();
            return x >= left - 1 && x < left + width + 1;
        }) || null;
    }

    // A click in the float goes to the icon above it
    _stripPress(event) {
        const item = this._itemAtX(event.get_coords()[0]);
        if (!item) return Clutter.EVENT_PROPAGATE;
        this._press(item, event);
        this._stripItem = item;
        item._delegate.onAppButtonPress(item, event);
        return Clutter.EVENT_STOP;
    }

    _stripRelease(event) {
        const item = this._stripItem;
        this._stripItem = null;
        this._release();
        if (!item || !this._itemActors(this.applet).includes(item)) return Clutter.EVENT_PROPAGATE;
        item._delegate.onAppButtonRelease(item, event);
        return Clutter.EVENT_STOP;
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
            // a translation keeps the dot on its icon between pixels, and lays nothing out again
            dot.translation_x = ix + iw / 2 - 2.5;
            dot.translation_y = Math.round(py + ph - 6);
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
            s = { press: new Spring('press', 1, 0.001), x: 0, w: 1, h: 1 };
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
            if (item) this._press(item, event);
        } else if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._release();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _press(item, event) {
        this._pressed = item;
        this._stripItem = null;
        this._state(item).press.to(PRESS_SCALE);
        const [x, y] = event.get_coords();
        this._sway.kick(this.applet.panel.actor, { x, y, amplitude: 4, bendY: 40, hang: [0, -1] });
        this._wake();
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
        // No swell until a rising dock is fully there. Its last small bounce may overlap the swell, because
        // below the pill the area ends at the screen edge, which does not move with the bounce.
        const dock = this.applet.panel.actor, strip = this._strip;
        const moving = dock.opacity < 255;
        const bottom = strip.visible ? strip.y + strip.height : wy + ph + 10;
        const inside = !moving && !(dragging && !this._pressed) &&
            px >= wx - w && px <= wx + pw + w &&
            py >= wy - h * (MAX_SCALE - 1) - 6 && py <= bottom;
        const entered = inside && !this._hovering;
        if (entered)
            this._sway.kick(dock, { x: px, y: py, amplitude: 4, bendY: -50, hang: [0, -1] });

        let busy = moving && dock.opacity > 0;
        // an icon added a moment ago has no size yet: it takes no part in the wave
        const sized = geom.filter(s => s.w > 1);
        const width = Math.max(1, ...sized.map(s => s.w)), reach = REACH * width;
        const first = sized.length ? sized[0].x + sized[0].w / 2 : 0;
        const last = sized.length ? sized[sized.length - 1].x + sized[sized.length - 1].w / 2 : 0;
        const rise = this._rise;
        if (entered) {
            // A wave at rest, or all but, rises in place. One still sinking glides on from where it is
            // drawn now.
            const gain = rise.x * (MAX_SCALE - 1);
            this._speed = 0;
            this._at.set(rise.x < SUNK ? px
                : wx + this._wave - gain * Maths.centreShift(this._wave, first, last, width, reach));
        } else if (inside) {
            // The spring alone would trail a gliding pointer by 40 ms, half an icon at speed. So the
            // wave is carried along, and the spring only closes what is left: a leap or a way back in.
            // Carried by a smoothed speed, not by each frame's travel: mouse events fall unevenly on
            // frames, and the icons would show it, and stop dead with the pointer.
            const most = CARRY * width;
            this._speed += ((px - this._pointerX) / dt - this._speed) * (1 - Math.exp(-dt / CARRY_TAU));
            this._at.x += Math.max(-most, Math.min(most, this._speed * dt));
            if (Math.abs(this._speed) < CARRY_DONE) this._speed = 0;
            else busy = true;   // still gliding: keep the frame clock instead of restarting it
        }
        rise.to(inside ? 1 : 0);
        if (rise.step(dt)) busy = true;
        const gain = rise.x * (MAX_SCALE - 1);
        if (inside) {
            this._pointerX = px;
            this._at.to(px);
            if (this._at.step(dt)) busy = true;
            this._wave = Maths.solvePointer(this._at.x - wx, gain, first, last, width, reach);
        }
        this._hovering = inside;
        const scales = geom.map(s => s.w > 1 ? 1 + gain * Maths.falloff(s.x + s.w / 2 - this._wave, reach) : 1);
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
        // drop its swell. And not above the pill or beside the row: the swell reaches there, events do not.
        const over = (x, y, width, height) => px >= x && px < x + width && py >= y && py < y + height;
        const heard = over(wx, wy, pw, ph) || (strip.visible && over(strip.x, strip.y, strip.width, strip.height));
        return busy || !!this._pressed || (inside && !heard);
    }

    _reset() {
        for (const item of this._items.keys()) {
            if (item.is_finalized && item.is_finalized()) continue;
            item.set_scale(1, 1);
            item.translation_x = 0;
        }
        this._items.clear();
        this._rise.set(0);
        this._speed = 0;
        this._hovering = false;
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
