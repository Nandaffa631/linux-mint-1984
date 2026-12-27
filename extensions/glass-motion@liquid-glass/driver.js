// The frame driver and the settle maths, kept apart from Cinnamon so they can be tested headless
// (tests/glass-windows.test.js). One timeline serves every running animation and only exists while one
// is running: at rest there is no timer, no timeline and no repaint.
const GLib = imports.gi.GLib;

// Time an animation is given per delivered frame (ms)
const FIRST_FRAME = 1000 / 60;
const LONGEST_FRAME = 1000 / 30;

var Driver = class {
    // `now` (ms), `makeTimeline` and the two timeout functions are replaced by the tests. `hold` is called
    // when the first animation starts and `release` when the last one is over, always in pairs.
    constructor({ now = null, makeTimeline = null, addTimeout = null, removeTimeout = null,
                  hold = () => {}, release = () => {}, onError = null } = {}) {
        this._now = now || (() => GLib.get_monotonic_time() / 1000);
        this._makeTimeline = makeTimeline ||
            (() => new imports.gi.Clutter.Timeline({ duration: 1000, repeat_count: -1 }));
        this._addTimeout = addTimeout || ((ms, fn) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            fn();
            return GLib.SOURCE_REMOVE;
        }));
        this._removeTimeout = removeTimeout || (id => GLib.source_remove(id));
        this._hold = hold;
        this._release = release;
        this._held = false;
        this._onError = onError || (e => global.logError('glass-motion: ' + e));
        this._running = new Set();
        this._timeline = null;
        this._frameId = 0;
    }

    get running() { return this._timeline !== null; }

    // Calls fn(progress 0..1) every frame for `duration` ms of delivered frames, then done() exactly once,
    // also when stopped early. Returns the animation; call finish() on it to stop it.
    run(duration, fn, done) {
        // Frames that never come must not leave a window half drawn, so the wall clock has the last word
        const limit = Math.round(3 * duration + 500);
        const born = this._now();
        const animation = { last: null, elapsed: 0, timeout: 0, finished: false };
        animation.finish = () => {
            if (animation.finished) return;
            animation.finished = true;
            if (animation.timeout) this._removeTimeout(animation.timeout);
            animation.timeout = 0;
            this._running.delete(animation);
            if (!this._running.size) this._halt();
            try { done(); } catch (e) { this._onError(e); }
        };
        const draw = p => {
            try {
                fn(p);
            } catch (e) {
                this._onError(e);
                animation.finish();
            }
        };
        const expire = () => {
            if (animation.finished) return;
            draw(1);
            animation.finish();
        };
        animation.frame = now => {
            if (animation.finished) return;
            if (now - born >= limit) {
                expire();
                return;
            }
            // Time is what the frames showed, not what the wall clock says: a new window keeps the main
            // loop busy for about 150 ms, and an app redrawing at its new size drops frames. Either way the
            // window carries on from where it was instead of leaping.
            animation.elapsed += animation.last === null ? FIRST_FRAME
                : Math.min(LONGEST_FRAME, Math.max(0, now - animation.last));
            animation.last = now;
            // the slack is for sums like 6 x 16.666... that fall a hair short of the duration
            const p = animation.elapsed >= duration - 0.001 ? 1 : animation.elapsed / duration;
            draw(p);
            if (p >= 1) animation.finish();
        };
        try { fn(0); } catch (e) { this._onError(e); }
        this._running.add(animation);
        animation.timeout = this._addTimeout(limit, () => {
            animation.timeout = 0;   // the source removes itself
            expire();
        });
        this._wake();
        return animation;
    }

    finishAll() {
        for (const animation of [...this._running]) animation.finish();
    }

    _wake() {
        if (this._timeline) return;
        this._timeline = this._makeTimeline();
        this._frameId = this._timeline.connect('new-frame', () => {
            const now = this._now();
            for (const animation of [...this._running]) animation.frame(now);
        });
        this._timeline.start();
        try {
            this._hold();
            this._held = true;
        } catch (e) {
            this._onError(e);
        }
    }

    _halt() {
        if (!this._timeline) return;
        this._timeline.disconnect(this._frameId);
        this._timeline.stop();
        this._timeline = null;
        if (!this._held) return;
        this._held = false;
        try { this._release(); } catch (e) { this._onError(e); }
    }
};

// Progress of a maximise or tile morph at time t: the curve over `duration`, plus one small swell that
// starts near the end and is back to nothing at `total`, so the window arrives, breathes past its place
// and settles. `over` is the size of that swell as a share of the travel.
function morph(t, duration, total, over, curve) {
    const start = duration * 0.75;
    const e = curve(Math.min(1, t / duration));
    if (t <= start || t >= total) return e;
    return e + over * Math.sin(Math.PI * (t - start) / (total - start));
}

// The swell is a fixed few pixels whatever the distance, so a long morph does not overshoot further
function overshoot(travel, pixels = 6, most = 0.015) {
    return Math.min(most, pixels / Math.max(1, travel));
}

// Whether rectangle r reaches all four edges of the monitor (full screen)
function covers(r, mon) {
    return mon !== null && r.x <= mon.x && r.y <= mon.y &&
        r.x + r.width >= mon.x + mon.width && r.y + r.height >= mon.y + mon.height;
}

// Whether rectangle r touches the monitor on both axes (maximised, tiled, full screen). A window there has
// nowhere to swell to: its contents end at the far edge, and past the screen edge nothing is seen.
function pinned(r, mon) {
    const axis = (start, length, from, size) => start <= from || start + length >= from + size;
    return mon !== null && axis(r.x, r.width, mon.x, mon.width) && axis(r.y, r.height, mon.y, mon.height);
}

// The visible rectangle of a morph at e (0 = src, 1 = dst, above 1 = the swell past dst). The window is
// moved, not scaled, and its contents are only as large as dst. So on an axis where dst touches an edge of the
// monitor both edges follow `plain`, the curve without the swell: with it the pinned edge would arrive early
// and stand still, and the other one would drag the window away from the screen edge.
function rectAt(src, dst, e, mon, plain = Math.min(1, e)) {
    const axis = (s0, sl, d0, dl, m0, ml) => {
        const held = mon !== null && (d0 <= m0 || d0 + dl >= m0 + ml);
        const k = held ? plain : e;
        return [s0 + (d0 - s0) * k, sl + (dl - sl) * k];
    };
    const [x, width] = axis(src.x, src.width, dst.x, dst.width, mon && mon.x, mon && mon.width);
    const [y, height] = axis(src.y, src.height, dst.y, dst.height, mon && mon.y, mon && mon.height);
    return { x, y, width, height };
}
