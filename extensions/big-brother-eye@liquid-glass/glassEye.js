// glassEye.js: the one eye of Linux Mint 1984 (menu button, minitrue widget, anywhere else).
//
// Two parts, neither of which touches the shell, so both run under plain cjs in the tests:
//   drawEye(cr, w, h, pose, colour)  draws one pose with Cairo
//   EyeBrain                         decides where to look and what to feel, on damped springs
//
// The look is the first iteration of the menu eye: a solid almond in the text colour, the iris ring cut
// out of it, a round pupil. Every mood is the SAME outline with its two lids bent, so any mood can turn
// into any other at any moment without a jump. The moods follow the owner's sketch (docs/eye-sketch.png):
//   angry  the menu is open: the upper lid caves in, the corners rise into wings, brows slash down, red
//   lazy   a game is running: a flat heavy lid over a shallow eye
//   happy  minitrue is answering: the lower lid rises into an arch, lashes let go and float, pink
//
// Units: a 16 x 16 box, y down, the eye centred on (8, 8).

var N = 49;                         // samples per lid
var CX = 8, CY = 8, HALF = 7.35;    // centre and half width of the almond

var RED = [0.94, 0.17, 0.15];
var PINK = [1.0, 0.55, 0.70];

function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function lerp(a, b, k) { return a + (b - a) * k; }
function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
function ramp(x, a, b) { return smooth((x - a) / (b - a)); }
function mix(a, b, k) { return a.map((v, i) => lerp(v, b[i], k)); }

// ---- lids ---------------------------------------------------------------------------------------

// Height of the almond at u = -1..1 (1 in the middle, 0 at the corners): the original Bezier, sampled.
var ALMOND = (() => {
    let xs = [], hs = [];
    for (let i = 0; i <= 400; i++) {
        let t = i / 400, m = 1 - t;
        // corner (1,0) -> middle (0,1); control points of the first iteration
        xs.push(m * m * m + 3 * m * m * t * 0.736 + 3 * m * t * t * 0.389);
        hs.push(3 * m * m * t * 0.66 + 3 * m * t * t + t * t * t);
    }
    let out = [];
    for (let i = 0; i < N; i++) {
        let x = Math.abs(2 * i / (N - 1) - 1), j = 0;
        while (j < 400 && xs[j + 1] >= x) j++;
        let k = j < 400 ? (xs[j] - x) / Math.max(1e-6, xs[j] - xs[j + 1]) : 0;
        out.push(j < 400 ? lerp(hs[j], hs[j + 1], k) : 1);
    }
    return out;
})();

function U(i) { return 2 * i / (N - 1) - 1; }
function lid(f) { let a = []; for (let i = 0; i < N; i++) a.push(f(U(i), ALMOND[i], i)); return a; }

// A key pose: upper and lower lid as y per sample, half width, pupil centre, iris scale.
function key(up, lo, half, py, iris) { return { up: lid(up), lo: lid(lo), half, py, iris }; }

var OPEN = key((u, p) => CY - 4.9 * p, (u, p) => CY + 4.9 * p, HALF, 0, 1);

// "opened menu", frames 1..5 of the sketch
var ANGRY = [
    OPEN,
    // the upper lid buckles in the middle
    key((u, p) => CY - 4.7 * p + 2.1 * Math.exp(-u * u * 9), (u, p) => CY + 4.7 * p, HALF, 0.3, 1),
    // the corners come up, the lid sags into a bowl
    key((u, p) => CY - 1.6 - 1.9 * u * u + 1.9 * (1 - u * u), (u, p) => CY - 3.5 + 8.6 * Math.pow(1 - u * u, 0.8), HALF, 1.4, 0.98),
    // wings
    key((u, p) => CY - 3.9 + 4.7 * (1 - Math.pow(Math.abs(u), 1.25)), (u, p) => CY - 3.9 + 9.0 * (1 - Math.pow(Math.abs(u), 1.55)), HALF, 2.2, 0.92),
    // narrow, sharp, furious
    key((u, p) => CY - 2.9 + 4.6 * (1 - Math.pow(Math.abs(u), 1.12)), (u, p) => CY - 2.9 + 8.1 * (1 - Math.pow(Math.abs(u), 1.42)), HALF, 2.75, 0.84),
];

// "game detected": the lid hangs, the lower lid barely curves
var LAZY = key((u, p) => CY + 0.5 - 1.15 * Math.pow(1 - u * u, 0.55) + 0.25 * u, (u, p) => CY + 0.5 + 3.5 * p, HALF, 1.25, 1.02);

