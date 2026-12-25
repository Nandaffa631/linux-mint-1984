// The floating top bar: a content-sized glass pill 6 px below the screen edge that moves. It springs
// in from above, leans towards the pointer, dips when pressed, widens on a spring, and a highlight
// glides between its items. Mac Dock FX owns its geometry; Centered Cinnamon Dock leaves it alone
// (setting "lgFloating"). Nothing runs while it is still.
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Main = imports.ui.main;
const PanelLoc = imports.ui.panel.PanelLoc;
const { Spring, Stretch } = require('./spring');
const Maths = require('./maths');

const PADDING = 12;         // glass left and right of the items
const LEAN = 2;             // px towards the pointer
const PRESS_SCALE = 0.94;   // of a pressed item
const PILL_INSET = 3;       // highlight distance from the bar's top and bottom

var TopBar = class {
    constructor(ticker, sway, { gap = 6, floating = true } = {}) {
        this._ticker = ticker;
        this._sway = sway;
        this.gap = gap;
        this._floating = floating;
        this.panel = null;
        this._ids = [];
        this._items = new Map();    // applet actor -> {ids, press}
        this._width = new Spring('settle', 0, 0.3);
        this._enter = new Spring('menuOpen', 0, 0.2);   // px above the resting place
        this._leanX = new Spring('hover', 0, 0.05);
        this._dip = new Spring('press', 0, 0.05);
        this._pill = new Stretch();
        this._pillAlpha = new Spring('hover', 0, 0.004);
        this._pillActor = null;
        this._hovered = null;
        this._job = {};
        this._laterId = 0;
        this._releaseId = 0;
        this._pressed = null;
        this._inside = false;
        this._fullscreen = false;
        this._reserve = null;
        this._strip = null;
        this.onChildrenChanged = () => {};
    }

    enable() {
        this._managerIds = [
            [Main.panelManager, Main.panelManager.connect('panel-added', () => this._attach())],
            [Main.layoutManager, Main.layoutManager.connect('monitors-changed', () => { this._detach(); this._attach(); })],
        ];
        this._attach();
    }

    disable() {
        for (const [object, id] of this._managerIds || []) object.disconnect(id);
        this._managerIds = [];
        this._detach();
    }

    _connect(object, signal, handler) {
        this._ids.push([object, object.connect(signal, handler)]);
    }

    get floating() { return this._floating; }

    get _monitor() { return Main.layoutManager.primaryMonitor; }

    get _height() { return this.panel.height || this.panel.actor.height; }

    // Resting rectangle: menus anchor to this, not to the moving bar
    restBottom() {
        return this._monitor.y + (this._floating ? this.gap : 0) + (this.panel ? this.panel.actor.height : 0);
    }

    contains(actor) { return !!(this.panel && actor && this.panel.actor.contains(actor)); }

    _attach() {
        if (this.panel) return;
        const panel = Main.panelManager.panels.find(p => p && p.panelPosition === PanelLoc.top &&
            p.monitorIndex === Main.layoutManager.primaryIndex);
        if (!panel) return;
        this.panel = panel;
        const actor = panel.actor;
        if (this._floating) this._float();

        for (const box of this._boxes()) {
            this._connect(box, 'queue-relayout', () => this._queueMeasure());
        }
        this._connect(actor, 'destroy', () => {
            this._ids = this._ids.filter(([object]) => object !== actor);
            this._detach();
        });
        this._connect(actor, 'captured-event', (a, event) => this._captured(event));
        this._connect(actor, 'enter-event', () => this._pointerEntered());
        this._connect(actor, 'motion-event', () => this._pointerMoved());
        this._connect(actor, 'leave-event', () => this._pointerMoved());
        this._connect(actor, 'notify::visible', () => {
            if (this._strip) this._strip.visible = actor.visible;
            if (actor.visible) this.entrance();
            else this._pill && this._hidePill(true);
        });

        this._pillActor = new St.Widget({ style_class: 'lg-bar-pill', reactive: false, opacity: 0 });
        Main.uiGroup.add_child(this._pillActor);
        this._queueMeasure();
        this._measure();
        if (this._floating) this.entrance();
    }

    _float() {
        const panel = this.panel, actor = panel.actor;
        // one style, once: width and place are set on the actor, never through CSS
        this._oldStyle = actor.get_style();
        actor.add_style_class_name('lg-floating');
        actor.set_style(`border-radius: ${Math.floor(actor.height / 2)}px; padding: 0 ${PADDING}px; margin: 0; ` +
            'border: 1px solid transparent; box-shadow: none;');
        // Cinnamon re-places the panel on style, monitor and height changes: put ours back right after
        this._ownMove = Object.prototype.hasOwnProperty.call(panel, '_moveResizePanel');
        this._move = panel._moveResizePanel;
        panel._moveResizePanel = (...args) => {
            const result = this._move.apply(panel, args);
            this._layout();
            return result;
        };
        // The panel itself must not reserve space (it moves): an invisible row does, and never changes
        Main.layoutManager._chrome.modifyActorParams(actor, { affectsStruts: false });
        this._reserve = new St.Widget({ reactive: false, opacity: 0 });
        Main.layoutManager.addChrome(this._reserve,
            { affectsStruts: true, affectsInputRegion: false, visibleInFullscreen: false });
        // The gap above the bar still belongs to its items: a pointer thrown to the edge works
        this._strip = new St.Widget({ reactive: true });
        Main.layoutManager.addChrome(this._strip,
            { affectsStruts: false, affectsInputRegion: true, visibleInFullscreen: false });
        this._strip.connect('motion-event', () => { this._pointerMoved(); return Clutter.EVENT_STOP; });
        this._strip.connect('enter-event', () => this._pointerEntered());
        this._strip.connect('leave-event', () => this._pointerMoved());
        this._strip.connect('button-press-event', (a, event) => this._stripPress(event));
        this._strip.connect('button-release-event', (a, event) => this._stripRelease(event));
        this._fullscreen = this._coveredByFullscreen();
        this._connect(global.display, 'in-fullscreen-changed', () => this._fullscreenChanged());
    }

    _coveredByFullscreen() {
        return global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex);
    }

    // Cinnamon hides the bar under a fullscreen window without touching the actor (it only skips
    // painting it), so notify::visible says nothing: watch the display instead
    _fullscreenChanged() {
        const now = this._coveredByFullscreen();
        if (now === this._fullscreen) {
            this._queueMeasure();
            return;
        }
        this._fullscreen = now;
        if (now) this._rest();
        this._queueMeasure();
        if (!now) this.entrance();
    }

    // everything at rest and the highlight gone: it is our own actor, so it would stay painted
    _rest() {
        this._unpress();
        this._ticker.remove(this._job);
        this._inside = false;
        this._leanX.set(0);
        this._dip.set(0);
        this._enter.set(0);
        for (const [actor, item] of this._items) {
            item.press.set(1);
            actor.set_scale(1, 1);
        }
        this._hidePill(true);
        this._layout();
    }

    _detach() {
        const panel = this.panel;
        if (!panel) return;
        for (const [object, id] of this._ids) object.disconnect(id);
        this._ids = [];
        for (const item of [...this._items.keys()]) this._dropItem(item);
        this._ticker.remove(this._job);
        if (this._laterId) { Meta.later_remove(this._laterId); this._laterId = 0; }
        if (this._releaseId) { GLib.source_remove(this._releaseId); this._releaseId = 0; }
        this._pressed = null;
        this._pillActor.destroy();
        this._pillActor = null;
        this._hovered = null;
        this.panel = null;
        this._width.set(0);
        if (!this._floating || !this._reserve) return;
        for (const actor of [this._reserve, this._strip]) {
            Main.layoutManager.removeChrome(actor);
            actor.destroy();
        }
        this._reserve = this._strip = null;
        if (this._ownMove) panel._moveResizePanel = this._move;
        else delete panel._moveResizePanel;
        const bar = panel.actor;
        if (bar.is_finalized && bar.is_finalized()) return;
        bar.remove_style_class_name('lg-floating');
        bar.set_style(this._oldStyle);
        Main.layoutManager._chrome.modifyActorParams(bar, { affectsStruts: true });
        panel._moveResizePanel();
    }

    _boxes() { return [this.panel._leftBox, this.panel._centerBox, this.panel._rightBox]; }

    // ---- size ----
    _queueMeasure() {
        if (this._laterId) return;
        this._laterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            if (this.panel) this._measure();
            return false;
        });
    }

    _measure() {
        this._trackItems();
        this.onChildrenChanged();
        if (!this._floating) return;
        const widths = this._boxes().map(box => box.get_preferred_width(-1)[1]);
        const target = Maths.barWidth(widths, PADDING, this._monitor.width);
        if (!this._width.x) this._width.set(target);
        else this._width.to(target);
        this._layout();
        if (this._width.moving) this._animate();
    }

    _layout() {
        if (!this.panel || !this._floating || !this._width.x) return;
        const m = this._monitor, actor = this.panel.actor;
        const height = actor.height, width = Math.round(this._width.x);
        const rest = Maths.centredX(m.x, m.width, width);
        const x = rest + Math.round(this._leanX.x);
        const y = m.y + this.gap + Math.round(this._dip.x - this._enter.x);
        if (actor.width !== width) actor.set_size(width, height);
        if (actor.x !== x || actor.y !== y) actor.set_position(x, y);
        const reserved = this.gap + height + this.gap;
        if (this._reserve.width !== m.width || this._reserve.height !== reserved) {
            this._reserve.set_position(m.x, m.y);
            this._reserve.set_size(m.width, reserved);
        }
        if (this._strip.width !== width || this._strip.x !== rest) {
            this._strip.set_position(rest, m.y);
            this._strip.set_size(width, this.gap);
        }
        this._placePill();
    }

    // ---- motion ----
    _animate() {
        this._ticker.add(this._job, dt => this._step(dt));
    }

    _step(dt) {
        if (!this.panel) return false;
        const springs = [this._width, this._enter, this._leanX, this._dip, this._pillAlpha];
        for (const item of this._items.values()) springs.push(item.press);
        let busy = springs.map(s => s.step(dt)).some(Boolean);
        if (this._pill.step(dt)) busy = true;
        for (const [actor, item] of this._items) {
            if (actor.scale_x !== item.press.x) actor.set_scale(item.press.x, item.press.x);
        }
        if (this._floating) this._layout();
        else this._placePill();
        return busy;
    }

    // from above: at login and when the bar comes back after a fullscreen window
    entrance() {
        if (!this.panel || !this._floating) return;
        this._enter.set(this.panel.actor.height + this.gap + 2);
        this._enter.to(0);
        this._layout();
        this._animate();
    }

    _pointerEntered() {
        const [x, y] = global.get_pointer();
        if (!this._inside) {
            this._sway.kick(this.panel.actor, { x, y, amplitude: 4, bendY: 70, hang: [0, 1] });
            this._inside = true;
        }
        this._pointerMoved();
        return Clutter.EVENT_PROPAGATE;
    }

    _pointerMoved() {
        const [x, y] = global.get_pointer();
        const actor = this.panel.actor;
        const inside = x >= actor.x && x <= actor.x + actor.width && y >= this._monitor.y && y <= actor.y + actor.height;
        this._inside = inside;
        // while pressed the bar holds still, so the target does not slip from under the finger
        if (this._floating && !this._pressed)
            this._leanX.to(inside ? Maths.lean(x, this._monitor.x + (this._monitor.width - actor.width) / 2, actor.width, LEAN) : 0);
        this._hover(inside ? this._itemAtX(x) : null);
        this._animate();
        return Clutter.EVENT_PROPAGATE;
    }

    // ---- items: highlight pill and press ----
    _trackItems() {
        const present = new Set();
        for (const box of this._boxes()) {
            for (const actor of box.get_children()) {
                if (!(actor instanceof St.Widget)) continue;
                present.add(actor);
                if (this._items.has(actor)) continue;
                const item = { press: new Spring('press', 1, 0.001), ids: [] };
                item.ids.push(actor.connect('destroy', () => {
                    this._items.delete(actor);
                    if (this._hovered === actor) this._hovered = null;
                }));
                this._items.set(actor, item);
            }
        }
        for (const actor of [...this._items.keys()]) {
            if (!present.has(actor)) this._dropItem(actor);
        }
    }

    _dropItem(actor) {
        const item = this._items.get(actor);
        for (const id of item.ids) actor.disconnect(id);
        actor.set_scale(1, 1);
        this._items.delete(actor);
        if (this._hovered === actor) this._hovered = null;
    }

    _itemAtX(x) {
        for (const actor of this._items.keys()) {
            if (!actor.visible || actor.width < 4) continue;
            const [ax] = actor.get_transformed_position();
            const [aw] = actor.get_transformed_size();
            if (x >= ax && x < ax + aw) return actor;
        }
        return null;
    }

    _hover(actor) {
        if (!actor || this._fullscreen) {
            this._hidePill(false);
            return;
        }
        // positions are kept relative to the bar, so the pill rides along when the bar moves
        const left = actor.get_transformed_position()[0] - this.panel.actor.x;
        const right = left + actor.get_transformed_size()[0];
        if (this._pillAlpha.x < 0.05) this._pill.set(left, right);
        else this._pill.to(left, right);
        this._hovered = actor;
        this._pillAlpha.to(1);
    }

    _hidePill(now) {
        this._hovered = null;
        this._pillAlpha.to(0);
        if (now) {
            this._pillAlpha.set(0);
            if (this._pillActor) this._pillActor.opacity = 0;
        }
    }

    _placePill() {
        const pill = this._pillActor, bar = this.panel.actor;
        const alpha = Math.round(255 * Math.max(0, Math.min(1, this._pillAlpha.x)));
        pill.opacity = alpha;
        if (!alpha) return;
        Main.uiGroup.set_child_above_sibling(pill, null);
        const left = Math.max(3, this._pill.a.x), right = Math.min(bar.width - 3, this._pill.b.x);
        pill.set_position(Math.round(bar.x + left), Math.round(bar.y + PILL_INSET));
        pill.set_size(Math.max(1, Math.round(right - left)), bar.height - 2 * PILL_INSET);
    }

    _captured(event) {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            const [x, y] = event.get_coords();
            this._press(this._itemAtX(x), x, y);
        } else if (type === Clutter.EventType.BUTTON_RELEASE) {
            this._unpress();
        }
        return Clutter.EVENT_PROPAGATE;
    }

    _press(actor, x, y) {
        this._pressed = actor;
        if (actor) {
            actor.set_pivot_point(0.5, 0.5);
            this._items.get(actor).press.to(PRESS_SCALE);
        }
        this._dip.to(1);
        this._sway.kick(this.panel.actor, { x, y, amplitude: 3, bendY: 40, hang: [0, 1] });
        this._animate();
        // the release is grabbed by the menu that opens: let go on our own
        if (this._releaseId) GLib.source_remove(this._releaseId);
        this._releaseId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 140, () => {
            this._releaseId = 0;
            this._unpress();
            return GLib.SOURCE_REMOVE;
        });
    }

    _unpress() {
        if (this._releaseId) { GLib.source_remove(this._releaseId); this._releaseId = 0; }
        if (!this.panel) return;
        const item = this._items.get(this._pressed);
        if (item) item.press.to(1);
        this._pressed = null;
        this._dip.to(0);
        this._animate();
    }

    // A click in the gap above the bar goes to the item below it. The item is told on release: a menu
    // opened on press would be closed again by that same release landing outside it.
    _stripPress(event) {
        const [x, y] = event.get_coords();
        this._stripItem = this._itemAtX(x);
        if (!this._stripItem) return Clutter.EVENT_PROPAGATE;
        this._press(this._stripItem, x, y);
        return Clutter.EVENT_STOP;
    }

    _stripRelease(event) {
        const actor = this._stripItem;
        this._stripItem = null;
        const applet = actor && actor._applet;
        if (!applet || !applet._onButtonPressEvent) return Clutter.EVENT_PROPAGATE;
        applet._onButtonPressEvent(applet.actor, event);
        return Clutter.EVENT_STOP;
    }
};
