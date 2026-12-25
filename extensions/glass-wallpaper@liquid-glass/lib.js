// Glass Wallpaper: the parts with no shell imports, so tests/wallpaper.test.js can run them with cjs.

// The scenes shipped with the extension, best first. `scale` 2 renders at half resolution.
var SCENES = [
    { id: 'searchlights', title: 'Searchlights', scale: 1 },     // full size: the skyline has fine edges
    { id: 'iris', title: 'The eye', scale: 1, pointer: true },   // full size: lashes and iris fibres
    { id: 'smoke', title: 'Smoke', scale: 2 },
];
var LOOP = 1200;                  // seconds; must match LOOP in shaders/common.glsl
var FADE_MS = 300;                // cross-fade between wallpapers
var FREE_AFTER_S = 45;            // paused this long: the video decoder is ended

function sceneById(id) {
    return SCENES.find(s => s.id === id) || null;
}

function parseState(text) {
    let s = null;
    try { s = JSON.parse(text); } catch (e) {}
    if (!s || typeof s !== 'object') return { kind: 'static', paused: false };
    if (s.kind === 'shader' && !sceneById(s.id)) s.kind = 'static';
    else if (s.kind === 'frames' && !(s.frames && s.fps > 0 && s.width > 0 && s.height > 0)) s.kind = 'static';
    else if (s.kind !== 'shader' && s.kind !== 'frames') s.kind = 'static';
    s.paused = !!s.paused;
    return s;
}

// Two states that need the same player (or, for stills, the same picture).
function sameShow(a, b) {
    if (!a || !b) return !a && !b;
    return a.kind === b.kind && a.id === b.id && a.frames === b.frames && a.path === b.path;
}

// Is this picture-uri one that the live wallpaper set itself (its poster)?
function isPoster(state, uri) {
    return state.kind !== 'static' && !!state.posters && Object.values(state.posters).includes(uri);
}

// What to do when picture-uri is `uri`: 'none', or 'adopt' (the CLI then decides the rest).
function pictureAction({ uri, state, slideshow, libPrefix, exists }) {
    if (isPoster(state, uri) && exists) return 'none';
    if (slideshow) return state.kind === 'static' ? 'none' : 'adopt';     // the slideshow takes over
    if (state.kind === 'static' && uri.startsWith(libPrefix) && exists) return 'none';
    return 'adopt';
}

// Why a live wallpaper must stand still now, or null.
function pauseReason({ paused, gaming, locked, covered, reducedMotion }) {
    if (paused) return 'paused by you';
    if (locked) return 'screen locked';
    if (gaming) return 'Gaming Mode';
    if (covered) return 'a maximised or full-screen window covers it';
    if (reducedMotion) return 'animations are switched off';
    return null;
}

function toneFor(themeName) {
    return /light/i.test(themeName || '') ? 'day' : 'night';
}

// Scale (iw x ih) to cover (w x h), centred: GnomeBG's "zoom".
function coverFit(iw, ih, w, h) {
    let k = Math.max(w / iw, h / ih);
    let cw = Math.round(iw * k), ch = Math.round(ih * k);
    return [Math.round((w - cw) / 2), Math.round((h - ch) / 2), cw, ch];
}

// Frame gate on the 60 Hz frame clock: true when the next frame of an `fps` picture is due.
// Half a vblank of slack, so 30 fps lands on every second refresh instead of drifting to every third.
function frameDue(lastUs, nowUs, fps) {
    return nowUs - lastUs >= 1e6 / fps - 8000;
}

// Time of a shader: advances only while it plays, so it carries on where it stopped.
function advance(t, dtUs) {
    return (t + Math.min(Math.max(dtUs, 0), 100000) / 1e6) % LOOP;
}

// Where the iris looks: the pointer in shader coordinates (y up).
function pointerToShader(x, y, screenH) {
    return [x, screenH - y];
}

// Damped spring, semi-implicit Euler with small substeps; retargeting keeps the velocity.
var SPRINGS = {
    press: { k: 700, c: 40 }, hover: { k: 320, c: 30 }, settle: { k: 240, c: 31 },
    menuOpen: { k: 380, c: 28 }, gaze: { k: 200, c: 28 },
};
var Spring = class {
    constructor(preset, x = 0, eps = 0.001) {
        this.p = SPRINGS[preset];
        this.x = x; this.v = 0; this.target = x; this.eps = eps;
    }
    to(target) { this.target = target; }
    jump(x) { this.x = this.target = x; this.v = 0; }
    // returns true while still moving; lands exactly on the target when done
    step(dt) {
        dt = Math.min(Math.max(dt, 0), 1 / 30);
        let n = Math.max(1, Math.ceil(dt * 240)), h = dt / n;
        for (let i = 0; i < n; i++) {
            this.v += (-this.p.k * (this.x - this.target) - this.p.c * this.v) * h;
            this.x += this.v * h;
        }
        if (Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.eps * 20) {
            this.x = this.target; this.v = 0;
            return false;
        }
        return true;
    }
};

// Horizontal scroll that keeps tile `i` in view; returns the new offset.
function scrollFor(offset, i, tileW, gap, viewW, total) {
    let left = i * (tileW + gap), right = left + tileW;
    if (left < offset) offset = left;
    if (right > offset + viewW) offset = right - viewW;
    return Math.max(0, Math.min(offset, total * (tileW + gap) - gap - viewW));
}
