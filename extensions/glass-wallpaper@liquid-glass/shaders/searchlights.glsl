// London, 1984: the white pyramid of the Ministry of Truth, St Paul's, the clock tower (striking
// thirteen), four power station chimneys, barrage balloons and slow searchlights.

vec2 gP;            // current point
float gAsp;

float cloudNoise(vec2 q) {
    float s = 0.5 * vnoise(q);
    s += 0.25 * vnoise(q * 2.0 + 17.0);
    s += 0.125 * vnoise(q * 4.0 + 5.0);
    s += 0.0625 * vnoise(q * 8.0);
    return s / 0.9375;
}

// ---- searchlights ------------------------------------------------------------------------------
float beam(vec2 p, vec2 o, float ang, float spread) {
    vec2 d = vec2(sin(ang), cos(ang)), v = p - o;
    float along = dot(v, d), across = dot(v, vec2(d.y, -d.x));
    if (along <= 0.0) return 0.0;
    float w = 0.004 + spread * along;
    float core = bump(across / w), skirt = bump(across / (w * 2.6));
    return (0.75 * core + 0.25 * skirt) * smoothstep(0.0, 0.10, along) * (0.25 + 0.75 * exp(-along * 1.5));
}
// bright patch where a beam meets the cloud deck
float spot(vec2 p, vec2 o, float ang, float h) {
    float x = o.x + tan(ang) * (h - o.y);
    vec2 q = (p - vec2(x, h)) / vec2(0.085 / cos(ang), 0.034);
    return exp(-dot(q, q));
}

