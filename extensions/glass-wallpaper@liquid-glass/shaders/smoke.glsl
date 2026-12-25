// Slow chimney smoke, lit from the upper left, with a low ember glow under it.

// value noise that rises: S() moves it by whole lattice periods per loop, so it never jumps
float rn(vec2 q, float rise) { return vnoise(q - vec2(0.0, S(rise))); }

// swirl: the curl of a noise field, so the warp turns the smoke without smearing it
vec2 curl(vec2 q, float rise) {
    float n = rn(q, rise);
    return vec2(rn(q + vec2(0.0, 0.22), rise) - n, n - rn(q + vec2(0.22, 0.0), rise)) / 0.22;
}

float puffs(vec2 q) {
    float s = 0.0, a = 0.50, f = 1.0;
    for (int i = 0; i < 5; i++) {
        s += a * rn(q * f - vec2(float(i) * 3.7, 0.0), 4.0 * f);
        f *= 2.0;
        a *= 0.56;
    }
    return s;
}

// two plumes that widen and lean as they climb
float plume(vec2 p, float x0, float lean, float spread, float phase) {
    float h = clamp(p.y, 0.0, 1.2);
    float cx = x0 + lean * h * h + 0.085 * sin(h * 4.2 + phase - W(17.0)) * h;
    float w = 0.055 + spread * h;
    float d = (p.x - cx) / w;
    return bump(d);
}

// x: opacity, y: the same without any ceiling (the lighting needs its slopes), z: the noise alone.
// Lighting from the clamped value left flat grey plates wherever the smoke was thickest.
vec3 density(vec2 p, float detail) {
    float asp = u_res.x / u_res.y;
    vec2 q = p * vec2(3.2, 2.8);
    vec2 c1 = curl(q * 0.75 + 1.3, 2.0);
    q += c1 * 0.34;
    vec2 c2 = curl(q * 2.1 + 7.9, 5.0);
    q += c2 * 0.12;
    float n = detail > 0.5 ? puffs(q * 1.5) : 0.66 * rn(q * 1.5, 4.0) + 0.37 * rn(q * 3.0, 8.0);
    vec2 pw = p + c1 * 0.050 + c2 * 0.022;
    float body = plume(pw, asp * 0.215, 0.30, 0.25, 0.0) + 0.95 * plume(pw, asp * 0.815, -0.20, 0.27, 2.4)
                 + 0.42 * smoothstep(0.62, 1.15, p.y);                 // it gathers overhead
    body = clamp(body, 0.0, 1.0);
    float raw = n + 0.36 * body;
    return vec3(smoothstep(0.42, 1.14, raw) * smoothstep(0.0, 0.55, body), raw, n);
}

vec3 gw_color(vec2 p) {
    float day = u_day;
    float asp = u_res.x / u_res.y;

    vec3 bgN = mix(vec3(0.060, 0.036, 0.038), vec3(0.022, 0.026, 0.040), smoothstep(0.0, 0.75, p.y));
    vec3 bgD = mix(vec3(0.520, 0.470, 0.425), vec3(0.265, 0.310, 0.370), smoothstep(0.0, 0.95, p.y));
    vec3 col = mix(bgN, bgD, day);

    // a far veil, slower, for depth
    vec2 fq = p * vec2(1.5, 2.2) + curl(p * 1.6 + 3.0, 1.0) * 0.30;
    float far = 0.65 * rn(fq, 1.0) + 0.35 * rn(fq * 2.0 + 5.0, 2.0);
    far = smoothstep(0.42, 0.85, far);
    col = mix(col, mix(vec3(0.085, 0.074, 0.084), vec3(0.600, 0.590, 0.580), day), far * 0.55);

    vec3 here = density(p, 1.0);
    float d = here.x;
    if (d > 0.001) {
        vec3 to = density(p + vec2(-0.030, 0.040), 0.0);               // towards the light
        // billows inside the thick parts, from finer noise that has no upper limit either
        float grain = rn(p * vec2(13.0, 11.0) + curl(p * 5.0, 5.0) * 0.45, 9.0) - 0.5;
        float k = (here.y - to.y) * 3.2 + (here.z - 0.58) * 1.5 + grain * 0.55;
        float lit = 0.54 + 0.50 * k / (1.0 + abs(k));                   // soft ends: it never pins to one value
        vec3 shade = mix(vec3(0.105, 0.088, 0.095), vec3(0.420, 0.425, 0.445), day);
        vec3 light = mix(vec3(0.490, 0.450, 0.405), vec3(0.900, 0.875, 0.830), day);
        vec3 sm = mix(shade, light, smoothstep(0.0, 1.0, lit));
        sm *= 1.0 - 0.20 * smoothstep(0.55, 1.0, d) * (1.0 - lit);
        // embers below catch the underside
        sm += mix(vec3(0.210, 0.056, 0.032), vec3(0.110, 0.055, 0.018), day) * bump(p.y * 2.4) * (1.0 - lit * 0.4);
        col = mix(col, sm, min(d * 1.12, 1.0) * mix(0.93, 0.90, day));
    }
    float glow = bump(p.y * 3.4) * (0.72 + 0.28 * rn(vec2(p.x * 3.0, 0.5), 6.0));
    col += mix(vec3(0.125, 0.034, 0.018), vec3(0.085, 0.042, 0.008), day) * glow * (1.0 - 0.55 * d);
    col *= 1.0 - 0.14 * bump((p.x - asp * 0.5) / 0.55) * bump((p.y - 0.55) / 0.40) * (1.0 - day);
    return col;
}
