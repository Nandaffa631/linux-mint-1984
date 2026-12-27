// London, 1984: the white pyramid of the Ministry of Truth, St Paul's, the clock tower (striking
// thirteen), four power station chimneys, barrage balloons and slow searchlights. Painted like a
// railway poster of the 1930s: flat planes, one light from the left, haze between the rows.

// ---- brushes ------------------------------------------------------------------------------------
// A building is two numbers: how much of the pixel it covers and how lit it is (0 shade .. 1 light).
vec2 gB;
void part(float d, float tone) {
    float c = cover(d);
    gB = vec2(max(gB.x, c), mix(gB.y, tone, c));
}
void detail(float amount, float tone) { gB.y = mix(gB.y, tone, amount); }
float box(vec2 p, float x, float y0, float y1, float half_w) {
    return max(abs(p.x - x) - half_w, max(y0 - p.y, p.y - y1));
}
float round_(float s) { return 0.62 - 0.34 * s - 0.30 * s * s; }          // a column lit from the left, s -1..1
float line(float y, float at, float half_w) { return cover(abs(y - at) - half_w); }
// soft-edged stripes: 1 inside the stripe, `duty` of each `cell` wide
float stripes(float x, float cell, float duty) {
    float f = abs(fract(x / cell) - 0.5) * 2.0, e = 2.0 * aaw() / cell;
    return clamp((duty - f) / e + 0.5, 0.0, 1.0) * clamp(1.6 - e, 0.0, 1.0);
}
float spire(vec2 p, vec2 base, float half_w, float h) {
    vec2 q = p - base;
    return max((abs(q.x) * h + q.y * half_w - half_w * h) / sqrt(h * h + half_w * half_w), -q.y);
}

float cloudNoise(vec2 q) {
    return (0.5 * vnoise(q) + 0.25 * vnoise(q * 2.03 + 17.0) + 0.125 * vnoise(q * 4.1 + 5.0)) / 0.875;
}

// ---- searchlights -------------------------------------------------------------------------------
float beam(vec2 p, vec2 o, float ang, float spread) {
    vec2 d = vec2(sin(ang), cos(ang)), v = p - o;
    float along = dot(v, d);
    if (along <= 0.0) return 0.0;
    float a = abs(dot(v, vec2(d.y, -d.x))) / (0.005 + spread * along);
    float cone = smoothstep(1.12, 0.78, a) * (0.50 + 0.50 * bump(a * 1.7)) + 0.16 * bump(a * 0.55);
    return cone * (0.20 + 0.80 * exp(-along * 1.25)) + 0.9 * bump(length(v) / 0.022);
}
// bright patch where a beam meets the cloud deck
float spot(vec2 p, vec2 o, float ang, float h) {
    vec2 q = (p - vec2(o.x + tan(ang) * (h - o.y), h)) / vec2(0.092 / cos(ang), 0.030);
    return exp(-dot(q, q));
}

// ---- windows ------------------------------------------------------------------------------------
// which windows are lit; a few go on or off very slowly
float litWindow(vec2 id, float density) {
    float h = hash21(id), t = u_time / 40.0 + h * 40.0;
    float slow = 13.0 * step(0.7, hash21(id + 5.0));
    float a = step(1.0 - density, hash21(id + mod(floor(t), 30.0) * slow));
    float b = step(1.0 - density, hash21(id + mod(floor(t) + 1.0, 30.0) * slow));
    return mix(a, b, smoothstep(0.96, 1.0, fract(t)));
}
float pane(vec2 f, vec2 cell, vec2 half_size) {
    vec2 e = aaw() / cell, d = abs(f - 0.5) - half_size;
    vec2 c = clamp(0.5 - d / e, 0.0, 1.0);
    return c.x * c.y;
}
float windows(vec2 p, vec2 cell, float density) {
    return litWindow(floor(p / cell), density) * pane(fract(p / cell), cell, vec2(0.21, 0.24));
}

// ---- the city, back to front ----------------------------------------------------------------------
// distant roofs: warehouses, a steeple here and there, thin factory chimneys
float roofFar(vec2 p, float cells, float seed) {
    float u = p.x * cells, c = floor(u), f = fract(u) - 0.5;
    float kind = hash21(vec2(c, seed + 2.0));
    float h = 0.62 + 0.38 * hash21(vec2(c, seed));
    float top = h;
    if (kind > 0.86) top += max(0.22 * step(abs(f), 0.17), 0.95 - abs(f) * 6.4) * step(abs(f), 0.17);     // steeple
    else if (kind > 0.70) top += 0.42 * step(abs(f + 0.2), 0.075);                      // chimney
    else if (kind > 0.45) top += 0.16 * (1.0 - abs(f) * 2.0);                           // gable
    return top;
}