// "happy eye", frames 1..4 of the sketch
var HAPPY = [
    OPEN,
    key((u, p) => CY - 4.7 * p, (u, p) => CY + 4.5 * p - 2.3 * Math.exp(-u * u * 11), HALF, -1.1, 1),
    key((u, p) => CY + 1.9 - 5.9 * Math.pow(1 - u * u, 0.62), (u, p) => CY + 1.9 + 1.4 * (1 - Math.pow(Math.abs(u), 6)) - 2.9 * (1 - u * u), HALF, -1.7, 0.92),
    key((u, p) => CY + 2.7 - 5.9 * Math.pow(1 - u * u, 0.72), (u, p) => CY + 2.7 + 0.9 * (1 - Math.pow(Math.abs(u), 8)) - 4.1 * (1 - u * u), HALF, -1.75, 0.80),
];

function blendKeys(a, b, k) {
    let o = { up: [], lo: [], half: lerp(a.half, b.half, k), py: lerp(a.py, b.py, k), iris: lerp(a.iris, b.iris, k) };
    for (let i = 0; i < N; i++) { o.up.push(lerp(a.up[i], b.up[i], k)); o.lo.push(lerp(a.lo[i], b.lo[i], k)); }
    return o;
}

// Position 0..1 along a list of key poses.
function along(keys, t) {
    let x = clamp(t, 0, 1) * (keys.length - 1), i = Math.min(keys.length - 2, Math.floor(x));
    return x === i ? keys[i] : blendKeys(keys[i], keys[i + 1], x - i);
}

// The outline for a pose: mood first, then how far the lids are open.
function shape(pose) {
    let k = OPEN;
    if (pose.lazy > 0.001) k = blendKeys(k, LAZY, clamp(pose.lazy, 0, 1));
    if (pose.happy > 0.001) k = blendKeys(k, along(HAPPY, pose.happy), clamp(pose.happy * 3, 0, 1));
    if (pose.angry > 0.001) k = blendKeys(k, along(ANGRY, pose.angry), clamp(pose.angry * 4, 0, 1));
    // Blink: both lids meet on one soft line. It keeps a real thickness, so a closed eye is a lid
    // and never a hairline that flickers.
    let o = pose.open, up = [], lo = [];
    for (let i = 0; i < N; i++) {
        let p = ALMOND[i], a = k.up[i], b = k.lo[i];
        let meet = lerp(a, b, 0.66) + 0.35 * p;
        let half = 0.72 * Math.pow(p, 0.45);
        let y0 = lerp(meet - half, a, o), y1 = lerp(meet + half, b, o);
        up.push(y0); lo.push(Math.max(y1, y0));
    }
    return { up, lo, half: k.half, py: k.py, iris: k.iris };
}

function lidPath(cr, s) {
    let X = i => CX + U(i) * s.half;
    cr.newPath();
    cr.moveTo(X(0), s.up[0]);
    for (let i = 1; i < N; i++) cr.lineTo(X(i), s.up[i]);
    for (let i = N - 1; i >= 0; i--) cr.lineTo(X(i), s.lo[i]);
    cr.closePath();
}

function lidAt(s, arr, x) {
    let f = clamp(((x - CX) / s.half + 1) / 2, 0, 1) * (N - 1), i = Math.min(N - 2, Math.floor(f));
    return lerp(arr[i], arr[i + 1], f - i);
}

// ---- lashes and brows ---------------------------------------------------------------------------

// A brush stroke along a quadratic curve: width w0 at the start, w1 at the end, optionally swelling to
// `mid` halfway. `cap` 0..1 rounds the ends.
function stroke(cr, a, c, b, w0, w1, cap = 1, mid = 0) {
    const S = 12;
    let L = [], R = [];
    for (let i = 0; i <= S; i++) {
        let t = i / S, m = 1 - t;
        let x = m * m * a[0] + 2 * m * t * c[0] + t * t * b[0], y = m * m * a[1] + 2 * m * t * c[1] + t * t * b[1];
        let dx = 2 * m * (c[0] - a[0]) + 2 * t * (b[0] - c[0]), dy = 2 * m * (c[1] - a[1]) + 2 * t * (b[1] - c[1]);
        let n = Math.hypot(dx, dy) || 1, w = (lerp(w0, w1, t) + mid * 4 * t * m) / 2;
        L.push([x - dy / n * w, y + dx / n * w]); R.push([x + dy / n * w, y - dx / n * w]);
    }
    cr.newPath();
    L.forEach((p, i) => i ? cr.lineTo(p[0], p[1]) : cr.moveTo(p[0], p[1]));
    R.reverse().forEach(p => cr.lineTo(p[0], p[1]));
    cr.closePath();
    cr.fill();
    if (cap * w0 > 0.3) { cr.newPath(); cr.arc(a[0], a[1], cap * w0 / 2, 0, 2 * Math.PI); cr.fill(); }
    if (cap * w1 > 0.3) { cr.newPath(); cr.arc(b[0], b[1], cap * w1 / 2, 0, 2 * Math.PI); cr.fill(); }
}

