// Every pose draws, at panel and card sizes, and nothing is cut off. Also writes the pose sheet
// docs/eye-sheet.png. Run: cjs tests/eye-draw.test.js
imports.gi.versions.GdkPixbuf = '2.0';
const GLib = imports.gi.GLib;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Cairo = imports.cairo;
const System = imports.system;
const ROOT = GLib.path_get_dirname(GLib.path_get_dirname(System.programPath));
imports.searchPath.unshift(ROOT + '/extensions/big-brother-eye@liquid-glass');
const E = imports.glassEye;

const WHITE = [0.93, 0.93, 0.94, 1];
const TMP = GLib.dir_make_tmp('eye-draw-XXXXXX');
let failed = 0, drawn = 0;

function surface(w, h) { let s = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h); return [s, new Cairo.Context(s)]; }

// All the poses the brain can produce, moods at several strengths, gaze in the corners.
function poses() {
    let list = [{}, { open: 0.7 }, { open: 0.4 }, { open: 0.15 }, { open: 0 }, { pupil: 1.38 }];
    for (let gx of [-1, 1]) for (let gy of [-1, 1]) list.push({ gx, gy, pupil: 1.38 });
    for (let k of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1]) {
        list.push({ angry: k }, { lazy: k }, { happy: k }, { angry: k, happy: 1 - k }, { lazy: 1 - k, angry: k });
        list.push({ angry: k, gx: 1, gy: 1, pupil: 1.38 }, { lazy: k, gx: -1, open: 0.5 });
    }
    for (let shakeX of [-0.2, 0.2]) for (let shakeY of [-0.42, 0.42]) list.push({ happy: 1, shakeX, shakeY });
    list.push({ lashes: true, breathe: 1 }, { happy: 1, breathe: 1, lashes: true });
    return list;
}

// Ink found outside the w x h box the eye was given: draw with a margin and look at the margin.
function spill(w, h, pose) {
    const M = 6;
    let [s, cr] = surface(w + 2 * M, h + 2 * M);
    cr.translate(M, M);
    E.drawEye(cr, w, h, pose, WHITE);
    drawn++;
    let path = TMP + '/p.png';
    s.writeToPNG(path);
    let pix = GdkPixbuf.Pixbuf.new_from_file(path);
    let data = pix.get_pixels(), row = pix.get_rowstride(), n = pix.get_n_channels();
    let outside = 0, inside = 0;
    for (let y = 0; y < h + 2 * M; y++) {
        for (let x = 0; x < w + 2 * M; x++) {
            let a = data[y * row + x * n + 3];
            // one pixel of antialiasing may touch the edge
            if (x < M - 1 || y < M - 1 || x > w + M || y > h + M) outside = Math.max(outside, a);
            else inside = Math.max(inside, a);
        }
    }
    return { outside, inside };
}

for (let size of [16, 20, 24, 38]) {
    for (let lashes of [false, true]) {
        let worst = 0, blank = [];
        try {
            for (let p of poses()) {
                let pose = Object.assign({ lashes }, p);
                let r = spill(size, size, pose);
                if (r.outside > worst) worst = r.outside;
                if (r.inside < 100) blank.push(JSON.stringify(pose));
            }
            if (worst > 40 || blank.length) throw new Error(`ink outside ${worst}/255, blank: ${blank.join(' ')}`);
            print(`ok   ${size} px ${lashes ? 'lashed' : 'plain'}: every pose draws inside its box (edge ${worst}/255)`);
        } catch (e) {
            failed++;
            print(`FAIL ${size} px ${lashes ? 'lashed' : 'plain'}: ${e.message}`);
        }
    }
}

// ---- the pose sheet ----

const SHEET = [
    // watching: ahead, left, right, up, pointer near, half a blink
    [{}, { gx: -1, gy: 0.3 }, { gx: 1, gy: 0.3 }, { gx: 0.2, gy: -1 }, { pupil: 1.38 }, { open: 0.35 }],
    // the menu opens
    [0, 0.2, 0.4, 0.6, 0.8, 1].map(angry => ({ angry })),
    // a game is running
    [{ lazy: 0.35 }, { lazy: 0.7 }, { lazy: 1 }, { lazy: 1, gx: 1 }, { lazy: 1, gx: -1 }, { lazy: 1, open: 0 }],
    // minitrue watching
    [{}, { gx: -1 }, { gx: 1, gy: -0.5 }, { pupil: 1.38 }, { open: 0.4 }, { open: 0 }].map(p => Object.assign({ lashes: true }, p)),
    // minitrue answering
    [0, 0.2, 0.4, 0.6, 0.8, 1].map(happy => ({ happy, lashes: true })),
];

const CELL_W = 160, CELL_H = 124, PAD = 32, BAR = 76;
const W = CELL_W * 6 + PAD * 2, H = CELL_H * SHEET.length + PAD * 2 + BAR;
let [sheet, cr] = surface(W, H);

function rounded(cr, x, y, w, h, r) {
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

cr.setSourceRGB(0.105, 0.110, 0.125);
rounded(cr, 0, 0, W, H, 24);
cr.fill();

function put(x, y, size, pose) {
    let [s, c] = surface(size, size);
    E.drawEye(c, size, size, pose, WHITE);
    cr.setSourceSurface(s, x, y);
    cr.paint();
}

SHEET.forEach((row, r) => row.forEach((pose, i) => {
    let size = 112;
    put(PAD + i * CELL_W + (CELL_W - size) / 2, PAD + r * CELL_H + (CELL_H - size) / 2, size, pose);
}));

// the sizes it really has, on a strip like the bar: 20, 24 (the bar) and 38 (the card)
let strip = [[20, {}], [20, { angry: 1 }], [20, { lazy: 1 }], [24, { gx: 1 }], [24, { angry: 1 }], [24, { lazy: 1, gx: -1 }],
             [38, { lashes: true }], [38, { lashes: true, happy: 1 }]];
const STEP = 68, SW = STEP * strip.length + 16, SX = (W - SW) / 2, SY = H - PAD - BAR + 24;
cr.setSourceRGB(0.17, 0.18, 0.20);
rounded(cr, SX, SY, SW, 52, 26);
cr.fill();
strip.forEach(([size, pose], i) => put(Math.round(SX + 8 + i * STEP + (STEP - size) / 2), Math.round(SY + (52 - size) / 2), size, pose));

GLib.mkdir_with_parents(ROOT + '/docs', 0o755);
sheet.writeToPNG(ROOT + '/docs/eye-sheet.png');
GLib.unlink(TMP + '/p.png');
GLib.rmdir(TMP);
print(`${drawn} drawings; sheet ${W}x${H} -> docs/eye-sheet.png`);
if (failed) System.exit(1);