void pauls(vec2 p) {
    if (abs(p.x) > 0.16 || p.y > 0.40) return;
    // nave: two storeys of paired pilasters under a balustrade
    part(box(p, 0.0, 0.0, 0.176, 0.150), 0.50);
    detail(0.55 * stripes(p.x, 0.0150, 0.40) * step(p.y, 0.166), 0.86);
    float bay = pane(vec2(fract(p.x / 0.0300 + 0.5), fract((p.y - 0.034) / 0.066)), vec2(0.030, 0.066), vec2(0.13, 0.27));
    detail(bay * step(0.034, p.y) * step(p.y, 0.164), 0.12);
    detail(line(p.y, 0.100, 0.0022), 0.95);
    detail(line(p.y, 0.096, 0.0014), 0.15);
    detail(line(p.y, 0.169, 0.0024), 0.95);
    part(spire(p, vec2(0.0, 0.174), 0.050, 0.026), 0.66);                              // pediment
    // drum with its ring of columns
    float s = p.x / 0.060;
    part(box(p, 0.0, 0.170, 0.192, 0.068), round_(p.x / 0.068));
    part(box(p, 0.0, 0.190, 0.236, 0.060), round_(s) * 0.55);
    float turn = asin(clamp(s, -1.0, 1.0));                                            // columns crowd at the sides
    float col = smoothstep(0.30, 0.62, abs(fract(turn * 5.1) - 0.5) * 2.0) * step(abs(s), 1.0);
    detail(col * step(0.195, p.y) * step(p.y, 0.232) * cover(abs(p.x) - 0.059), round_(s) + 0.22);
    part(box(p, 0.0, 0.234, 0.2405, 0.067), 0.92 - 0.5 * (p.x / 0.067));
    part(box(p, 0.0, 0.240, 0.256, 0.053), round_(p.x / 0.053));
    // dome, ribs following its curve
    vec2 q = (p - vec2(0.0, 0.254)) / vec2(0.056, 0.064);
    float dome = max((length(q) - 1.0) * 0.056, 0.254 - p.y);
    float m = q.x / max(sqrt(max(1.0 - q.y * q.y, 0.0)), 0.05);
    float rib = bump((fract(asin(clamp(m, -1.0, 1.0)) * 3.5 + 0.5) - 0.5) / 0.13);
    part(dome, clamp(round_(m) + 0.20 * q.y - 0.13 * rib, 0.0, 1.0));
    // lantern, ball and cross
    part(box(p, 0.0, 0.314, 0.336, 0.0105), round_(p.x / 0.0105));
    detail(cover(abs(p.x) - 0.0028) * cover(abs(p.y - 0.325) - 0.006), 0.10);
    part(box(p, 0.0, 0.3345, 0.3375, 0.0125), 0.80);
    part((length((p - vec2(0.0, 0.337)) / vec2(1.0, 1.35)) - 0.0085), round_(p.x / 0.0085));
    part(box(p, 0.0, 0.345, 0.374, 0.0013), 0.75);
    part(box(p, 0.0, 0.3615, 0.3645, 0.0068), 0.75);
    // west towers, stage upon stage
    vec2 w = vec2(abs(p.x) - 0.130, p.y);
    float side = sign(p.x) * w.x;
    part(box(w, 0.0, 0.160, 0.208, 0.0205), round_(side / 0.022));
    part(box(w, 0.0, 0.206, 0.2105, 0.0235), 0.92);
    part(box(w, 0.0, 0.210, 0.238, 0.0150), round_(side / 0.016));
    detail(cover(abs(w.x) - 0.0048) * cover(abs(p.y - 0.223) - 0.0085), 0.08);
    part(box(w, 0.0, 0.237, 0.2405, 0.0178), 0.92);
    part((length((w - vec2(0.0, 0.241)) / vec2(1.0, 1.45)) - 0.0112), round_(side / 0.012));
    part(box(w, 0.0, 0.254, 0.276, 0.0014), 0.70);
}

