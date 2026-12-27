// The watching eye. A lithograph of one eye: it breathes, blinks now and then, and its gaze
// follows the pointer (eased on the CPU).

// fibres running outward: noise whose angular lattice closes on itself after `n` cells
float fibres(float a, float r, float n, float stretch, float seed) {
    vec2 u = vec2(a / 6.28318530718 * n, r * stretch), i = floor(u), f = fract(u);
    f = f * f * (3.0 - 2.0 * f);
    float x0 = mod(i.x, n), x1 = mod(i.x + 1.0, n), y = i.y + seed;
    return mix(mix(hash21(vec2(x0, y)), hash21(vec2(x1, y)), f.x),
               mix(hash21(vec2(x0, y + 1.0)), hash21(vec2(x1, y + 1.0)), f.x), f.y);
}

// one short natural blink every so often; 1 = open. lib.js blinking() knows the same two clocks.
float openness() {
    float a = mod(u_time + 4.0, 12.0), b = mod(u_time + 71.0, 80.0);      // both divide LOOP
    float o = 1.0;
    if (a < 0.34) o = min(o, a < 0.12 ? 1.0 - a / 0.12 : smoothstep(0.12, 0.34, a));
    if (b < 0.34) o = min(o, b < 0.12 ? 1.0 - b / 0.12 : smoothstep(0.12, 0.34, b));
    return o;
}

const float HW = 0.470;                                    // half width of the eye

float upperLid(float x) {                                  // x in -1..1
    float s = max(1.0 - x * x, 0.0);
    return 0.205 * pow(s, 0.92) * (1.0 - 0.10 * x) + 0.010 * x;
}
float lowerLid(float x) {
    float s = max(1.0 - x * x, 0.0);
    return -0.150 * pow(s, 0.98) * (1.0 + 0.12 * x) + 0.010 * x;
}

// One lash: a bow from its root, thick at the skin and gone at the tip. Returns coverage.
float lash(vec2 d, float ang, float len, float bow, float wd) {
    vec2 dir = vec2(sin(ang), cos(ang));
    float u = dot(d, dir) / len;
    if (u < -0.04 || u > 1.0) return 0.0;
    float v = dot(d, vec2(dir.y, -dir.x)) - bow * len * u * u;
    float slope = 2.0 * bow * u;
    float t = 1.0 - max(u, 0.0);
    return clamp(0.5 - (abs(v) / sqrt(1.0 + slope * slope) - wd * t * (0.45 + 0.55 * t)) / aaw(), 0.0, 1.0)
           * smoothstep(0.0, 0.25, t);
}

// upper lashes in loose groups of three that lean together, longest past the middle; sparse ones below
float lashes(vec2 p, float open) {
    float cov = 0.0;
    const float N = 72.0;
    float up = smoothstep(0.10, 0.80, open);
    float idx = floor((p.x / HW * 0.5 + 0.5) * N);
    if (p.y > -0.175) {
        for (int i = -6; i <= 6; i++) {
            float k = idx + float(i), x = (k + 0.5) / N * 2.0 - 1.0;
            if (abs(x) > 0.95) continue;
            float h = hash21(vec2(k, 3.0)), h2 = hash21(vec2(k, 17.0));
            float tri = mod(k, 3.0) - 1.0, g = hash21(vec2(floor(k / 3.0), 29.0));
            float xr = x + (h2 - 0.5) * 0.010;
            vec2 root = vec2(xr * HW, mix(lowerLid(xr), upperLid(xr), open) + 0.001);
            float len = (0.046 + 0.040 * h * h2 + 0.024 * g) * (1.0 - 0.46 * x * x) * (1.0 + 0.22 * x);
            float ang = x * 0.92 - tri * (0.05 + 0.09 * g) + (h - 0.5) * 0.16;
            ang = mix(3.14159 - ang * 0.75, ang, up);
            float bow = (0.06 + 0.46 * x + 0.16 * (g - 0.5)) * mix(-0.5, 1.0, up);
            cov = max(cov, lash(p - root, ang, len, bow, 0.0023 * (0.75 + 0.55 * h2)));
        }
    }
    if (p.y < 0.02) {
        const float M = 40.0;
        idx = floor((p.x / HW * 0.5 + 0.5) * M);
        for (int i = -2; i <= 2; i++) {
            float k = idx + float(i), x = (k + 0.5) / M * 2.0 - 1.0;
            if (x < -0.72 || x > 0.93) continue;
            float h = hash21(vec2(k, 43.0)), h2 = hash21(vec2(k, 57.0));
            float xr = x + (h2 - 0.5) * 0.030;
            vec2 root = vec2(xr * HW, lowerLid(xr) - 0.0035);
            float len = (0.015 + 0.015 * h) * (0.75 + 0.45 * x);
            cov = max(cov, 0.72 * lash(p - root, 3.14159 - x * 0.85 + (h - 0.5) * 0.40, len, -0.25 * x, 0.00125));
        }
    }
    return cov;
}

