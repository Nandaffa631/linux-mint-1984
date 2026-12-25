// The watching eye. A dim lithograph of one eye: it breathes, blinks now and then, and its gaze
// follows the pointer (eased on the CPU).

// fibres running outward: noise whose angular lattice closes on itself after `n` cells
float fibres(float a, float r, float n, float stretch, float seed) {
    float u = a / 6.28318530718 * n;
    vec2 i = floor(vec2(u, r * stretch)), f = fract(vec2(u, r * stretch));
    f = f * f * (3.0 - 2.0 * f);
    float x0 = mod(i.x, n), x1 = mod(i.x + 1.0, n);
    float h00 = hash21(vec2(x0, i.y + seed)), h10 = hash21(vec2(x1, i.y + seed));
    float h01 = hash21(vec2(x0, i.y + 1.0 + seed)), h11 = hash21(vec2(x1, i.y + 1.0 + seed));
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

// one short natural blink every so often; 1 = open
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

// tapered lashes: each grows from its own root along the lid and curls as it goes
float lashes(vec2 p, float open) {
    float cov = 0.0;
    const float N = 64.0;
    float idx = floor((p.x / HW * 0.5 + 0.5) * N);
    for (int i = -7; i <= 7; i++) {
        float k = idx + float(i);
        float x = (k + 0.5) / N * 2.0 - 1.0;
        if (abs(x) > 0.94) continue;
        float h = hash21(vec2(k, 3.0)), h2 = hash21(vec2(k, 17.0));
        vec2 a = vec2((x + (h2 - 0.5) * 0.02) * HW, mix(lowerLid(x), upperLid(x), open) + 0.002);
        float len = (0.040 + 0.030 * h) * (1.0 - 0.60 * x * x) + 0.008;
        float up = smoothstep(0.1, 0.8, open);
        float th = mix(-1.57, 1.57, up) - x * 0.85 - 0.12 + (h2 - 0.5) * 0.22;      // fan outwards
        float curl = -(0.15 + x * 0.95) * mix(-0.6, 1.0, up) * 0.55;                // and bend away
        float wd = 0.0026 * (0.75 + 0.5 * h);
        for (int j = 0; j < 4; j++) {
            float u = float(j) / 4.0;
            float t = th + curl * (u * 1.9 - 0.5);
            vec2 b = a + vec2(cos(t), sin(t)) * len * 0.25;
            cov = max(cov, cover(sdSeg(p, a, b) - wd * (1.0 - 0.86 * u)));
            a = b;
        }
    }
    return cov;
}

vec3 gw_color(vec2 p) {
    float asp = u_res.x / u_res.y;
    float day = u_day;
    vec2 c = vec2(asp * 0.5, 0.555);
    vec2 q = p - c;
    float r0 = length(q * vec2(0.82, 1.0));

    // paper / ink ground with a slow poster sunburst and faint engraved rings
    vec3 bgN = mix(vec3(0.130, 0.076, 0.068), vec3(0.038, 0.036, 0.048), smoothstep(0.05, 0.95, r0));
    vec3 bgD = mix(vec3(0.600, 0.545, 0.485), vec3(0.330, 0.310, 0.305), smoothstep(0.10, 1.05, r0));
    vec3 col = mix(bgN, bgD, day);
    float ang = atan(q.y, q.x + 1e-5) + W(1.0);
    float ray = smoothstep(-0.25, 0.25, sin(ang * 36.0));
    float rayFade = smoothstep(0.34, 0.62, r0) * (1.0 - smoothstep(0.75, 1.25, r0));
    col *= 1.0 + (ray - 0.5) * rayFade * mix(0.22, 0.085, day);
    float ring = abs(fract(r0 * 22.0 - u_time * (22.0 * 0.004)) - 0.5);
    float rings = smoothstep(0.075, 0.0, ring) * smoothstep(0.36, 0.55, r0) * exp(-2.6 * max(r0 - 0.55, 0.0));
    col += mix(vec3(0.030, 0.022, 0.015), vec3(-0.035), day) * rings;
    float paper = vnoise(p * 210.0) - 0.5 + 0.6 * (vnoise(p * 55.0) - 0.5);
    col *= 1.0 + paper * mix(0.055, 0.045, day);

    float x = q.x / HW;
    float open = openness();
    float breath = sin(W(150.0));                              // one breath every 8 s
    float up = upperLid(x), lo = lowerLid(x);
    float yu = mix(lo, up, open);

    // soft socket: the skin darkens around the opening, and a fold sits above the upper lid
    float near = bump(max(q.y - up, max(lo - q.y, 0.0)) / 0.085) * smoothstep(1.35, 0.55, abs(x));
    col *= 1.0 - near * mix(0.45, 0.26, day);
    float crease = up * 1.30 + 0.040;
    float cf = smoothstep(1.16, 0.45, abs(x));
    col *= 1.0 - bump((q.y - crease) / 0.012) * cf * mix(0.45, 0.30, day);
    col += bump((q.y - crease + 0.016) / 0.012) * cf * mix(vec3(0.030, 0.018, 0.012), vec3(0.055), day);
    float bag = lo * 1.20 - 0.030;
    col *= 1.0 - bump((q.y - bag) / 0.011) * smoothstep(1.0, 0.35, abs(x)) * mix(0.28, 0.16, day);

    float inEye = cover(max(q.y - yu, lo - q.y)) * step(abs(x), 1.0);
    if (inEye > 0.0) {
        // the eyeball: a lit sphere
        vec2 n = vec2(q.x / 0.56, (q.y + 0.01) / 0.40);
        float nz = sqrt(max(1.0 - dot(n, n), 0.0));
        float lamb = clamp(dot(vec3(n, nz), vec3(-0.35, 0.45, 0.82)), 0.0, 1.0);
        vec3 sclera = mix(vec3(0.475, 0.410, 0.365), vec3(0.905, 0.870, 0.815), day)
                      * mix(0.26, 1.02, lamb * lamb);
        float veins = smoothstep(0.62, 0.90, vnoise(vec2(q.x * 26.0, q.y * 60.0 + vnoise(q * 30.0) * 3.0)));
        sclera *= 1.0 - veins * smoothstep(0.45, 0.95, abs(x)) * vec3(0.02, 0.22, 0.22);
        sclera = mix(sclera, sclera * vec3(1.02, 0.72, 0.68), smoothstep(0.70, 1.0, abs(x)));
        vec3 eye = sclera;

        // gaze: the iris rides on the ball, so it narrows as it turns away
        vec2 m = (u_pointer / u_res.y - c);
        vec2 gaze = m / (1.0 + 1.6 * length(m));
        gaze *= vec2(0.155, 0.085);
        gaze += vec2(0.004 * sin(W(97.0)) , 0.003 * sin(W(131.0) + 1.0));     // never dead still
        vec2 d = q - gaze;
        vec2 dir = gaze / max(length(gaze), 1e-4);
        float fore = 1.0 - 0.9 * dot(gaze, gaze) / 0.02 * 0.16;
        d += dir * dot(d, dir) * (1.0 / fore - 1.0);
        float r = length(d);
        float a = atan(d.y, d.x + 1e-5);
        float R = 0.163;
        float pr = 0.056 + 0.006 * breath;

        if (r < R + 0.02) {
            float t = clamp((r - pr) / (R - pr), 0.0, 1.0);
            float wob = (fibres(a, r, 24.0, 30.0, 11.0) - 0.5) * 0.016;
            float f1 = fibres(a + wob * 3.0, r + wob, 90.0, 26.0, 1.0);
            float f2 = fibres(a - wob * 2.0, r, 170.0, 48.0, 5.0);
            float f3 = fibres(a, r + wob, 38.0, 60.0, 9.0);
            float collar = bump((t - 0.30 - (fibres(a, r, 30.0, 8.0, 2.0) - 0.5) * 0.16) / 0.085);
            vec3 inner = mix(vec3(0.640, 0.430, 0.190), vec3(0.700, 0.500, 0.230), day);
            vec3 outer = mix(vec3(0.235, 0.075, 0.070), vec3(0.230, 0.300, 0.330), day);
            vec3 iris = mix(inner, outer, smoothstep(0.16, 0.62, t + (f3 - 0.5) * 0.35));
            iris *= 0.55 + 0.95 * f1 * (0.55 + 0.45 * f2);
            iris += inner * collar * 0.28 * (0.4 + f2);
            iris *= 1.0 - 0.35 * smoothstep(0.55, 0.85, f3) * smoothstep(0.35, 0.7, t);   // crypts
            // the cornea gathers light on the side away from the lamp
            float caustic = smoothstep(-0.2, 1.0, dot(d / max(r, 1e-4), vec2(0.55, -0.83)));
            iris *= 0.70 + 0.95 * caustic * smoothstep(0.1, 0.7, t);
            iris *= mix(0.98, 1.08, day);
            iris *= 1.0 - 0.80 * smoothstep(0.72, 1.0, t);                                    // limbal ring
            iris *= 0.75 + 0.25 * smoothstep(0.0, 0.14, t);
            vec3 pupil = vec3(0.012, 0.008, 0.010);
            float pedge = pr + (fibres(a, 0.0, 40.0, 1.0, 3.0) - 0.5) * 0.0018;
            iris = mix(iris, pupil, clamp(0.5 - (r - pedge) / (aaw() * 2.0), 0.0, 1.0));
            float m_ir = clamp(0.5 - (r - R) / 0.008, 0.0, 1.0);
            eye = mix(eye, iris, m_ir);
        }
        // the upper lid shades the ball
        float shade = smoothstep(0.0, 0.085, yu - q.y);
        eye *= mix(0.30, 1.0, shade);
        eye *= mix(0.62, 1.0, smoothstep(0.0, 0.022, q.y - lo));
        eye *= 1.0 - 0.45 * smoothstep(0.55, 1.0, abs(x));

        // two catchlights sit on the cornea and stay put when the eye looks round
        vec2 c1 = d - vec2(-0.058, 0.052) + gaze * 0.35;
        float l1 = sdBox(c1, vec2(0.0), vec2(0.003, 0.006)) - 0.014;
        eye = mix(eye, vec3(0.960, 0.935, 0.880), smoothstep(0.009, -0.006, l1) * mix(0.85, 0.95, day));
        vec2 c2 = d - vec2(0.047, -0.055) + gaze * 0.25;
        eye = mix(eye, vec3(0.90, 0.82, 0.70), bump(length(c2) / 0.011) * 0.45);
        col = mix(col, eye, inEye);
    }

    // skin of the closing lid
    if (open < 0.995) {
        float lidSkin = cover(max(q.y - up, yu - q.y)) * step(abs(x), 1.0);
        vec3 skin = mix(vec3(0.115, 0.068, 0.062), vec3(0.480, 0.405, 0.365), day)
                    * (0.75 + 0.45 * smoothstep(yu, up + 0.001, q.y));
        col = mix(col, skin, lidSkin);
    }

    // waterline, lid edges and lashes
    float ends = smoothstep(1.015, 0.90, abs(x));
    float wl = max(abs(q.y - lo - 0.006) - 0.0055, 0.0);
    col = mix(col, mix(vec3(0.190, 0.095, 0.080), vec3(0.740, 0.560, 0.510), day), cover(wl) * ends * 0.75 * step(abs(x), 1.0));
    vec3 ink = mix(vec3(0.010, 0.006, 0.008), vec3(0.120, 0.085, 0.080), day);
    float brass = bump((q.y - lo + 0.0035) / 0.0022) * ends;
    col = mix(col, mix(vec3(0.350, 0.255, 0.155), vec3(0.230, 0.160, 0.130), day), brass * 0.75);
    float slope = (mix(lowerLid(x + 0.01), upperLid(x + 0.01), open) - yu) / (0.01 * HW);
    float du = abs(q.y - yu - 0.002) / sqrt(1.0 + slope * slope);
    col = mix(col, ink, cover(du - 0.0052 * (1.0 - 0.5 * x * x)) * ends);
    float hi = bump((q.y - yu - 0.014) / 0.0030) * ends * smoothstep(1.0, 0.3, abs(x));
    col += mix(vec3(0.150, 0.105, 0.062), vec3(0.110), day) * hi;
    if (abs(x) < 1.1 && q.y > -0.22 && q.y < 0.34)
        col = mix(col, ink, lashes(q, open));
    return col;
}