void clockTower(vec2 p) {
    if (p.x < -0.27 || p.x > 0.05 || p.y > 0.56) return;
    // the long hall beside it: buttresses, tall windows, pinnacles
    vec2 h = p - vec2(-0.145, 0.0);
    part(box(h, 0.0, 0.0, 0.160, 0.118), 0.46);
    float bays = h.x + 0.118;
    detail(pane(vec2(fract(bays / 0.0236), clamp((p.y - 0.070) / 0.078, 0.0, 1.0)), vec2(0.0236, 0.078), vec2(0.17, 0.42)), 0.10);
    detail(stripes(bays + 0.0118, 0.0236, 0.26), 0.86);
    detail(line(p.y, 0.156, 0.0022), 0.95);
    float px = (fract(bays / 0.0236 + 0.5) - 0.5) * 0.0236;
    float onHall = step(abs(h.x), 0.1185 + 0.004);
    if (onHall > 0.5) part(min(spire(vec2(px, p.y), vec2(0.0, 0.160), 0.0040, 0.026), box(p, -0.145, 0.158, 0.166, 0.118)), 0.72);
    // shaft
    float s = p.x / 0.0280;
    part(box(p, 0.0, 0.0, 0.325, 0.0280), 0.60 - 0.24 * s);
    detail(0.75 * stripes(p.x + 0.0047, 0.0094, 0.34) * step(p.y, 0.318), 0.14);
    detail(max(line(p.y, 0.130, 0.0018), max(line(p.y, 0.196, 0.0018), line(p.y, 0.262, 0.0018))), 0.90);
    // clock stage, belfry, two-tier roof
    part(box(p, 0.0, 0.318, 0.390, 0.0345), 0.66 - 0.30 * (p.x / 0.0345));
    detail(cover(abs(abs(p.x) - 0.0325) - 0.0012), 0.92);
    part(box(p, 0.0, 0.3155, 0.3205, 0.0375), 0.95);
    part(box(p, 0.0, 0.388, 0.3935, 0.0390), 0.95);
    part(box(p, 0.0, 0.393, 0.422, 0.0300), 0.62 - 0.26 * s);
    detail(stripes(p.x + 0.0043, 0.0086, 0.50) * cover(abs(p.y - 0.4075) - 0.0095) * step(abs(p.x), 0.0258), 0.06);
    part(box(p, 0.0, 0.4205, 0.4250, 0.0335), 0.95);
    float slope = 0.0320 - (p.y - 0.4245) * 0.40;
    part(max((abs(p.x) - slope) * 0.93, max(0.4245 - p.y, p.y - 0.4600)), 0.44 - 0.30 * s);
    part(box(p, 0.0, 0.4590, 0.4720, 0.0135), 0.62 - 0.3 * s);
    detail(stripes(p.x, 0.0062, 0.45) * cover(abs(p.y - 0.4655) - 0.0045) * step(abs(p.x), 0.0110), 0.10);
    part(box(p, 0.0, 0.4710, 0.4745, 0.0160), 0.90);
    part(spire(p, vec2(0.0, 0.4740), 0.0150, 0.0500), 0.44 - 0.30 * s);
    part(box(p, 0.0, 0.5180, 0.5450, 0.0012), 0.60);
    vec2 c = vec2(abs(p.x) - 0.0365, p.y);
    part(spire(c, vec2(0.0, 0.3930), 0.0030, 0.0180), 0.70);
}

void powerStation(vec2 p) {                         // brick cathedral, four pale chimneys
    if (abs(p.x) > 0.15 || p.y > 0.33) return;
    part(box(p, 0.0, 0.0, 0.176, 0.128), 0.36);
    detail(0.6 * stripes(p.x, 0.0128, 0.42) * step(p.y, 0.168) * step(0.050, p.y), 0.62);
    detail(line(p.y, 0.172, 0.0024), 0.80);
    part(box(p, 0.001, 0.170, 0.212, 0.060), 0.42);
    detail(stripes(p.x, 0.0120, 0.40) * cover(abs(p.y - 0.189) - 0.012) * step(abs(p.x), 0.054), 0.12);
    detail(line(p.y, 0.2085, 0.0022), 0.80);
    for (int i = 0; i < 4; i++) {
        float inner = (i == 1 || i == 2) ? 1.0 : 0.0;
        float x = i == 0 ? -0.112 : i == 1 ? -0.074 : i == 2 ? 0.076 : 0.114;
        float top = inner > 0.5 ? 0.294 : 0.308;
        float dx = p.x - x;
        if (abs(dx) > 0.02) continue;
        part(box(p, x, 0.0, 0.204, 0.0165), 0.50 - 0.20 * dx / 0.0165);              // wash tower
        detail(0.6 * stripes(dx + 0.0035, 0.0070, 0.36) * step(p.y, 0.195), 0.22);
        part(box(p, x, 0.2025, 0.2075, 0.0182), 0.85);
        float w = 0.0118 - 0.0030 * clamp((p.y - 0.205) / 0.10, 0.0, 1.0);
        part(box(p, x, 0.205, top, w), 0.36 + 0.78 * round_(dx / w));                // chimney
        detail(max(line(p.y, top - 0.010, 0.0016), line(p.y, top - 0.0035, 0.0020)), 0.38);
    }
}