vec3 gw_color(vec2 p) {
    float asp = u_res.x / u_res.y, day = u_day;
    vec2 c = vec2(asp * 0.5, 0.555), q = p - c;
    float r0 = length(q * vec2(0.82, 1.0));

    // paper / ink ground with a slow poster sunburst and faint engraved rings
    vec3 bgN = mix(vec3(0.196, 0.112, 0.090), vec3(0.040, 0.042, 0.060), smoothstep(0.05, 0.95, r0));
    vec3 bgD = mix(vec3(0.690, 0.615, 0.530), vec3(0.345, 0.325, 0.320), smoothstep(0.10, 1.05, r0));
    vec3 col = mix(bgN, bgD, day);
    float ang = atan(q.y, q.x + 1e-5) + W(1.0);
    float edge = 0.030 / max(r0, 0.2);
    float ray = smoothstep(-edge, edge, sin(ang * 36.0) * 0.35);
    float rayFade = smoothstep(0.36, 0.66, r0) * (1.0 - smoothstep(0.80, 1.30, r0));
    col *= 1.0 + (ray - 0.5) * rayFade * mix(0.26, 0.105, day);
    float ring = abs(fract(r0 * 22.0 - u_time * (22.0 * 0.004)) - 0.5);
    float rings = smoothstep(0.070, 0.0, ring) * smoothstep(0.38, 0.55, r0) * exp(-2.6 * max(r0 - 0.55, 0.0));
    col += mix(vec3(0.034, 0.024, 0.016), vec3(-0.038), day) * rings;
    float paper = vnoise(p * 210.0) - 0.5 + 0.6 * (vnoise(p * 55.0) - 0.5);
    col *= 1.0 + paper * mix(0.060, 0.045, day);

    float x = q.x / HW, ax = abs(x);
    float open = openness();
    float breath = sin(W(150.0));                              // one breath every 8 s
    float up = upperLid(x), lo = lowerLid(x);
    float yu = mix(lo, up, open);
    float in1 = step(ax, 1.0);

    // ---- skin: the socket falls away from the light, the lid is a soft roll under its fold -----------
    float above = max(q.y - up, 0.0), below = max(lo - q.y, 0.0);
    if (r0 < 0.62) {
        float wide = smoothstep(1.42, 0.60, ax);
        float cf = smoothstep(1.14, 0.40, ax);
        float crease = up * 1.20 + 0.052 + 0.012 * x;                           // the fold
        float roll = clamp((q.y - up) / max(crease - up, 1e-3), 0.0, 1.0);      // 0 at the lashes, 1 in the fold
        float onLid = step(up, q.y) * step(q.y, crease) * cf;
        float socket = bump(max(above, below) / 0.105) * wide;
        col *= 1.0 - socket * mix(0.36, 0.20, day);
        // the lid's own roundness: a band of light along its middle
        float band = bump((roll - 0.46) / 0.27) * onLid * smoothstep(0.95, 0.15, abs(x + 0.18));
        col += mix(vec3(0.120, 0.070, 0.050), vec3(0.160, 0.140, 0.120), day) * band;
        col *= 1.0 - onLid * smoothstep(0.62, 1.0, roll) * mix(0.40, 0.24, day);
        float fd = q.y - crease;
        col *= 1.0 - (bump(fd / 0.0042) * 0.55 + step(0.0, fd) * bump(fd / 0.030) * 0.42) * cf * mix(1.0, 0.72, day);
        // brow bone above, cheek below
        col += mix(vec3(0.042, 0.024, 0.017), vec3(0.055, 0.050, 0.042), day) * bump((q.y - crease - 0.085) / 0.050) * cf;
        float bag = lo * 1.16 - 0.040;
        float bf = smoothstep(1.02, 0.30, abs(x - 0.06));
        col *= 1.0 - bump((q.y - bag) / 0.0130) * bf * mix(0.30, 0.17, day);
        col += mix(vec3(0.040, 0.023, 0.017), vec3(0.060, 0.054, 0.046), day) * bump((q.y - lo + 0.017) / 0.0095) * smoothstep(1.0, 0.45, ax);
        // engraver's hatching where the shade is deepest
        float hatch = smoothstep(0.30, 0.0, abs(fract((q.y - crease * 0.92) * 118.0) - 0.5));
        float where_ = smoothstep(0.30, 1.0, socket) * smoothstep(0.55, 0.90, ax + 0.9 * above) * step(1e-5, above + below + step(1.0, ax));
        col *= 1.0 - hatch * where_ * mix(0.16, 0.10, day);
    }

    float inEye = cover(max(q.y - yu, lo - q.y)) * in1;
    if (inEye > 0.0) {
        // the eyeball: a lit sphere, bluish where it turns away
        vec2 n = vec2(q.x / 0.56, (q.y + 0.01) / 0.40);
        float nz = sqrt(max(1.0 - dot(n, n), 0.0));
        float lamb = clamp(dot(vec3(n, nz), vec3(-0.35, 0.45, 0.82)), 0.0, 1.0);
        vec3 sclera = mix(vec3(0.520, 0.455, 0.400), vec3(0.930, 0.900, 0.850), day) * mix(0.26, 1.03, lamb * lamb);
        sclera = mix(sclera, sclera * vec3(0.88, 0.96, 1.08), 0.7 * smoothstep(0.85, 0.35, lamb));
        // thread veins: thin ridges of a noise, only towards the corners
        float corner = smoothstep(0.42, 0.98, ax);
        vec2 vq = vec2(q.x * 11.0, q.y * 40.0 + q.x * q.y * 60.0) + (vnoise(q * 40.0) - 0.5) * 1.1;
        float vein = smoothstep(0.055, 0.0, abs(vnoise(vq + 40.0) - 0.5)) * smoothstep(0.35, 0.8, vnoise(q * 17.0 + 9.0));
        sclera *= 1.0 - vein * corner * mix(vec3(0.05, 0.50, 0.50), vec3(0.03, 0.34, 0.34), day);
        sclera = mix(sclera, sclera * vec3(1.02, 0.74, 0.69), smoothstep(0.66, 1.0, ax));
        vec3 eye = sclera;

        // gaze: the iris rides on the ball, so it narrows as it turns away
        vec2 m = u_pointer / u_res.y - c;
        vec2 gaze = m / (1.0 + 1.6 * length(m)) * vec2(0.155, 0.085);
        gaze += vec2(0.004 * sin(W(97.0)), 0.003 * sin(W(131.0) + 1.0));      // never dead still
        vec2 d = q - gaze, dir = gaze / max(length(gaze), 1e-4);
        float fore = 1.0 - 0.9 * dot(gaze, gaze) / 0.02 * 0.16;
        d += dir * dot(d, dir) * (1.0 / fore - 1.0);
        float r = length(d), R = 0.163;
        float pr = 0.056 + 0.006 * breath;

        eye *= 1.0 - 0.26 * bump((r - R) / 0.020);                              // the ball darkens round the iris
        if (r < R + 0.012) {
            float a = atan(d.y, d.x + 1e-5);
            float t = clamp((r - pr) / (R - pr), 0.0, 1.0);
            float sway = (fibres(a, t, 22.0, 3.0, 11.0) - 0.5) * 0.070;
            float bundle = fibres(a + sway, t, 44.0, 1.6, 9.0);                   // thick strands
            float f1 = fibres(a + sway * 0.7, t, 110.0, 2.2, 1.0);                // threads
            float f2 = fibres(a - sway * 0.5, t, 210.0, 3.6, 5.0);                // and hairs between them
            float zig = (fibres(a, 0.0, 30.0, 1.0, 2.0) - 0.5) * 0.13 + (f1 - 0.5) * 0.09;
            float ruff = 0.29 + zig;                                             // the collarette, a ragged ring
            // crypts: a few soft gaps between the strands just outside it
            float cell = a / 6.28318530718 * 19.0 + sway * 4.0, ci = mod(floor(cell), 19.0);
            float ch = hash21(vec2(ci, 61.0)), cc = 0.42 + 0.20 * ch, cx = (fract(cell) - 0.5) / (0.20 + 0.22 * ch);
            float crypt = smoothstep(1.0, 0.10, length(vec2(cx, (t - cc) / (0.09 + 0.09 * ch)))) * step(0.52, hash21(vec2(ci, 71.0)));

            vec3 inner = mix(vec3(0.690, 0.425, 0.170), vec3(0.690, 0.510, 0.255), day);
            vec3 outer = mix(vec3(0.360, 0.112, 0.074), vec3(0.285, 0.390, 0.430), day);
            vec3 rim = mix(vec3(0.165, 0.040, 0.040), vec3(0.110, 0.180, 0.230), day);
            vec3 iris = mix(inner, outer, smoothstep(ruff - 0.14, ruff + 0.30, t));
            iris = mix(iris, rim, smoothstep(0.55, 1.0, t + (bundle - 0.5) * 0.22));
            float weave = 0.40 * bundle + 0.38 * f1 + 0.22 * f2;
            iris *= 0.27 + 1.55 * smoothstep(0.17, 0.88, weave);
            iris += inner * bump((t - ruff) / 0.075) * (0.06 + 0.46 * f1 * f2);
            iris *= 1.0 - 0.50 * crypt;
            iris *= 1.0 - 0.13 * bump((fract(t * 5.2 + zig * 1.6) - 0.5) / 0.16) * smoothstep(0.55, 0.75, t);   // furrows
            // the cornea gathers light on the side away from the lamp
            float caustic = smoothstep(-0.25, 1.0, dot(d / max(r, 1e-4), vec2(0.55, -0.83)));
            iris *= 0.66 + 1.02 * caustic * smoothstep(0.05, 0.60, t);
            iris *= 1.0 - 0.72 * smoothstep(0.80, 1.0, t);                         // limbal ring
            iris *= 0.42 + 0.58 * smoothstep(0.0, 0.10, t);
            float pedge = pr + (fibres(a, 0.0, 48.0, 1.0, 3.0) - 0.5) * 0.0022;
            iris = mix(iris, vec3(0.012, 0.008, 0.010), clamp(0.5 - (r - pedge) / (aaw() * 2.0), 0.0, 1.0));
            eye = mix(eye, iris, clamp(0.5 - (r - R) / 0.0085, 0.0, 1.0));
        }
        // the pink corner, wet
        vec2 tq = (q - vec2(-0.432, -0.010)) / vec2(0.034, 0.017);
        float tear = smoothstep(1.20, 0.35, length(tq + vec2(0.0, 0.25 * tq.x * tq.x)));
        eye = mix(eye, mix(vec3(0.300, 0.135, 0.115), vec3(0.800, 0.520, 0.470), day) * (0.78 + 0.35 * tq.y), tear * 0.85);
        eye += mix(vec3(0.22, 0.18, 0.15), vec3(0.24), day) * bump(length((q - vec2(-0.424, 0.000)) / vec2(0.006, 0.0022)));

        // the upper lid and its lashes shade the ball
        float drop = yu - q.y;
        eye *= mix(0.24, 1.0, smoothstep(-0.004, 0.084, drop));
        eye *= mix(0.60, 1.0, smoothstep(0.0, 0.022, q.y - lo));
        eye *= 1.0 - 0.46 * smoothstep(0.55, 1.0, ax);

        // two catchlights sit on the cornea and stay put when the eye looks round
        vec2 c1 = d - vec2(-0.056, 0.054) + gaze * 0.35;
        c1 = vec2(c1.x * 0.94 - c1.y * 0.34, c1.x * 0.34 + c1.y * 0.94);         // it leans with the cornea
        float l1 = sdBox(c1, vec2(0.0), vec2(0.0030, 0.0085)) - 0.0125;
        float glint = smoothstep(0.0040, -0.0040, l1) * (0.74 + 0.26 * smoothstep(-0.018, 0.012, c1.y));
        eye = mix(eye, vec3(0.970, 0.945, 0.890), glint * mix(0.88, 0.95, day));
        vec2 c2 = d - vec2(0.050, -0.058) + gaze * 0.25;
        c2 = vec2(c2.x * 0.80 + c2.y * 0.60, -c2.x * 0.60 + c2.y * 0.80);
        eye = mix(eye, vec3(0.92, 0.84, 0.72), bump(length(c2 / vec2(1.7, 0.75)) / 0.0105) * 0.38);
        float arc = bump((length(d) - 0.137) / 0.0050) * smoothstep(0.62, 0.95, dot(normalize(d + 1e-5), vec2(-0.90, 0.43)));
        eye += vec3(0.150, 0.140, 0.125) * arc;                                  // the wet rim of the cornea
        col = mix(col, eye, inEye);
    }

    // the closing lid is the same skin as above it, rounder in the middle
    if (open < 0.995) {
        float roll = clamp((q.y - yu) / max(up - yu, 1e-3), 0.0, 1.0);
        col *= 1.0 + (0.42 * bump((roll - 0.42) / 0.36) - 0.10) * smoothstep(1.0, 0.86, roll) * cover(max(q.y - up, yu - q.y)) * in1;
    }

    // waterline with its wet edge, lid rim and lashes
    float ends = smoothstep(1.015, 0.90, ax);
    float wl = max(abs(q.y - lo - 0.0062) - 0.0058, 0.0);
    col = mix(col, mix(vec3(0.225, 0.112, 0.094), vec3(0.800, 0.620, 0.565), day), cover(wl) * ends * 0.80 * in1);
    float wet = bump((q.y - lo - 0.0122) / 0.0013) * ends * (0.35 + 0.65 * vnoise(vec2(q.x * 44.0, 2.0))) * smoothstep(0.92, 0.55, ax);
    col += mix(vec3(0.200, 0.160, 0.130), vec3(0.200), day) * wet * step(lo, yu - 0.02);
    vec3 ink = mix(vec3(0.012, 0.007, 0.009), vec3(0.120, 0.085, 0.080), day);
    col = mix(col, mix(vec3(0.120, 0.072, 0.055), vec3(0.330, 0.235, 0.200), day), bump((q.y - lo + 0.0030) / 0.0020) * ends * 0.62);
    float slope = (mix(lowerLid(x + 0.01), upperLid(x + 0.01), open) - yu) / (0.01 * HW);
    float du = abs(q.y - yu - 0.002) / sqrt(1.0 + slope * slope);
    col = mix(col, ink, cover(du - 0.0054 * (1.0 - 0.5 * x * x)) * ends);
    if (ax < 1.12 && q.y > -0.24 && q.y < 0.32) col = mix(col, ink, lashes(q, open) * 0.94);
    return col;
}