// Two slashes over each wing. They fall in from above and lengthen as the anger grows.
function brows(cr, angry) {
    let k = ramp(angry, 0.18, 0.95);
    if (k <= 0) return;
    for (let side of [-1, 1]) {
        let X = x => CX + side * x;
        let drop = lerp(-1.6, 0, k);
        // main brow: outer end thin and high, inner end heavy and low
        let ox = lerp(3.6, 7.0, k), oy = lerp(2.6, 0.9, k) + drop, ix = 1.9, iy = lerp(3.0, 5.6, k) + drop;
        stroke(cr, [X(ox), oy], [X((ox + ix) / 2), (oy + iy) / 2 + 0.55 * k], [X(ix), iy], 0.35, 1.5 * k);
    }
}

// minitrue's lashes: one tall spike, two small thorns, two horns at the corners. Rooted a hair above
// the lid; when the eye is happy each one lets go, lies down and becomes a dash floating over the arch.
function lashes(cr, s, happy, breathe) {
    let h = ramp(happy, 0.1, 0.9);
    let q = (x) => lidAt(s, s.up, x);
    // u = place along the lid, len, base width, lean outwards, gap from lid
    let list = [
        { x: 0,    len: 3.3, w: 1.25, lean: 0,    gap: 0.75, dash: 1.9 },
        { x: -3.1, len: 1.35, w: 0.85, lean: -0.45, gap: 0.8, dash: 1.15 },
        { x: 3.1,  len: 1.35, w: 0.85, lean: 0.45,  gap: 0.8, dash: 1.15 },
    ];
    for (let l of list) {
        let x = CX + l.x, y = q(x) - l.gap;
        let e = 0.5, slope = (q(x + e) - q(x - e)) / (2 * e), n = Math.hypot(1, slope);
        let tx = 1 / n, ty = slope / n;                                  // along the lid
        let len = l.len * (1 + 0.05 * breathe);
        // spike: root -> tip; dash: half its length to each side of the root, floating higher
        let up = [x + l.lean * len, y - len], root = [x, y];
        let fy = y - 0.55, d = l.dash;
        let a = [lerp(root[0], x - tx * d, h), lerp(root[1], fy - ty * d, h)];
        let b = [lerp(up[0], x + tx * d, h), lerp(up[1], fy + ty * d, h)];
        let c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.12 * d * h];
        stroke(cr, a, c, b, lerp(l.w, 0.85, h), lerp(0.1, 0.85, h), h);
    }
    for (let side of [-1, 1]) {
        // horn: leaves the corner sideways, then curls up to a point
        let rx = CX + side * (s.half - 1.75), ry = lidAt(s, s.up, rx) - 0.75;
        let tip = [CX + side * (s.half + 0.7), ry - 2.75 - 0.18 * breathe];
        let ctl = [CX + side * (s.half + 0.55), ry + 0.35];
        // dash on the shoulder of the arch
        let dx = CX + side * (s.half - 1.15), dy = lidAt(s, s.up, dx) - 1.35;
        let a = [lerp(rx, dx - side * 0.95, h), lerp(ry, dy - 0.95, h)];
        let b = [lerp(tip[0], dx + side * 0.95, h), lerp(tip[1], dy + 0.95, h)];
        let c = [lerp(ctl[0], dx + side * 0.18, h), lerp(ctl[1], dy - 0.18, h)];
        stroke(cr, a, c, b, lerp(0.25, 0.85, h), lerp(0.1, 0.85, h), h, 1.15 * (1 - h));
    }
}