// near terraces. x: signed distance, y: tone, z: lit window, w: its glow colour (0 amber .. 1 pale)
vec4 terrace(vec2 p, float cw, float seed, float lift) {
    float c = floor(p.x / cw), lx = p.x - (c + 0.5) * cw;
    float r1 = hash21(vec2(c, seed)), r2 = hash21(vec2(c, seed + 1.0)), r3 = hash21(vec2(c, seed + 2.0));
    float eaves = lift + 0.024 * r1;
    float hw = cw * 0.5, ridge, roofTone;
    float a = abs(lx) / hw;
    if (r2 > 0.52) {                                                             // gable to the street
        ridge = eaves + (0.022 + 0.012 * r3) * (1.0 - a);
        roofTone = lx < 0.0 ? 0.46 : 0.20;
    } else if (r2 > 0.16) {                                                      // long slope, party walls
        ridge = eaves + 0.018 + 0.0035 * step(0.93, a);
        roofTone = p.y > eaves ? 0.60 + 0.10 * step(0.93, a) : 0.22;
        roofTone -= 0.14 * line(fract((p.y - eaves) / 0.0060), 0.5, 0.12) * step(eaves, p.y);
    } else {                                                                     // flat, with a parapet
        ridge = eaves + 0.012;
        roofTone = p.y > eaves + 0.009 ? 0.64 : 0.24;
    }
    float d = p.y - ridge;
    float tone = roofTone;
    // stack with a row of pots
    float sx = (r3 < 0.5 ? -1.0 : 1.0) * hw * 0.62, top = eaves + 0.037 + 0.008 * r2;
    float stack = box(vec2(lx, p.y), sx, 0.0, top, 0.0092);
    stack = min(stack, box(vec2(lx, p.y), sx, top - 0.0030, top, 0.0108));
    float pots = max(abs(fract((lx - sx) / 0.0056) - 0.5) * 0.0056 - 0.0016, abs(lx - sx) - 0.0084);
    pots = max(pots, max(top - 0.001 - p.y, p.y - top - 0.0085 + 0.002 * step(0.0, lx - sx)));
    float ds = min(stack, pots);
    float sc = cover(ds);
    tone = mix(tone, lx < sx - 0.003 ? 0.52 : 0.16, sc * step(eaves + 0.004, p.y));
    tone = max(tone, 0.75 * cover(abs(d) - 0.0009) * (1.0 - sc) * step(lx, hw * (r2 > 0.52 ? 0.0 : 1.0)));    // light along the ridge
    // sash windows
    vec2 cell = vec2(cw / 5.0, 0.0290), q = vec2(lx + hw, p.y - eaves + 0.0290);
    vec2 id = floor(q / cell), f = fract(q / cell);
    float row = step(id.y, 0.5) * step(-2.5, id.y) * step(0.5, id.x) * step(id.x, 3.5);
    float w = pane(f, cell, vec2(0.24, 0.30)) * row;
    float bars = max(cover(abs(f.x - 0.5) * cell.x - 0.0005), cover(abs(f.y - 0.5) * cell.y - 0.0006));
    vec2 key = id + vec2(c * 7.0, seed * 3.0);
    float on = litWindow(key, 0.20);
    tone = mix(tone, 0.06, w * (1.0 - on));
    return vec4(min(d, ds), tone, w * on * (1.0 - 0.60 * bars), hash21(key + 3.0));
}