// ---- city ---------------------------------------------------------------------------------------
float roofFar(float x) {
    float c = floor(x * 26.0);
    float h = 0.150 + 0.060 * hash21(vec2(c, 1.0)) + 0.025 * sin(x * 2.3 + 1.0);
    h += 0.030 * step(0.82, hash21(vec2(c, 2.0))) * step(abs(fract(x * 26.0) - 0.5), 0.12);
    return h;
}
float sdPyramid(vec2 p, float cx) {                 // terrace after terrace
    float d = 1e3;
    for (int i = 0; i < 9; i++) {
        float k = float(i);
        float half_w = 0.190 - 0.0180 * k;
        float top = 0.175 + 0.040 * k;
        d = min(d, sdBox(p, vec2(cx, top * 0.5), vec2(half_w, top * 0.5)));
    }
    return d;
}
float sdPauls(vec2 p, float cx) {
    float d = sdBox(p, vec2(cx, 0.090), vec2(0.150, 0.090));            // nave
    d = min(d, sdBox(p, vec2(cx, 0.200), vec2(0.066, 0.040)));           // drum
    d = min(d, sdBox(p, vec2(cx, 0.242), vec2(0.074, 0.006)));
    vec2 q = p - vec2(cx, 0.245);
    float dome = (length(q / vec2(1.0, 1.12)) - 0.064);
    d = min(d, max(dome, -q.y));
    d = min(d, sdBox(p, vec2(cx, 0.325), vec2(0.011, 0.018)));           // lantern
    d = min(d, sdBox(p, vec2(cx, 0.355), vec2(0.0018, 0.016)));          // cross
    d = min(d, sdBox(p, vec2(cx, 0.360), vec2(0.0075, 0.0016)));
    d = min(d, sdBox(p, vec2(cx - 0.130, 0.205), vec2(0.020, 0.040)));   // west towers
    d = min(d, sdBox(p, vec2(cx + 0.130, 0.205), vec2(0.020, 0.040)));
    d = min(d, sdSeg(p, vec2(cx - 0.130, 0.240), vec2(cx - 0.130, 0.272)) - 0.0045);
    d = min(d, sdSeg(p, vec2(cx + 0.130, 0.240), vec2(cx + 0.130, 0.272)) - 0.0045);
    return d;
}
float spire(vec2 p, vec2 base, float half_w, float h) {
    vec2 q = p - base;
    float side = (abs(q.x) * h + q.y * half_w - half_w * h) / sqrt(h * h + half_w * half_w);
    return max(side, -q.y);
}
float sdClockTower(vec2 p, float cx) {
    float d = sdBox(p, vec2(cx, 0.165), vec2(0.028, 0.165));             // shaft
    d = min(d, sdBox(p, vec2(cx, 0.355), vec2(0.037, 0.033)));           // clock stage
    d = min(d, sdBox(p, vec2(cx, 0.392), vec2(0.041, 0.005)));
    d = min(d, sdBox(p, vec2(cx, 0.412), vec2(0.027, 0.016)));
    d = min(d, spire(p, vec2(cx, 0.427), 0.033, 0.085));
    d = min(d, sdSeg(p, vec2(cx, 0.505), vec2(cx, 0.540)) - 0.0016);
    d = min(d, sdBox(p, vec2(cx - 0.145, 0.085), vec2(0.115, 0.085)));   // the long hall beside it
    for (int i = 0; i < 6; i++) {                                        // its pinnacles
        float x = cx - 0.245 + 0.040 * float(i);
        d = min(d, spire(p, vec2(x, 0.165), 0.008, 0.032));
    }
    return d;
}
float sdPower(vec2 p, float cx) {                    // four pale chimneys over a brick block
    float d = sdBox(p, vec2(cx, 0.090), vec2(0.130, 0.090));
    d = min(d, sdBox(p, vec2(cx, 0.190), vec2(0.075, 0.020)));
    for (int i = 0; i < 4; i++) {
        float x = cx + ((i < 2) ? -0.115 : 0.080) + mod(float(i), 2.0) * 0.038;
        float top = (mod(float(i), 2.0) < 0.5) ? 0.305 : 0.290;
        float half_w = 0.010 - 0.0025 * clamp((p.y - 0.18) / 0.12, 0.0, 1.0);
        d = min(d, sdBox(p, vec2(x, top * 0.5), vec2(half_w, top * 0.5)));
    }
    return d;
}
// near terraced houses: gables, chimney stacks and pots. Returns signed distance.
float sdRoofs(vec2 p) {
    float cw = 0.095;
    float c = floor(p.x / cw);
    float lx = p.x - (c + 0.5) * cw;
    float base = 0.052 + 0.034 * hash21(vec2(c, 7.0));
    float gable = 0.016 + 0.020 * hash21(vec2(c, 8.0));
    float flatTop = step(0.55, hash21(vec2(c, 9.0)));
    float roof = base + mix(gable * max(1.0 - abs(lx) / (cw * 0.5), 0.0), 0.006, flatTop);
    float d = p.y - roof;
    float side = (hash21(vec2(c, 10.0)) < 0.5) ? -0.026 : 0.024;
    float top = base + gable * 0.9 + 0.012;
    d = min(d, sdBox(vec2(lx, p.y), vec2(side, top * 0.5), vec2(0.0085, top * 0.5)));
    d = min(d, sdBox(vec2(lx, p.y), vec2(side - 0.0045, top + 0.0055), vec2(0.0022, 0.0055)));
    d = min(d, sdBox(vec2(lx, p.y), vec2(side + 0.0045, top + 0.0055), vec2(0.0022, 0.0055)));
    return d;
}

// a grid of small windows; a few turn on or off very slowly
float windows(vec2 p, vec2 cell, float density) {
    vec2 g = p / cell, id = floor(g), f = fract(g);
    float h = hash21(id);
    float t = u_time / 40.0 + h * 40.0;
    float k = mod(floor(t), 30.0);
    float a = step(1.0 - density, hash21(id + k * 13.0 * step(0.7, hash21(id + 5.0))));
    float b = step(1.0 - density, hash21(id + mod(k + 1.0, 30.0) * 13.0 * step(0.7, hash21(id + 5.0))));
    float on = mix(a, b, smoothstep(0.96, 1.0, fract(t)));
    float e = aaw() / cell.x;
    float wx = smoothstep(0.30 - e, 0.30 + e, f.x) * (1.0 - smoothstep(0.70 - e, 0.70 + e, f.x));
    e = aaw() / cell.y;
    float wy = smoothstep(0.28 - e, 0.28 + e, f.y) * (1.0 - smoothstep(0.72 - e, 0.72 + e, f.y));
    return on * wx * wy;
}