// The crease over a tired lid.
function crease(cr, s, lazy) {
    let k = ramp(lazy, 0.35, 1);
    if (k <= 0) return;
    let X = u => CX + u * s.half;
    let y = u => lidAt(s, s.up, X(u)) - 1.75;
    stroke(cr, [X(-0.62), y(-0.62) + 0.25], [X(0.02), y(0) - 0.55], [X(0.66), y(0.66) + 0.3], 0.2, 0.2 + 0.75 * k);
}

// ---- the drawing --------------------------------------------------------------------------------

var REST = { gx: 0, gy: 0, open: 1, pupil: 1, angry: 0, lazy: 0, happy: 0, breathe: 0, shakeX: 0, shakeY: 0, lashes: false };

// Fit: the box the ink needs, so a lashed eye is centred as a whole and nothing is ever cut off.
var BOX = { plain: [0.4, 0.4, 15.2, 15.2], lashed: [-0.6, -1.4, 17.2, 15.4] };

function drawEye(cr, w, h, poseIn, fg) {
    let pose = Object.assign({}, REST, poseIn);
    let box = pose.lashes ? BOX.lashed : BOX.plain;
    let k = Math.min(w / box[2], h / box[3]);
    let s = shape(pose);
    let tint = mix(mix(fg.slice(0, 3), PINK, ramp(pose.happy, 0, 0.8)), RED, ramp(pose.angry, 0, 0.7));
    let al = fg.length > 3 ? fg[3] : 1;

    cr.save();
    cr.translate((w - box[2] * k) / 2, (h - box[3] * k) / 2);
    cr.scale(k, k);
    cr.translate(-box[0] + pose.shakeX, -box[1] + pose.shakeY);
    cr.setSourceRGBA(tint[0], tint[1], tint[2], al);

    lidPath(cr, s);
    cr.fill();

    // Iris: a ring cut out of the white, and the pupil inside it. Lids cover both.
    let vis = ramp(pose.open, 0.12, 0.45);
    if (vis > 0.01) {
        let ring = 3.05 * s.iris, dot = 1.62 * s.iris * pose.pupil;
        let px = CX + pose.gx * 2.75 * (1 - 0.3 * pose.angry), py = CY + s.py + pose.gy * 1.45 * (1 - 0.45 * Math.max(pose.angry, pose.lazy, pose.happy));
        let flat = lerp(1, 0.62, ramp(pose.happy, 0.35, 1));      // happy: the iris is squeezed flat
        cr.save();
        cr.save();
        cr.translate(px, py); cr.scale(1, flat);
        cr.setOperator(9);                                        // DEST_OUT, so vis can fade it; not clipped:
        cr.setSourceRGBA(0, 0, 0, vis);                           // a clip would leave a hairline along the lids
        cr.newPath(); cr.arc(0, 0, ring, 0, 2 * Math.PI); cr.fill();
        cr.restore();
        lidPath(cr, s);
        cr.clip();
        cr.save();
        cr.translate(px, py); cr.scale(1, flat);
        cr.setSourceRGBA(tint[0], tint[1], tint[2], al * vis);
        cr.newPath(); cr.arc(0, 0, Math.min(dot, ring - 0.55), 0, 2 * Math.PI); cr.fill();
        cr.restore();
        cr.restore();
        cr.setSourceRGBA(tint[0], tint[1], tint[2], al);
    }
    if (pose.lazy > 0.01 && !pose.lashes) crease(cr, s, pose.lazy * pose.open);
    if (pose.lashes) lashes(cr, s, pose.happy, pose.breathe);
    else brows(cr, pose.angry);                                   // the lashes already are its brows
    cr.restore();
}

// ---- the brain ----------------------------------------------------------------------------------

// Damped spring, semi-implicit Euler in steps of at most 1/240 s. The target may change at any time:
// position and velocity carry on, so nothing ever jumps or restarts.
var Spring = class {
    constructor(k, c, x = 0, eps = 0.002) { this.k = k; this.c = c; this.x = x; this.v = 0; this.target = x; this.eps = eps; }
    step(dt) {
        if (this.x === this.target && this.v === 0) return false;
        let n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
        for (let i = 0; i < n; i++) {
            this.v += (-this.k * (this.x - this.target) - this.c * this.v) * h;
            this.x += this.v * h;
        }
        if (Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.eps * 20) {
            this.x = this.target; this.v = 0;
            return false;
        }
        return true;
    }
};

