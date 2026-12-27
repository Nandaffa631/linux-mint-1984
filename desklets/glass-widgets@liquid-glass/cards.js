// cards.js: what every widget card shares: can it be seen, and how it moves under the pointer.
// Shell objects are touched only inside functions, so covered() and Motion run under plain cjs too.

const GLib = imports.gi.GLib;

var SETTLE_MS = 350;        // windows are still animating when they announce a change

// ---- clear of the top bar ----------------------------------------------------------------------
// The floating bar needs air above the cards. All cards move down together, by what the highest one
// is missing, so cards that share a top edge stay aligned and no two get closer to each other.
function topShift(tops, limit) {
    return tops.length ? Math.max(0, limit - Math.min(...tops)) : 0;
}

// ---- can it be seen -----------------------------------------------------------------------------

// Is rect hidden under the union of the other rects? All are { x, y, width, height }.
function covered(rect, others) {
    let left = [rect];
    for (let o of others) {
        let next = [];
        for (let r of left) {
            let x0 = Math.max(r.x, o.x), x1 = Math.min(r.x + r.width, o.x + o.width);
            let y0 = Math.max(r.y, o.y), y1 = Math.min(r.y + r.height, o.y + o.height);
            if (x0 >= x1 || y0 >= y1) { next.push(r); continue; }
            // what sticks out above, below, left and right of the overlap
            if (y0 > r.y) next.push({ x: r.x, y: r.y, width: r.width, height: y0 - r.y });
            if (y1 < r.y + r.height) next.push({ x: r.x, y: y1, width: r.width, height: r.y + r.height - y1 });
            if (x0 > r.x) next.push({ x: r.x, y: y0, width: x0 - r.x, height: y1 - y0 });
            if (x1 < r.x + r.width) next.push({ x: x1, y: y0, width: r.x + r.width - x1, height: y1 - y0 });
        }
        left = next;
        if (!left.length) return true;
    }
    return false;
}

// Whether a desklet actor is on screen and not buried under windows. null while it is not laid out yet:
// measuring it then would force a layout whose sizes stick (a label kept the width of its first text).
function seen(actor) {
    if (!actor.mapped) return false;
    if (!actor.has_allocation()) return null;
    if (imports.ui.main.deskletContainer.isModal) return true;      // desklets raised above the windows
    let [x, y] = actor.get_transformed_position();
    let [width, height] = actor.get_transformed_size();
    if (!(width > 0 && height > 0)) return true;
    const Meta = imports.gi.Meta;
    let workspace = global.workspace_manager.get_active_workspace();
    let windows = [];
    for (let a of global.get_window_actors()) {
        let w = a.meta_window;
        if (!w || w.minimized || w.is_override_redirect() || w.get_window_type() === Meta.WindowType.DESKTOP) continue;
        if (w.is_on_all_workspaces() || w.get_workspace() === workspace) windows.push(w.get_frame_rect());
    }
    return !covered({ x, y, width, height }, windows);
}

// One listener on the window events for all cards, only while a card is there.
let cards = new Set(), signals = [], pending = 0;

function later() {
    if (pending) return;
    pending = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SETTLE_MS, () => {
        pending = 0;
        for (let fn of cards) {
            try { fn(); } catch (e) { global.logError('glass-widgets: ' + e); }
        }
        return GLib.SOURCE_REMOVE;
    });
}

// Calls fn after anything that can cover or uncover a card. Returns { check, undo }.
function watchDesktop(fn) {
    if (!cards.size) {
        let on = (object, names) => names.forEach(n => signals.push([object, object.connect(n, later)]));
        on(global.display, ['restacked', 'grab-op-end', 'in-fullscreen-changed', 'showing-desktop-changed']);
        on(global.window_manager, ['map', 'destroy', 'minimize', 'unminimize', 'size-changed', 'switch-workspace']);
    }
    cards.add(fn);
    later();
    return {
        check: later,
        undo() {
            cards.delete(fn);
            if (cards.size) return;
            for (let [object, id] of signals) object.disconnect(id);
            signals = [];
            if (pending) { GLib.source_remove(pending); pending = 0; }
        },
    };
}

