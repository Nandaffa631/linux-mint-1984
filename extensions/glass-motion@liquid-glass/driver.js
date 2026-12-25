// The frame driver and the settle maths, kept apart from Cinnamon so they can be tested headless
// (tests/glass-windows.test.js). One timeline serves every running animation and only exists while one
// is running: at rest there is no timer, no timeline and no repaint.
const GLib = imports.gi.GLib;

var Driver = class {
    // `now` (ms) and `makeTimeline` are replaced by the tests
    constructor({ now = null, makeTimeline = null, onError = null } = {}) {
        this._now = now || (() => GLib.get_monotonic_time() / 1000);
        this._makeTimeline = makeTimeline ||
            (() => new imports.gi.Clutter.Timeline({ duration: 1000, repeat_count: -1 }));
        this._onError = onError || (e => global.logError('glass-motion: ' + e));
        this._running = new Set();
        this._timeline = null;
        this._frameId = 0;
    }

    get running() { return this._timeline !== null; }

    // Calls fn(progress 0..1) every frame for `duration` ms, then done() exactly once, also when
    // stopped early. Returns the animation; call finish() on it to stop it.
    run(duration, fn, done) {
        const animation = { t0: null, finished: false };
        animation.finish = () => {
            if (animation.finished) return;
            animation.finished = true;
            this._running.delete(animation);
            if (!this._running.size) this._halt();
            try { done(); } catch (e) { this._onError(e); }
        };
        animation.frame = now => {
            // The clock starts at the first frame actually delivered. A new window keeps the main loop
            // busy for about 150 ms; a wall clock started at the signal was at 99 % by the first frame.
            if (animation.t0 === null) animation.t0 = now;
            const p = Math.min(1, (now - animation.t0) / duration);
            try {
                fn(p);
            } catch (e) {
                this._onError(e);
                animation.finish();
                return;
            }
            if (p >= 1) animation.finish();
        };
        try { fn(0); } catch (e) { this._onError(e); }
        this._running.add(animation);
        this._wake();
        return animation;
    }

    _wake() {
        if (this._timeline) return;
        this._timeline = this._makeTimeline();
        this._frameId = this._timeline.connect('new-frame', () => {
            const now = this._now();
            for (const animation of [...this._running]) animation.frame(now);
        });
        this._timeline.start();
    }

    _halt() {
        if (!this._timeline) return;
        this._timeline.disconnect(this._frameId);
        this._timeline.stop();
        this._timeline = null;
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