var CFG = {
    gazeRange: 260,         // px from the eye at which it looks all the way to the side
    nearPx: 110,            // pointer this close: the pupil opens
    sweepAfter: 6, sweepTime: 8.2, sweepRest: 14,       // s; pointer still: look around like a camera
    blinkMin: 2.6, blinkMax: 7,                         // s between blinks
    lazyBlinkMin: 1.4, lazyBlinkMax: 3.6,               // bored: more of them, and slower
    lazyLookEvery: 30, lazyLookTime: 5.2,               // s; left, right, every 30 s
    // Boredom ends on NET travel, so shaking in place never counts: more than wakeNet px from where
    // the pointer was wakeSpan..wakeWindow s ago. Steps under wakeStep px are jitter.
    wakeNet: 120, wakeSpan: 0.7, wakeWindow: 1.0, wakeStep: 5, wakeHold: 8,
    shakeAfter: 0.55,       // happy this far: it shakes with laughter
};

// step(input) moves the eye to input.t (seconds, monotonic) and returns { moving, wake }:
//   moving  true while another frame is needed right away
//   wake    seconds until something happens by itself (blink, sweep), so the caller can sleep
// input: t, dx, dy (pointer minus eye centre, px), x, y (pointer), hovered, menuOpen, gaming, busy
var EyeBrain = class {
    constructor(opts = {}) {
        this.random = opts.random || Math.random;
        this.blinkChance = opts.blinkChance === undefined ? 1 : opts.blinkChance;
        this.lashes = !!opts.lashes;
        this.gx = new Spring(200, 27); this.gy = new Spring(200, 27);
        this.pupil = new Spring(170, 24, 1);
        this.squint = new Spring(320, 32, 1);
        this.angry = new Spring(150, 19);           // about 0.35 s, with a small snap at the end
        this.lazy = new Spring(16, 8);              // lids sink slowly
        this.happy = new Spring(110, 18);
        this.t = null; this.last = null; this.lastMove = 0;
        this.blinkT0 = null; this.nextBlink = null; this.double = false;
        this.travel = []; this.awakeUntil = -1;
        this.pose = Object.assign({}, REST, { lashes: this.lashes });
    }

    rnd(a, b) { return a + this.random() * (b - a); }

    scheduleBlink(t, lazy) {
        this.nextBlink = t + (lazy ? this.rnd(CFG.lazyBlinkMin, CFG.lazyBlinkMax) : this.rnd(CFG.blinkMin, CFG.blinkMax));
    }

    blinkNow(t) { if (this.blinkT0 === null) this.blinkT0 = t; }

    // Has the pointer really gone somewhere? Samples are [t, x, y]; a still one is kept once per
    // window so a slow drift is never measured against an old spot.
    noteTravel(t, x, y) {
        let s = this.travel, last = s[s.length - 1];
        if (!last || Math.hypot(x - last[1], y - last[2]) >= CFG.wakeStep || t - last[0] >= CFG.wakeWindow)
            s.push([t, x, y]);
        while (s.length > 2 && t - s[0][0] > CFG.wakeWindow) s.shift();
        return t - s[0][0] >= CFG.wakeSpan && Math.hypot(x - s[0][1], y - s[0][2]) > CFG.wakeNet;
    }

    step(i) {
        let t = i.t;
        if (this.t === null) { this.t = t; this.lastMove = t; this.scheduleBlink(t, false); }
        // After a sleep the eye resumes from where it was: one normal frame, never a leap.
        let dt = clamp(t - this.t, 0, 1 / 30);
        this.t = t;

        let d = this.last ? Math.hypot(i.x - this.last[0], i.y - this.last[1]) : 0;
        if (!this.last || d > 0) { this.last = [i.x, i.y]; this.lastMove = t; }
        if (!i.gaming) this.travel.length = 0;      // an old trail must not wake the next game
        else if (this.noteTravel(t, i.x, i.y) || i.menuOpen) this.awakeUntil = t + CFG.wakeHold;
        let bored = i.gaming && !i.menuOpen && t > this.awakeUntil;
        let happy = !!i.busy;

        this.angry.target = i.menuOpen && !happy ? 1 : 0;
        this.lazy.target = bored && !happy ? 1 : 0;
        this.lazy.k = this.lazy.target ? 16 : 120; this.lazy.c = this.lazy.target ? 8 : 22;     // dozes off slowly, wakes fast
        this.happy.target = happy ? 1 : 0;

        // Where to look
        let tx = 0, ty = 0, wake = 60, busyLook = false;
        let dist = Math.hypot(i.dx, i.dy), still = t - this.lastMove;
        if (bored) {
            let ph = t % CFG.lazyLookEvery;
            if (ph < CFG.lazyLookTime) {
                let p = ph / CFG.lazyLookTime;      // right, hold, left, hold, back
                tx = p < 0.42 ? 1 : p < 0.86 ? -1 : 0;
                busyLook = true;
            } else wake = CFG.lazyLookEvery - ph;
            ty = 0.15;
        } else if (still > CFG.sweepAfter && !i.menuOpen) {
            let ph = (still - CFG.sweepAfter) % (CFG.sweepTime + CFG.sweepRest);
            if (ph < CFG.sweepTime) {
                let a = ph / CFG.sweepTime * 2 * Math.PI, env = smooth(ph / 0.8) * smooth((CFG.sweepTime - ph) / 0.8);
                tx = Math.sin(a) * env; ty = 0.25 * Math.sin(2 * a) * env;
                busyLook = true;
            } else wake = CFG.sweepTime + CFG.sweepRest - ph;
        } else {
            if (dist > 1) { let m = Math.min(1, dist / CFG.gazeRange); m = m * (2 - m); tx = i.dx / dist * m; ty = i.dy / dist * m; }
            wake = i.menuOpen ? 60 : Math.max(0, CFG.sweepAfter - still);
        }
        this.gx.k = this.gy.k = bored ? 60 : 200; this.gx.c = this.gy.c = bored ? 15 : 27;      // tired eyes drift
        this.gx.target = tx; this.gy.target = ty;
        this.pupil.target = happy ? 1.1 : i.hovered ? 1.38 : dist < CFG.nearPx ? 1.2 : 1;
        this.squint.target = i.hovered && !i.menuOpen && !happy ? 0.72 : 1;

        // Blinks
        let lid = 1, blinking = false;
        if (this.nextBlink !== null && t >= this.nextBlink && this.blinkT0 === null) {
            if (happy || this.angry.target) this.scheduleBlink(t, false);           // a glare does not blink
            else if (this.random() < this.blinkChance) this.blinkT0 = t;
            else this.nextBlink = t + this.rnd(0.9, 2.2);
        }
        if (this.blinkT0 !== null) {
            // the pace is fixed when the blink starts: waking or dozing mid-blink must not jump the lid
            if (this.timedBlink !== this.blinkT0) {
                this.timedBlink = this.blinkT0;
                this.blinkPace = bored ? [0.24, 0.26, 0.42] : [0.085, 0.03, 0.15];
            }
            let [c, h, o] = this.blinkPace;
            let b = t - this.blinkT0;
            if (b < c) lid = 1 - smooth(b / c);
            else if (b < c + h) lid = 0;
            else if (b < c + h + o) lid = smooth((b - c - h) / o);
            else {
                this.blinkT0 = null;
                if (!this.double && this.random() < (bored ? 0.35 : 0.2)) { this.double = true; this.nextBlink = t + 0.12; }
                else { this.double = false; this.scheduleBlink(t, bored); }
            }
            blinking = this.blinkT0 !== null;
        }
        if (!blinking) wake = Math.min(wake, Math.max(0, this.nextBlink - t));

        let moving = [this.gx, this.gy, this.pupil, this.squint, this.angry, this.lazy, this.happy].map(s => s.step(dt)).some(Boolean);
        let h = clamp(this.happy.x, 0, 1), laugh = ramp(h, CFG.shakeAfter, 1);       // fades with the arch, never cut off
        Object.assign(this.pose, {
            gx: this.gx.x, gy: this.gy.x, pupil: this.pupil.x, open: clamp(lid * this.squint.x, 0, 1),
            angry: clamp(this.angry.x, 0, 1.0), lazy: clamp(this.lazy.x, 0, 1), happy: h,
            // happy: a quick bob with a slower swell over it, so it reads as laughing, not as noise
            shakeX: laugh * 0.20 * Math.sin(t * 43) * (0.6 + 0.4 * Math.sin(t * 5.1)),
            shakeY: laugh * 0.42 * Math.sin(t * 31) * (0.6 + 0.4 * Math.sin(t * 5.1)),
            breathe: 0,
        });
        return { moving: moving || blinking || busyLook || laugh > 0, wake: Math.max(0.02, wake) };
    }

    // What is on screen, rounded to what the eye can tell apart; repaint only when this changes.
    key() {
        let p = this.pose;
        return [p.gx, p.gy, p.pupil, p.open, p.angry, p.lazy, p.happy, p.shakeX, p.shakeY].map(v => Math.round(v * 200)).join();
    }
};