// ---- barrage balloon ----------------------------------------------------------------------------
vec2 balloon(vec2 p, vec2 c, float s) {              // (coverage, how lit)
    vec2 q = (p - c) / s;
    if (abs(q.x) > 1.5 || abs(q.y) > 0.9) return vec2(0.0);
    float taper = 0.46 * (1.0 - 0.20 * smoothstep(0.2, -1.0, q.x));
    float body = (length(vec2(q.x, q.y * 1.0 / taper)) - 1.0) * taper;
    vec2 f1 = q - vec2(-0.98, 0.32), f2 = q - vec2(-1.00, -0.30);
    f1 = vec2(f1.x * 0.80 - f1.y * 0.60, f1.x * 0.60 + f1.y * 0.80);
    f2 = vec2(f2.x * 0.80 + f2.y * 0.60, -f2.x * 0.60 + f2.y * 0.80);
    float fins = min(length(f1 / vec2(1.6, 1.0)) - 0.175, length(f2 / vec2(1.6, 1.0)) - 0.175);
    float k = q.y / taper;
    float sh = clamp(0.56 + 0.46 * k - 0.12 * q.x, 0.0, 1.0);
    sh -= 0.16 * bump((k - 0.42 * sqrt(max(1.0 - q.x * q.x, 0.0))) / 0.10);         // seams
    sh -= 0.12 * bump((k + 0.34 * sqrt(max(1.0 - q.x * q.x, 0.0))) / 0.10);
    float inFin = step(fins, 0.0) * step(0.0, body);
    return vec2(cover(min(body, fins) * s), clamp(mix(sh, q.y > 0.0 ? 0.74 : 0.34, inFin), 0.0, 1.0));
}

