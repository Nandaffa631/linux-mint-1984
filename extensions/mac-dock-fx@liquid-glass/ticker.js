// One frame clock for every animation: a Clutter timeline that only runs while something moves.
// dt comes from the monotonic clock, counted from the first frame actually delivered, so a busy main
// loop delays a spring instead of making it jump to its end.
const GLib = imports.gi.GLib;

var Ticker = class {
    // `now` and `makeTimeline` are replaced by the headless tests
    constructor({ now = null, makeTimeline = null } = {}) {
        this._now = now || (() => GLib.get_monotonic_time() / 1e6);
        this._makeTimeline = makeTimeline ||
            (() => new imports.gi.Clutter.Timeline({ duration: 1000, repeat_count: -1 }));
        this._jobs = new Map();     // key -> step(dt) returning true to be called again
        this._timeline = null;
        this._frameId = 0;
        this._last = 0;
        this._failed = new Set();
    }

    get busy() { return this._jobs.size > 0; }

    get running() { return this._timeline !== null; }

    add(key, step) {
        this._jobs.set(key, step);
        if (this._timeline) return;
        this._last = 0;
        this._timeline = this._makeTimeline();
        this._frameId = this._timeline.connect('new-frame', () => this._frame());
        this._timeline.start();
    }

    remove(key) {
        this._jobs.delete(key);
        if (!this._jobs.size) this._halt();
    }

    stop() {
        this._jobs.clear();
        this._halt();
    }

    _halt() {
        if (!this._timeline) return;
        this._timeline.disconnect(this._frameId);
        this._timeline.stop();
        this._timeline = null;
    }

    _frame() {
        const now = this._now();
        const dt = this._last ? Math.min(now - this._last, 1 / 30) : 1 / 60;
        this._last = now;
        for (const [key, step] of [...this._jobs]) {
            let again = false;
            try {
                again = step(dt);
            } catch (e) {
                // once per message: a broken animation must not fill the log at 60 Hz
                if (!this._failed.has(String(e))) {
                    this._failed.add(String(e));
                    global.logError(`mac-dock-fx: animation: ${e}\n${e.stack}`);
                }
            }
            if (!again && this._jobs.get(key) === step) this._jobs.delete(key);
        }
        if (!this._jobs.size) this._halt();
    }
};