// ---- barrage balloon ----------------------------------------------------------------------------
// returns (coverage, shade)
vec2 balloon(vec2 p, vec2 c, float s) {
    vec2 q = (p - c) / s;
    float body = (length(q / vec2(1.0, 0.46)) - 1.0) * 0.46;
    body = min(body, sdSeg(q, vec2(-0.68, 0.02), vec2(-1.12, 0.40)) - 0.115);     // tail fins
    body = min(body, sdSeg(q, vec2(-0.68, -0.05), vec2(-1.14, -0.36)) - 0.115);
    float cov = cover(body * s);
    float sh = clamp(0.55 + 0.9 * q.y - 0.18 * q.x, 0.0, 1.0);
    float rib = smoothstep(0.035, 0.0, abs(q.y - 0.16 * (1.0 - q.x * q.x)));
    return vec2(cov, sh - 0.14 * rib);
}

vec3 gw_color(vec2 p) {
    gP = p;
    gAsp = u_res.x / u_res.y;
    float day = u_day;
    float t = u_time;
    float X = p.x / gAsp;                       // 0..1 across the screen

    // sky
    vec3 night = mix(vec3(0.170, 0.070, 0.058), vec3(0.070, 0.060, 0.082), smoothstep(0.06, 0.45, p.y));
    night = mix(night, vec3(0.022, 0.030, 0.052), smoothstep(0.40, 1.0, p.y));
    vec3 noon = mix(vec3(0.775, 0.700, 0.590), vec3(0.570, 0.600, 0.615), smoothstep(0.08, 0.48, p.y));
    noon = mix(noon, vec3(0.335, 0.400, 0.475), smoothstep(0.42, 1.0, p.y));
    vec3 col = mix(night, noon, day);

    // cloud deck drifting east
    vec2 cq = vec2(p.x * 2.6 - S(3.0), p.y * 6.5);
    float warp = vnoise(cq * 0.55 + vec2(0.0, 3.0));
    float cl = cloudNoise(cq + warp * 1.6);
    float clouds = smoothstep(0.42, 0.82, cl);
    float low = 1.0 - smoothstep(0.10, 0.75, p.y);
    col += (1.0 - day) * clouds * mix(vec3(0.018, 0.020, 0.030), vec3(0.075, 0.032, 0.022), low);
    col = mix(col, mix(vec3(0.66, 0.67, 0.68), vec3(0.86, 0.80, 0.70), low), day * clouds * 0.55);
    col *= 1.0 - day * 0.10 * smoothstep(0.55, 0.20, cl) * smoothstep(0.35, 0.8, p.y);

    // searchlights: night only; by day just a ghost of them
    float ab = 0.17 + 0.40 * sin(W(19.0));
    float bb = -0.10 + 0.46 * sin(W(14.0) + 2.1);
    float cb = 0.02 + 0.55 * sin(W(11.0) + 4.0);
    vec2 oa = vec2(gAsp * 0.13, 0.11), ob = vec2(gAsp * 0.86, 0.10), oc = vec2(gAsp * 0.575, 0.09);
    float haze = 0.72 + 0.56 * cloudNoise(vec2(p.x * 7.0 - S(9.0), p.y * 5.0 + S(2.0)));
    float L = beam(p, oa, ab, 0.046) + 0.9 * beam(p, ob, bb, 0.040) + 0.55 * beam(p, oc, cb, 0.030);
    float deck = 0.87;
    float sp = spot(p, oa, ab, deck) + 0.9 * spot(p, ob, bb, deck) + 0.55 * spot(p, oc, cb, deck);
    float lit = L * haze * 0.46 + sp * (0.04 + 0.22 * clouds);
    lit *= mix(1.0, 0.10, day);
    col += vec3(0.78, 0.74, 0.62) * lit * (1.0 - col);

    // barrage balloons, moored far off
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        vec2 c = vec2(gAsp * (i == 0 ? 0.235 : i == 1 ? 0.660 : 0.815), i == 0 ? 0.655 : i == 1 ? 0.745 : 0.575);
        float s = i == 0 ? 0.052 : i == 1 ? 0.030 : 0.021;
        c += vec2(0.012 * sin(W(9.0 + 4.0 * k) + k * 2.0), 0.008 * sin(W(17.0 + 3.0 * k) + k));
        float cable = sdSeg(p, c - vec2(0.0, s * 0.45), vec2(c.x + 0.05, 0.12)) - 0.0004;
        col = mix(col, mix(vec3(0.20, 0.17, 0.17), vec3(0.30, 0.31, 0.33), day),
                  cover(cable) * 0.45 * smoothstep(0.12, c.y, p.y));
        vec2 b = balloon(p, c, s);
        float caught = clamp(L * 1.3, 0.0, 0.8) * (1.0 - day);
        vec3 bn = mix(vec3(0.030, 0.028, 0.038), vec3(0.150, 0.118, 0.105), b.y * b.y)
                  + vec3(0.30, 0.28, 0.23) * caught * (1.1 - b.y)
                  + vec3(0.085, 0.038, 0.028) * smoothstep(0.55, 0.0, b.y);   // city glow from below
        vec3 bd = mix(vec3(0.350, 0.370, 0.400), vec3(0.850, 0.840, 0.800), b.y);
        bd = mix(bd, col, 0.08 + 0.18 * k);
        col = mix(col, mix(bn, bd, day), b.x);
    }

    if (p.y > 0.66) return col;                 // nothing of the city reaches higher

    // far roofs, lost in haze
    vec3 horizon = mix(vec3(0.150, 0.064, 0.055), vec3(0.690, 0.645, 0.575), day);
    vec3 farC = mix(mix(vec3(0.080, 0.042, 0.048), vec3(0.500, 0.510, 0.530), day), horizon, 0.20);
    col = mix(col, farC, cover(p.y - roofFar(p.x)));
    col += (1.0 - day) * vec3(0.30, 0.17, 0.08) * 0.35 * windows(p, vec2(0.0095, 0.0125), 0.05)
           * cover(p.y - roofFar(p.x) + 0.012);

    // power station smoke drifts behind the landmarks
    float px0 = gAsp * 0.885;
    for (int i = 0; i < 2; i++) {
        vec2 top = vec2(px0 + (i == 0 ? -0.077 : 0.118), 0.292);
        vec2 q = p - top;
        float along = max(q.x * 0.84 + q.y * 0.55, 0.0);              // wind carries it up and east
        float path = q.y * 0.84 - q.x * 0.55;
        float wd = 0.007 + along * 0.22;
        float nz = cloudNoise(vec2(q.x * 30.0 - S(14.0), q.y * 30.0 - S(7.0)) + float(i) * 9.0);
        float m = bump((path + (nz - 0.5) * wd * 1.8) / wd) * smoothstep(-0.005, 0.02, q.y)
                  * exp(-along * 3.2) * smoothstep(0.20, 0.72, nz);
        vec3 sm = mix(vec3(0.190, 0.135, 0.130), vec3(0.800, 0.780, 0.740), day);
        col = mix(col, sm, clamp(m * 1.25, 0.0, 0.9));
    }

    // landmarks
    float pyX = gAsp * 0.700;
    float dPy = sdPyramid(p, pyX);
    float dPa = sdPauls(p, gAsp * 0.430);
    float dTw = sdClockTower(p, gAsp * 0.215);
    float dPw = sdPower(p, px0);
    vec3 midN = vec3(0.046, 0.029, 0.040), midD = vec3(0.310, 0.330, 0.370);
    vec3 mid = mix(midN, midD, day);
    mid = mix(mid, horizon, 0.55 * bump((p.y - 0.02) * 9.0));
    col = mix(col, mid, cover(min(dPa, dTw)));
    col = mix(col, mix(mid, mix(vec3(0.050, 0.030, 0.034), vec3(0.430, 0.330, 0.300), day), 0.6), cover(dPw));

    // the Ministry: white concrete, floodlit from the street
    if (abs(p.x - pyX) < 0.22 && p.y < 0.60) {
        float terr = fract((p.y - 0.175) / 0.040);
        float leftFace = smoothstep(0.03, -0.03, p.x - pyX);
        vec3 nightFace = mix(vec3(0.330, 0.245, 0.200), vec3(0.135, 0.125, 0.140), smoothstep(0.02, 0.45, p.y));
        nightFace *= 0.82 + 0.34 * leftFace;
        nightFace *= 0.80 + 0.30 * smoothstep(0.0, 0.85, terr);
        vec3 dayFace = mix(vec3(0.700, 0.690, 0.665), vec3(0.900, 0.885, 0.845), leftFace);
        dayFace *= 0.90 + 0.10 * smoothstep(0.0, 0.7, terr);
        dayFace = mix(dayFace, horizon, 0.45 * bump((p.y - 0.05) * 7.0));
        vec3 face = mix(nightFace, dayFace, day);
        float ledge = smoothstep(aaw() * 1.6, 0.0, abs(terr - 0.93) * 0.040 - 0.0006);
        face += mix(vec3(0.085, 0.070, 0.055), vec3(0.070), day) * ledge;
        float wn = windows(p - vec2(pyX, 0.175), vec2(0.0120, 0.020), 0.55) * step(0.075, p.y) * step(p.y, 0.49);
        face = mix(face, mix(face * 0.45 + vec3(0.34, 0.22, 0.09) * step(0.66, hash21(floor((p - vec2(pyX, 0.175)) / vec2(0.012, 0.020)))),
                             face * 0.60, day), wn * 0.75);
        col = mix(col, face, cover(dPy));
    }
    // mast and its slow red lamp
    col = mix(col, mix(vec3(0.10, 0.08, 0.09), vec3(0.34, 0.35, 0.38), day),
              cover(sdSeg(p, vec2(pyX, 0.495), vec2(pyX, 0.585)) - 0.0012));
    float lamp = 0.55 + 0.45 * sin(W(300.0));
    float ld = length(p - vec2(pyX, 0.588));
    col = mix(col, vec3(0.78, 0.16, 0.10), cover(ld - 0.0032) * (1.0 - day * 0.5) * lamp);
    col += (1.0 - day) * vec3(0.25, 0.03, 0.02) * bump(ld / 0.012) * lamp;

    // clock face, hands at one: "the clocks were striking thirteen"
    vec2 k = p - vec2(gAsp * 0.215, 0.355);
    float r = length(k);
    vec3 dial = mix(vec3(0.800, 0.690, 0.470), vec3(0.905, 0.880, 0.810), day);
    col += (1.0 - day) * vec3(0.20, 0.13, 0.05) * bump(r / 0.040) * (1.0 - cover(r - 0.025));
    col = mix(col, dial, cover(r - 0.0250));
    float hands = min(sdSeg(k, vec2(0.0), vec2(0.0, 0.0205)) - 0.0011,
                      sdSeg(k, vec2(0.0), vec2(0.0068, 0.0118)) - 0.0017);
    col = mix(col, vec3(0.08, 0.05, 0.04), cover(min(hands, r - 0.0028)) * cover(r - 0.025));
    col = mix(col, mid * 1.4, cover(abs(r - 0.0260) - 0.0013));

    // windows of the landmarks
    float wl = windows(p, vec2(0.0100, 0.0180), 0.16) * cover(min(dPa, dTw) + 0.009) * step(p.y, 0.20);
    wl += windows(p, vec2(0.0110, 0.0150), 0.14) * cover(dPw + 0.009) * step(p.y, 0.17);
    col = mix(col, mix(vec3(0.66, 0.44, 0.17), mid * 0.65, day), clamp(wl, 0.0, 1.0) * mix(0.80, 0.7, day));

    // near roofs
    float dr = sdRoofs(p);
    vec3 nearC = mix(vec3(0.017, 0.012, 0.017), vec3(0.165, 0.160, 0.175), day);
    nearC = mix(nearC, mix(vec3(0.060, 0.026, 0.028), vec3(0.330, 0.300, 0.290), day),
                0.5 * bump((p.y - 0.085) * 28.0));
    col = mix(col, nearC, cover(dr));
    float wr = windows(p + vec2(0.003, 0.004), vec2(0.0155, 0.0220), 0.10) * cover(dr + 0.012) * step(p.y, 0.060);
    col = mix(col, mix(vec3(0.80, 0.52, 0.20), vec3(0.07, 0.07, 0.09), day), wr * 0.85);

    // ground haze
    col = mix(col, horizon, 0.16 * bump(p.y * 16.0));
    return col;
}
