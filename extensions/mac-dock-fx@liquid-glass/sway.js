// The glass sways ("melambai"): one bend spring per surface, for what opens, lands, is pressed or has the
// pointer come in. The Ministry of Truth's card is also a puddle of water, and ripples where it is touched.
// Both are written into the sway uniforms of the patched refraction shader. Everything returns to exactly
// zero and stops.
const GLib = imports.gi.GLib;
const { Spring } = require('./spring');

const RIPPLE_SECONDS = 0.9;     // the shader's ripple is gone by then
const LAG_SECONDS = 0.045;      // the free edge trails the bend
const BEND_LIMIT = 9;           // px, approached softly
const VISIT_SECONDS = 0.8;      // along the edge, in and out and in again is one visit: one ripple

// How the water answers, in px
const RIPPLES = { enter: 6, press: 9 };

// The only water on this desktop: the card of the Ministry of Truth among the widgets. Its window is glass
// like any other. Every ripple asks here first, whoever wants it.
function isWater(actor) {
    for (let a = actor; a; a = a.get_parent()) {
        const owner = a._delegate;
        if (owner && owner.metadata && owner.metadata.uuid === 'glass-widgets@liquid-glass') return owner.kind === 'ai';
    }
    return false;
}

var Sway = class {
    // motion: whether anything may move at all
    constructor(ticker, now = () => GLib.get_monotonic_time() / 1e6,
                motion = () => global.settings.get_boolean('desktop-effects')) {
        this._ticker = ticker;
        this._now = now;
        this._motion = motion;
        this._surfaces = new Map();   // Blur viewport -> state
    }

    // The glass owned by this actor or by one of its parents (patched Blur Cinnamon sets _lgViewport)
    _viewportFor(actor) {
        for (let a = actor; a; a = a.get_parent()) {
            if (a._lgViewport) return a._lgViewport;
        }
        return null;
    }

    // The cloth bends, by a speed in px/s. hang: from the pinned edge to the free one.
    kick(actor, { bendX = 0, bendY = 0, hang = [0, 1] } = {}) {
        const state = this._wake(actor);
        if (!state) return;
        state.hang = hang;
        state.bx.kick(bendX);
        state.by.kick(bendY);
    }

    // The pointer went into this glass, at vx, vy px/s (patched Blur Cinnamon, touch.js). The side where it
    // came in gives most, unless the glass is still bending from something else.
    push(viewport, vx, vy) {
        const state = this._motion() && this._wakeGlass(viewport);
        if (!state) return;
        if (!state.bx.moving && !state.by.moving)
            state.hang = Math.abs(vx) > Math.abs(vy) ? [-Math.sign(vx), 0] : [0, -Math.sign(vy)];
        state.bx.kick(vx);
        state.by.kick(vy);
    }

    // The water ripples from a point on the stage. how: a name in RIPPLES.
    ripple(actor, how, x, y) {
        const amplitude = RIPPLES[how];
        if (!amplitude || !isWater(actor)) return;
        const now = this._now();
        if (how === 'enter' && now - actor._lgEntered < VISIT_SECONDS) return;
        const state = this._wake(actor);
        if (!state) return;
        if (how === 'enter') actor._lgEntered = now;
        const [left, top, width, height] = state.rect;
        const px = Math.max(0, Math.min(width, x - left)), py = Math.max(0, Math.min(height, y - top));
        // the free or the older slot, so a second click never cuts the first ripple
        const slot = !state.waves[0] ? 0 : !state.waves[1] ? 1 : state.waves[0].age > state.waves[1].age ? 0 : 1;
        state.waves[slot] = { x: px, y: py, amplitude, age: 0 };
    }

    // The state of an actor's glass, with its clock running; null when nothing may move or it has no glass
    _wake(actor) {
        return actor && this._motion() ? this._wakeGlass(this._viewportFor(actor)) : null;
    }

    _wakeGlass(viewport) {
        // a window's glass only knows the rectangle it samples, which is its frame
        const rect = viewport && (viewport._blurCinnamonVisibleRect || viewport._blurCinnamonSamplingRect);
        if (!rect) return null;                          // no glass here (blur off): nothing to move
        let state = this._surfaces.get(viewport);
        if (!state) {
            state = { bx: new Spring('sway', 0, 0.05), by: new Spring('sway', 0, 0.05), waves: [null, null], hang: [0, 1] };
            state.destroyId = viewport.connect('destroy', () => {
                this._surfaces.delete(viewport);
                this._ticker.remove(state);
            });
            this._surfaces.set(viewport, state);
        }
        state.rect = rect;
        this._ticker.add(state, dt => this._step(viewport, state, dt));
        return state;
    }

    _step(viewport, state, dt) {
        const effect = viewport.get_effect('blur');      // looked up each time: Blur pools its effects
        if (!effect || !effect.set_sway) return this._drop(viewport, state);
        const bending = [state.bx.step(dt), state.by.step(dt)].some(Boolean);
        state.waves = state.waves.map(w => {
            if (!w) return null;
            w.age += dt;
            return w.age < RIPPLE_SECONDS ? w : null;
        });
        if (!bending && !state.waves[0] && !state.waves[1]) {
            effect.reset_sway();
            return this._drop(viewport, state);
        }
        const soft = v => BEND_LIMIT * Math.tanh(v / BEND_LIMIT);
        const values = {
            sway_bx: soft(state.bx.x), sway_by: soft(state.by.x),
            sway_lx: soft(state.bx.v * LAG_SECONDS), sway_ly: soft(state.by.v * LAG_SECONDS),
            sway_hx: state.hang[0], sway_hy: state.hang[1],
        };
        state.waves.forEach((w, i) => {
            values[`sway_w${i}x`] = w ? w.x : 0;
            values[`sway_w${i}y`] = w ? w.y : 0;
            values[`sway_w${i}t`] = w ? w.age : 0;
            values[`sway_w${i}a`] = w ? w.amplitude : 0;
        });
        effect.set_sway(values);
        return true;
    }

    _drop(viewport, state) {
        this._surfaces.delete(viewport);
        viewport.disconnect(state.destroyId);
        return false;
    }

    disable() {
        for (const [viewport, state] of [...this._surfaces]) {
            this._ticker.remove(state);
            const effect = viewport.get_effect('blur');
            if (effect && effect.reset_sway) effect.reset_sway();
            this._drop(viewport, state);
        }
    }
};