// ---- values that glide ----------------------------------------------------------------------------

// Short ease-outs for what changes once in a while on a card (a cover, a bar). Time is summed from
// delivered frames, at most 1/30 s each. finish() lands everything at once, for a card nobody sees.
// env: frames(on) says it needs the frame clock or no longer does, now() in seconds.
var Glides = class {
    constructor(env) {
        this.env = env;
        this.list = new Map();          // key -> {t, secs, apply}
        this.running = false; this.t = 0;
    }

    // apply gets 0..1, the first one right away so the new value never shows before its glide
    go(key, ms, apply) {
        this.list.set(key, {t: 0, secs: ms / 1000, apply});
        apply(0);
        if (this.running) return;
        this.running = true;
        this.t = this.env.now();
        this.env.frames(true);
    }

    frame() {
        if (!this.running) return;
        let t = this.env.now(), dt = Math.max(0, Math.min(1 / 30, t - this.t));
        this.t = t;
        for (let [key, g] of this.list) {
            g.t += dt;
            let p = Math.min(1, g.t / g.secs);
            if (p === 1) this.list.delete(key);
            g.apply(1 - Math.pow(1 - p, 3));
        }
        this._rest();
    }

    // forgets a glide whose value has since been set directly
    drop(key) {
        this.list.delete(key);
        this._rest();
    }

    finish() {
        for (let g of this.list.values()) g.apply(1);
        this.list.clear();
        this._rest();
    }

    _rest() {
        if (this.list.size || !this.running) return;
        this.running = false;
        this.env.frames(false);
    }
};

// ---- how it moves -------------------------------------------------------------------------------

var PRESS = 0.97, LIFT = 1.012;

// Scale under the pointer and a sway after a drag, on two springs. The sway goes sideways rather than
// tilting: the glass behind a card is an upright rectangle and can follow scale and shift, not rotation.
// env: frames(on) starts or stops the frame clock, apply(scale, shift_px), now() in seconds.
var Motion = class {
    constructor(Spring, env) {
        this.env = env;
        this.scale = new Spring(420, 26, 1, 0.0004);
        this.shift = new Spring(170, 9, 0, 0.05);
        this.hovered = false; this.pressed = false; this.running = false; this.t = 0;
    }

    hover(on) {
        this.hovered = on;
        if (!on) this.pressed = false;
        this.aim();
    }

    press(on) {
        if (on === this.pressed) return;
        this.pressed = on;
        this.aim();
    }

    // vx: how fast the card was going sideways when it was let go (px/s). It swings on behind.
    sway(vx) {
        let kick = Math.min(180, Math.max(90, Math.abs(vx) * 0.1));      // peaks about 4 to 9 px
        this.shift.v = vx < 0 ? -kick : kick;
        this.start();
    }

    // Flat at once: a drag starts from the card as it is.
    reset() {
        this.hovered = this.pressed = false;
        for (let [s, rest] of [[this.scale, 1], [this.shift, 0]]) { s.target = s.x = rest; s.v = 0; }
        this.env.apply(1, 0);
        this.stop();
    }

    aim() {
        this.scale.target = this.pressed ? PRESS : this.hovered ? LIFT : 1;
        this.start();
    }

    start() {
        if (this.running) return;
        this.running = true;
        this.t = this.env.now();
        this.env.frames(true);
    }

    stop() {
        if (!this.running) return;
        this.running = false;
        this.env.frames(false);
    }

    frame() {
        let t = this.env.now(), dt = Math.max(0, Math.min(1 / 30, t - this.t));
        this.t = t;
        let a = this.scale.step(dt), b = this.shift.step(dt);
        this.env.apply(this.scale.x, this.shift.x);
        if (!a && !b) this.stop();
    }
};
