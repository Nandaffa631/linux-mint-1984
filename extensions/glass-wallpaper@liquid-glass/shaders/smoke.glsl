// Slow chimney smoke: two columns that swell, lean and gather overhead, lit from the upper left,
// with an ember glow under them.

// The lattice of each noise layer is turned (3-4-5 triangles), so it never lines up with the next one
// and no grid shows in the smoke. The rise is still a whole number of periods per loop.
vec2 turnA(vec2 q) { return vec2(0.8 * q.x + 0.6 * q.y, -0.6 * q.x + 0.8 * q.y); }
vec2 turnB(vec2 q) { return vec2(0.8 * q.x - 0.6 * q.y, 0.6 * q.x + 0.8 * q.y); }
float rn(vec2 q, vec2 rise) { return vnoise(q - vec2(S(rise.x), S(rise.y))); }

// round heaps with soft creases between them, the way smoke piles up
float heaps(vec2 q, vec2 rise) {
    float n = rn(q, rise) * 2.0 - 1.0;
    return sqrt(n * n + 0.060) * 0.96;
}

// a column that widens and sways as it climbs; 1 on its axis, 0 at the rim, below 0 outside
float column(vec2 p, float x0, float lean, float spread, float phase) {
    float h = clamp(p.y, -0.1, 1.2);
    float cx = x0 + lean * h * h + 0.075 * sin(h * 4.2 + phase - W(17.0)) * h;
    float d = (p.x - cx) / (0.060 + spread * h);
    return 1.0 - d * d;
}

// How thick the smoke is. No upper limit: the light needs the slopes inside the thick parts too.
float smoke(vec2 p, vec2 bend, float fine) {
    float asp = u_res.x / u_res.y, h = clamp(p.y, 0.0, 1.0);
    vec2 pw = p + bend * (0.020 + 0.130 * h);
    float c = max(column(pw, asp * 0.215, 0.27, 0.250, 0.0), 0.95 * column(pw, asp * 0.815, -0.18, 0.270, 2.4));
    c = max(c, -1.0);
    float top = 1.7 * (p.y - 0.86) + 0.9 * bend.x;                           // it gathers overhead
    c = 0.5 * (c + top + sqrt((c - top) * (c - top) + 0.10));
    vec2 q = p * vec2(3.9, 3.6) + bend * 1.20, a = turnA(q), b = turnB(q);
    float n = 0.42 * heaps(a, vec2(1.0, 1.0)) + 0.29 * heaps(b * 2.1 + 3.7, vec2(-2.0, 3.0));
    if (fine > 0.5) {
        n += 0.135 * heaps(a * 4.3 + 8.1, vec2(4.0, 5.0));
        n += 0.062 * rn(b * 8.9 + 1.7, vec2(-8.0, 11.0)) + 0.026 * rn(a * 18.5 + 5.1, vec2(16.0, 22.0));
    } else {
        n += 0.118;
    }
    return c * 0.62 + (n - 0.47) * (1.05 + 1.15 * h) + 0.06;
}

vec3 gw_color(vec2 p) {
    float day = u_day;

    vec3 bgN = mix(vec3(0.098, 0.050, 0.046), vec3(0.026, 0.032, 0.052), smoothstep(0.0, 0.70, p.y));
    vec3 bgD = mix(vec3(0.700, 0.605, 0.500), vec3(0.290, 0.352, 0.425), smoothstep(0.0, 0.95, p.y));
    vec3 col = mix(bgN, bgD, day);

    // a far veil, slower, for depth; the same slow noise bends the columns
    vec2 bend = vec2(rn(p * vec2(2.3, 1.9) + 11.0, vec2(0.0, 1.0)), rn(p * vec2(2.3, 1.9) + 47.0, vec2(0.0, 1.0))) - 0.5;
    float veil = 0.62 * rn(turnA(p) * vec2(1.6, 2.4) + bend * 0.8, vec2(0.0, 1.0)) + 0.38 * rn(turnB(p) * vec2(3.4, 5.0) + bend * 1.0, vec2(0.0, 1.0));
    col = mix(col, mix(vec3(0.098, 0.090, 0.106), vec3(0.655, 0.645, 0.625), day), smoothstep(0.30, 0.95, veil) * 0.46);

    float d = smoke(p, bend, 1.0), body = 0.0;
    if (d > 0.0) {
        body = smoothstep(0.0, 0.52, d);
        body *= 0.45 + 0.55 * body;                                          // thin at the rim, dense inside
        // the lamp's light fades on its way in: a near look models the heaps, far ones the whole column
        vec2 L = vec2(-0.60, 0.80);
        float n1 = smoke(p + L * 0.022, bend, 1.0), n2 = smoke(p + L * 0.055, bend, 0.0), n3 = smoke(p + L * 0.130, bend, 0.0);
        float inside = 0.34 * max(n1, 0.0) + 0.62 * max(n2, 0.0) + 0.95 * max(n3, 0.0);
        float lit = exp(-1.25 * inside);
        lit = clamp(lit + 0.95 * (d - n1) / (0.5 + abs(d - n1) * 2.0) + 0.45 * (d - n2) + 0.08, 0.0, 1.25);
        lit = lit / (1.0 + 0.22 * lit) * 1.16;                               // soft shoulder: no flat white
        vec3 shade = mix(vec3(0.074, 0.066, 0.084), vec3(0.372, 0.398, 0.440), day);
        vec3 half_ = mix(vec3(0.225, 0.190, 0.184), vec3(0.690, 0.672, 0.640), day);
        vec3 light = mix(vec3(0.640, 0.565, 0.470), vec3(0.995, 0.960, 0.885), day);
        vec3 sm = mix(mix(shade, half_, smoothstep(0.0, 0.52, lit)), light, smoothstep(0.36, 1.12, lit));
        // embers below catch the underside
        sm += mix(vec3(0.360, 0.098, 0.040), vec3(0.150, 0.066, 0.016), day) * bump(p.y * 2.0) * (1.0 - 0.62 * min(lit, 1.0));
        col = mix(col, sm, body * mix(0.96, 0.95, day));
    }
    float glow = bump(p.y * 3.2) * (0.72 + 0.28 * rn(vec2(p.x * 3.0, 0.5), vec2(0.0, 3.0)));
    col += mix(vec3(0.165, 0.046, 0.020), vec3(0.075, 0.036, 0.006), day) * glow * (1.0 - 0.55 * body);
    return col;
}
