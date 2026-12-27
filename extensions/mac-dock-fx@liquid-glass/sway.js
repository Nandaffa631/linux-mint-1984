// The glass sways ("melambai"). One bend spring and two travelling ripples per surface, written into
// the sway uniforms of the patched refraction shader. Everything returns to exactly zero and stops.
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const { Spring } = require('./spring');

const RIPPLE_SECONDS = 0.9;     // the shader's ripple is gone by then
const LAG_SECONDS = 0.045;      // the free edge trails the bend
const BEND_LIMIT = 9;           // px, approached softly
const HOVER_RIPPLE = 4;         // px, the pointer going into a surface
const HOVER_PUSH = 70;          // px/s, the most the pointer's own speed can bend it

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

    // x, y: impulse point on the stage. amplitude: ripple px. bend: px/s. hang: from the pinned edge.
    kick(actor, { x = null, y = null, amplitude = 0, bendX = 0, bendY = 0, hang = [0, 1] } = {}) {
        if (!actor || !this._motion()) return;
        const viewport = this._viewportFor(actor);
        // a window's glass only knows the rectangle it samples, which is its frame
        const rect = viewport && (viewport._blurCinnamonVisibleRect || viewport._blurCinnamonSamplingRect);
        if (!rect) return;                               // no glass here (blur off): nothing to sway
        let state = this._surfaces.get(viewport);
        if (!state) {
            state = { bx: new Spring('sway', 0, 0.05), by: new Spring('sway', 0, 0.05), waves: [null, null] };
            state.destroyId = viewport.connect('destroy', () => {
                this._surfaces.delete(viewport);
                this._ticker.remove(state);
            });
            this._surfaces.set(viewport, state);
        }
        state.hang = hang;
        state.bx.kick(bendX);
        state.by.kick(bendY);
        if (amplitude > 0) {
            // the free or the older slot, so a second click never cuts the first ripple
            const slot = !state.waves[0] ? 0 : !state.waves[1] ? 1 : state.waves[0].age > state.waves[1].age ? 0 : 1;
            state.waves[slot] = {
                x: x === null ? rect[2] / 2 : x - rect[0],
                y: y === null ? rect[3] / 2 : y - rect[1],
                amplitude, age: 0,
            };
        }
        this._ticker.add(state, dt => this._step(viewport, state, dt));
    }

    // Moving the pointer into a glass surface is like touching water: one ripple where it went in and a
    // push along its way. Once per entry, however many children it crosses inside. Returns a function
    // that stops listening.
    hover(actor, { hang = [0, 1] } = {}) {
        let inside = false, from = null, ids = [];
        const push = v => Math.max(-HOVER_PUSH, Math.min(HOVER_PUSH, v * 0.04));
        const look = () => {
            const [x, y] = global.get_pointer();
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            const now = x >= ax && x < ax + aw && y >= ay && y < ay + ah;
            if (now && !inside) {
                this.kick(actor, { x, y, amplitude: HOVER_RIPPLE, hang });
                from = { x, y, time: this._now() };
            } else if (now && from && (x !== from.x || y !== from.y)) {
                // the speed is known one motion event after the entry
                const seconds = Math.max(0.008, this._now() - from.time);
                if (seconds < 0.1)
                    this.kick(actor, { bendX: push((x - from.x) / seconds), bendY: push((y - from.y) / seconds), hang });
                from = null;
            }
            inside = now;
            return Clutter.EVENT_PROPAGATE;
        };
        const stop = () => {
            for (const id of ids) actor.disconnect(id);
            ids = [];
        };
        ids = [
            actor.connect('enter-event', look),
            actor.connect('leave-event', look),
            // once inside, only leaving matters, and leave-event tells that
            actor.connect('motion-event', () => inside && !from ? Clutter.EVENT_PROPAGATE : look()),
            actor.connect('destroy', () => { ids = []; }),
        ];
        return stop;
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
