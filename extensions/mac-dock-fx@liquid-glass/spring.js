// Damped springs, semi-implicit Euler, in seconds. Retargeting keeps the velocity, so nothing jumps
// or restarts. Pure: no imports, tested headless (tests/glass-motion.test.js).
var PRESETS = {
    press:     { k: 700, c: 40 },   // finger down and release
    hover:     { k: 320, c: 30 },   // lean, lift, highlight
    settle:    { k: 240, c: 31 },   // layout moves (critically damped)
    sway:      { k: 190, c: 9 },    // the cloth bend of the glass: under-damped on purpose
    menuOpen:  { k: 380, c: 28 },
    magnify:   { k: 900, c: 60 },   // dock swell, critically damped
    lead:      { k: 750, c: 46 },   // the two edges of a gliding pill: the front one is quicker,
    trail:     { k: 390, c: 33 },   // so it stretches while it travels
    // the tempo of these three follows SmoothUI (MIT, (c) 2024 Eduardo Calvo)
    track:     { k: 2629, c: 102.5 },  // the dock's wave after the pointer: there in 0.18 s, no overshoot
    influence: { k: 1087, c: 65.9 },   // the wave rising and sinking: 0.28 s
    toast:     { k: 484, c: 36 },      // banners: 0.3 s and a breath past the place
};

const MAX_FRAME = 1 / 30;   // a stalled frame never teleports or explodes a spring
const MAX_STEP = 1 / 240;

var Spring = class {
    constructor(preset, x = 0, eps = 0.001) {
        this.p = PRESETS[preset];
        this.x = x;
        this.v = 0;
        this.target = x;
        this.eps = eps;
    }

    to(target, preset) {
        this.target = target;
        if (preset) this.p = PRESETS[preset];
    }

    set(x) { this.x = this.target = x; this.v = 0; }

    kick(dv) { this.v += dv; }

    get moving() { return this.x !== this.target || this.v !== 0; }

    // true while still moving; lands exactly on the target when done
    step(dt) {
        dt = Math.min(Math.max(dt, 0), MAX_FRAME);
        const n = Math.max(1, Math.ceil(dt / MAX_STEP)), h = dt / n, p = this.p;
        for (let i = 0; i < n; i++) {
            this.v += (-p.k * (this.x - this.target) - p.c * this.v) * h;
            this.x += this.v * h;
        }
        if (Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.eps * 20) {
            this.x = this.target;
            this.v = 0;
            return false;
        }
        return true;
    }
};

// A highlight with two sprung edges [a, b]: the edge facing the direction of travel leads.
var Stretch = class {
    constructor(eps = 0.25) {
        this.a = new Spring('lead', 0, eps);
        this.b = new Spring('lead', 0, eps);
    }

    set(a, b) { this.a.set(a); this.b.set(b); }

    to(a, b) {
        const forward = a + b >= this.a.target + this.b.target;
        this.a.to(a, forward ? 'trail' : 'lead');
        this.b.to(b, forward ? 'lead' : 'trail');
    }

    step(dt) {
        const a = this.a.step(dt), b = this.b.step(dt);
        return a || b;
    }
};

// A tween on the ticker. Its time is the sum of the frames delivered, 1/30 s each at most, so a late
// frame delays it and never makes it jump. step(p) gets 0..1 and must end on 1; done() runs once, at the
// end or on finish(), but not after cancel().
var tween = function (ticker, seconds, step, done = null) {
    let t = 0, over = false;
    const job = {
        finish() { if (over) return; over = true; ticker.remove(job); step(1); if (done) done(); },
        cancel() { if (over) return; over = true; ticker.remove(job); },
        get running() { return !over; },
    };
    ticker.add(job, dt => {
        t += dt;
        if (t >= seconds) { job.finish(); return false; }
        step(t / seconds);
        return true;
    });
    return job;
};