vec3 gw_color(vec2 p) {
    float asp = u_res.x / u_res.y, day = u_day;

    // sky: ember haze at the roofs, ink overhead; by day cream into slate blue
    vec3 night = mix(vec3(0.400, 0.190, 0.098), vec3(0.118, 0.100, 0.128), smoothstep(0.10, 0.42, p.y));
    night = mix(night, vec3(0.026, 0.044, 0.082), smoothstep(0.30, 0.92, p.y));
    vec3 noon = mix(vec3(0.870, 0.765, 0.610), vec3(0.625, 0.650, 0.645), smoothstep(0.12, 0.52, p.y));
    noon = mix(noon, vec3(0.300, 0.392, 0.480), smoothstep(0.44, 1.02, p.y));
    vec3 col = mix(night, noon, day);

    // cloud banks: long flat bodies with one lit side, like cut paper
    vec2 cq = vec2(p.x * 2.1 - S(2.0), p.y * 6.2);
    cq += (vnoise(cq * 0.6 + 3.0) - 0.5) * vec2(1.5, 0.9);
    float n0 = cloudNoise(cq);
    float n1 = cloudNoise(cq + mix(vec2(0.10, -0.42), vec2(-0.20, 0.36), day));    // towards the light
    float body = smoothstep(0.47, 0.60, n0);
    float relief = clamp(0.5 + (n0 - n1) * 3.4, 0.0, 1.0);
    float low = 1.0 - smoothstep(0.10, 0.80, p.y);
    vec3 cloudN = mix(mix(vec3(0.030, 0.044, 0.078), vec3(0.118, 0.120, 0.148), relief),
                      mix(vec3(0.110, 0.080, 0.096), vec3(0.390, 0.215, 0.132), relief), low);
    vec3 cloudD = mix(mix(vec3(0.400, 0.455, 0.505), vec3(0.740, 0.735, 0.700), relief),
                      mix(vec3(0.700, 0.640, 0.560), vec3(0.955, 0.880, 0.740), relief), low);
    col = mix(col, mix(cloudN, cloudD, day), body * mix(0.62, 0.66, day));

    // searchlights: night only
    float L = 0.0;
    if (day < 0.995) {
        float ab = 0.17 + 0.40 * sin(W(19.0)), bb = -0.10 + 0.46 * sin(W(14.0) + 2.1), cb = 0.02 + 0.55 * sin(W(11.0) + 4.0);
        vec2 oa = vec2(asp * 0.13, 0.11), ob = vec2(asp * 0.86, 0.10), oc = vec2(asp * 0.575, 0.09);
        L = beam(p, oa, ab, 0.044) + 0.9 * beam(p, ob, bb, 0.038) + 0.55 * beam(p, oc, cb, 0.030);
        float sp = spot(p, oa, ab, 0.87) + 0.9 * spot(p, ob, bb, 0.87) + 0.55 * spot(p, oc, cb, 0.87);
        float haze = 0.80 + 0.40 * n1;
        float lit = L * haze * 0.50 + sp * (0.10 + 0.50 * body * (0.4 + 0.6 * relief));
        col += vec3(0.86, 0.80, 0.63) * lit * (1.0 - col) * (1.0 - day);
    }

    // barrage balloons, moored far off
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        vec2 c = vec2(asp * (i == 0 ? 0.235 : i == 1 ? 0.660 : 0.815), i == 0 ? 0.655 : i == 1 ? 0.745 : 0.575);
        float s = i == 0 ? 0.052 : i == 1 ? 0.030 : 0.021;
        c += vec2(0.012 * sin(W(9.0 + 4.0 * k) + k * 2.0), 0.008 * sin(W(17.0 + 3.0 * k) + k));
        if (abs(p.x - c.x) > 0.09 || p.y > c.y + 0.06) continue;
        float cable = sdSeg(p, c - vec2(0.0, s * 0.45), vec2(c.x + 0.05, 0.12)) - 0.0004;
        col = mix(col, mix(vec3(0.23, 0.18, 0.18), vec3(0.30, 0.31, 0.33), day), cover(cable) * 0.45 * smoothstep(0.12, c.y, p.y));
        vec2 b = balloon(p, c, s);
        vec3 bn = mix(vec3(0.120, 0.066, 0.060), vec3(0.215, 0.192, 0.196), b.y)
                  + vec3(0.42, 0.39, 0.31) * clamp(L, 0.0, 0.9) * (1.1 - 0.7 * b.y);
        vec3 bd = mix(vec3(0.335, 0.365, 0.405), vec3(0.930, 0.905, 0.835), b.y);
        col = mix(col, mix(mix(bn, bd, day), col, 0.06 + 0.14 * k), b.x);
    }
    if (p.y > 0.66) return col;                     // nothing of the city reaches higher

    vec3 horizon = mix(vec3(0.330, 0.160, 0.092), vec3(0.830, 0.735, 0.600), day);

    // two rows of distant roofs, lost in haze
    if (p.y < 0.33) {
        vec3 f1 = mix(vec3(0.225, 0.118, 0.088), vec3(0.690, 0.655, 0.600), day);
        vec3 f2 = mix(vec3(0.130, 0.078, 0.080), vec3(0.540, 0.545, 0.550), day);
        col = mix(col, f1, cover((p.y - 0.205 * roofFar(p + 0.31, 21.0, 31.0)) * 0.7));
        float d2 = (p.y - 0.158 * roofFar(p, 27.0, 1.0)) * 0.7;
        col = mix(col, f2, cover(d2));
        col += (1.0 - day) * vec3(0.42, 0.22, 0.08) * 0.55 * windows(p, vec2(0.0092, 0.0125), 0.07) * cover(d2 + 0.006);
        col = mix(col, horizon, 0.42 * smoothstep(0.19, 0.06, p.y));
    }

    // smoke of the power station, carried up and east
    vec2 st = p - vec2(asp * 0.885, 0.0);
    if (st.x > -0.12 && p.y > 0.28 && p.y < 0.62) {
        for (int i = 0; i < 2; i++) {
            vec2 q = st - vec2(i == 0 ? -0.112 : 0.076, i == 0 ? 0.306 : 0.292);
            float along = max(q.x * 0.80 + q.y * 0.60, 0.0);
            float wd = 0.0085 + along * 0.21;
            vec2 nq = vec2(q.x * 19.0 - S(4.0), q.y * 19.0 - S(3.0)) + float(i) * 9.0;
            float a = cloudNoise(nq), b = cloudNoise(nq + vec2(-0.40, 0.50));
            float across = (q.y * 0.80 - q.x * 0.60 + (a - 0.5) * wd * 1.9) / wd;
            float m = smoothstep(1.25, 0.55, abs(across)) * smoothstep(-0.004, 0.012, q.y + q.x * 0.3) * exp(-along * 3.3) * smoothstep(0.615, 0.500, p.y);
            m *= smoothstep(0.20, 0.62, a + 0.30 * exp(-along * 9.0));
            float t = clamp(0.5 + (a - b) * 2.2 + 0.25 * across, 0.0, 1.0);
            vec3 sm = mix(mix(vec3(0.150, 0.085, 0.082), vec3(0.420, 0.285, 0.225), t),
                          mix(vec3(0.590, 0.585, 0.585), vec3(0.960, 0.915, 0.840), t), day);
            col = mix(col, sm, min(m * 1.15, 0.92));
        }
    }

    // landmarks
    gB = vec2(0.0);
    powerStation(st);
    vec3 brick = mix(mix(vec3(0.046, 0.028, 0.036), vec3(0.262, 0.166, 0.138), gB.y),
                     mix(vec3(0.300, 0.222, 0.215), vec3(0.800, 0.690, 0.590), gB.y), day);
    col = mix(col, mix(brick, horizon, 0.34 * smoothstep(0.17, 0.04, p.y)), gB.x);
    float solid = gB.x;
    gB = vec2(0.0);
    pauls(p - vec2(asp * 0.430, 0.0));
    clockTower(p - vec2(asp * 0.215, 0.0));
    vec3 stone = mix(mix(vec3(0.030, 0.028, 0.046), vec3(0.232, 0.196, 0.202), gB.y),
                     mix(vec3(0.215, 0.255, 0.315), vec3(0.640, 0.640, 0.625), gB.y), day);
    col = mix(col, mix(stone, horizon, 0.34 * smoothstep(0.17, 0.04, p.y)), gB.x);
    solid = max(solid * step(0.30, st.x + 0.45), gB.x);
    float wl = windows(p, vec2(0.0118, 0.0220), 0.08) * step(p.y, 0.155) * step(0.02, p.y);
    col = mix(col, vec3(0.900, 0.560, 0.200), wl * solid * 0.85 * (1.0 - day));

    // the Ministry of Truth: white concrete, terrace after terrace, floodlit from every ledge
    vec2 m = p - vec2(asp * 0.700, 0.0);
    if (abs(m.x) < 0.20 && p.y < 0.60) {
        float k = clamp(floor((p.y - 0.175) / 0.040) + 1.0, 0.0, 8.0);
        float hw = 0.190 - 0.0180 * k, top = 0.175 + 0.040 * k;
        float v = k < 0.5 ? clamp((p.y - 0.055) / 0.120, 0.0, 1.0) : (p.y - top + 0.040) / 0.040;     // height in this terrace
        float d = max(abs(m.x) - hw, p.y - 0.495);
        d = min(d, box(m, 0.0, 0.0, top - 0.040, hw + 0.018));                                      // ledge of the one below
        float corner = 0.36 * hw;                                                                   // the edge between the two faces
        float right = clamp((m.x - corner) / aaw() + 0.5, 0.0, 1.0);
        float cw = mix(0.0120, 0.0092, right), fx = mix(m.x + 60.0 * 0.0120, m.x - corner + 60.0 * 0.0092, right);
        vec2 cell = vec2(cw, 0.0200), id = floor(vec2(fx, p.y - 0.0122) / cell);
        float win = pane(fract(vec2(fx, p.y - 0.0122) / cell), cell, vec2(0.23, 0.26)) * step(abs(m.x), hw - 0.004) * step(p.y, 0.492);
        float spine = cover(abs(m.x + 0.30 * hw * 0.0 + 0.020) - 0.0125);                          // the tall central bay
        float slot = stripes(m.x + 0.020 + 0.00417, 0.00833, 0.42) * spine * step(p.y, 0.480);
        win = mix(win, slot, spine);
        float parapet = smoothstep(0.86, 0.90, v), under = bump((v - 0.835) / 0.035);
        float fan = bump((fract(m.x / 0.0240) - 0.5) / (0.13 + 0.40 * v));                         // lamps along the ledge
        float flood = (0.42 + 0.68 * fan) * exp(-v * 1.05);

        vec3 lampC = vec3(1.000, 0.850, 0.640), moon = vec3(0.150, 0.150, 0.186);
        vec3 fN = mix(moon, lampC, flood * mix(0.88, 0.50, right)) * mix(1.0, 0.60, right);
        fN += vec3(0.150, 0.115, 0.085) * parapet * mix(1.0, 0.4, right);
        fN *= 1.0 - 0.45 * under;
        fN *= 0.80 + 0.26 * smoothstep(0.02, 0.50, p.y) + 0.16 * spine;
        vec3 fD = mix(vec3(0.965, 0.945, 0.890), vec3(0.560, 0.590, 0.625), right);
        fD *= 0.90 + 0.12 * v;
        fD = mix(fD, fD * 1.06 + 0.02, max(parapet, 0.6 * spine * (1.0 - right)));
        fD *= 1.0 - 0.34 * under;
        float lamp = litWindow(id, 0.13) * (1.0 - spine) + spine * step(0.45, hash21(vec2(floor(p.y / 0.040), 4.0)));
        vec3 glow = mix(vec3(0.980, 0.690, 0.300), vec3(0.985, 0.860, 0.620), hash21(id + 9.0));
        fN = mix(fN, mix(fN * 0.30, glow, lamp * 0.92), win);
        fD = mix(fD, mix(vec3(0.330, 0.370, 0.430), vec3(0.235, 0.275, 0.340), right), win * 0.88);
        vec3 face = mix(fN, fD, day);
        col = mix(col, mix(face, horizon, 0.36 * smoothstep(0.17, 0.04, p.y)), cover(d));

        // mast and its slow red lamp
        col = mix(col, mix(vec3(0.17, 0.11, 0.11), vec3(0.34, 0.36, 0.40), day),
                  cover(min(box(m, 0.0, 0.494, 0.585, 0.0011), box(m, 0.0, 0.494, 0.508, 0.0060))));
        float beat = 0.55 + 0.45 * sin(W(300.0)), ld = length(m - vec2(0.0, 0.588));
        col = mix(col, vec3(0.90, 0.20, 0.12), cover(ld - 0.0030) * (1.0 - day * 0.4) * beat);
        col += (1.0 - day) * vec3(0.36, 0.05, 0.03) * bump(ld / 0.013) * beat;
    }

    // clock face, hands at one: "the clocks were striking thirteen"
    vec2 k = p - vec2(asp * 0.215, 0.3545);
    float r = length(k);
    if (r < 0.10) {
        vec3 dial = mix(vec3(0.960, 0.830, 0.560), vec3(0.955, 0.930, 0.850), day) * (1.0 - 0.16 * smoothstep(0.008, 0.026, r));
        col += (1.0 - day) * vec3(0.30, 0.18, 0.07) * bump(r / 0.038) * (1.0 - cover(r - 0.026));
        col = mix(col, mix(vec3(0.090, 0.058, 0.050), vec3(0.200, 0.225, 0.270), day), cover(r - 0.0282));
        col = mix(col, dial, cover(r - 0.0258));
        float hour = abs(fract(atan(k.x, k.y) / 6.28318530718 * 12.0 + 0.5) - 0.5) * r * 0.5236;
        float marks = cover(max(hour - 0.0008, abs(r - 0.0216) - 0.0024));
        float hands = min(sdSeg(k, vec2(0.0, -0.004), vec2(0.0, 0.0205)) - 0.0009,
                          sdSeg(k, vec2(0.0), vec2(0.0066, 0.0114)) - 0.0015);
        col = mix(col, vec3(0.10, 0.07, 0.06), max(cover(min(hands, r - 0.0026)), marks * 0.75));
    }

    // terraces in front: a hazy back row, then the dark one along the edge
    if (p.y < 0.150) {
        vec4 b = terrace(p + vec2(0.037, 0.0), 0.0830, 40.0, 0.064);
        vec3 bk = mix(mix(vec3(0.044, 0.024, 0.030), vec3(0.200, 0.096, 0.072), b.y),
                      mix(vec3(0.225, 0.240, 0.275), vec3(0.560, 0.530, 0.495), b.y), day);
        col = mix(col, mix(bk, horizon, 0.16), cover(b.x));
        vec3 warm = mix(vec3(0.930, 0.560, 0.190), vec3(0.960, 0.760, 0.430), b.w);
        col = mix(col, warm, b.z * cover(b.x) * 0.80 * (1.0 - day));
        col = mix(col, horizon, 0.20 * bump((p.y - 0.045) / 0.040));
        vec4 f = terrace(p, 0.1130, 70.0, 0.022);
        vec3 fr = mix(mix(vec3(0.015, 0.011, 0.017), vec3(0.108, 0.056, 0.050), f.y),
                      mix(vec3(0.105, 0.112, 0.135), vec3(0.345, 0.335, 0.335), f.y), day);
        col = mix(col, fr, cover(f.x));
        warm = mix(vec3(0.960, 0.600, 0.210), vec3(0.980, 0.800, 0.480), f.w);
        col = mix(col, warm, f.z * cover(f.x) * 0.92 * (1.0 - day));
    }
    return col;
}
