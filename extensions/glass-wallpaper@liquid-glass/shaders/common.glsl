// Shared by every live wallpaper. A scene defines: vec3 gw_color(vec2 p), where p has y up and
// p.y runs 0..1 over the screen height. Time wraps at LOOP, so motion only uses W() (sines) and
// S() (noise scrolling): both come back to the same place after one loop, there is never a jump.
uniform float u_time;     // seconds in 0..LOOP
uniform vec2  u_res;      // wallpaper size in screen pixels (not the size of the render target)
uniform float u_px;       // screen pixels per render pixel (1 full size, 2 half size)
uniform vec2  u_pointer;  // eased pointer (iris only), screen pixels, y up
uniform float u_day;      // 0 night .. 1 day, eased when the appearance changes
uniform float u_radius;   // rounded corners for thumbnails, screen pixels (0 on the desktop)

#define LOOP 1200.0
float W(float n) { return u_time * n * (6.28318530718 / LOOP); }   // n whole turns per loop
float S(float n) { return u_time * n * (256.0 / LOOP); }           // n noise periods per loop

float hash21(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1137, 0.0973));
    q += dot(q, q.yzx + 19.19);
    return fract((q.x + q.y) * q.z);
}
// value noise on a 256 x 256 repeating lattice
float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 a = mod(i, 256.0), b = mod(i + 1.0, 256.0);
    return mix(mix(hash21(a), hash21(vec2(b.x, a.y)), f.x),
               mix(hash21(vec2(a.x, b.y)), hash21(b), f.x), f.y);
}
float bump(float x) { return exp(-x * x); }
float aaw() { return 1.25 * u_px / u_res.y; }                        // one anti-aliased edge in p units
float cover(float d) { return clamp(0.5 - d / aaw(), 0.0, 1.0); }    // coverage from a signed distance
float sdBox(vec2 p, vec2 c, vec2 h) {
    vec2 d = abs(p - c) - h;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
}

vec3 gw_color(vec2 p);

// uv: origin top-left. dc: pixel of the render target, for a fixed dither that hides banding.
vec4 gw_main(vec2 uv, vec2 dc) {
    vec2 px = vec2(uv.x, 1.0 - uv.y) * u_res;
    vec3 c = gw_color(px / u_res.y);
    vec2 v = uv - 0.5;
    c *= 1.0 - 0.22 * dot(v, v);                                     // gentle vignette
    float n = hash21(dc) + hash21(dc + 71.7) - 1.0;                  // triangular noise, +-1
    // a little more where the picture is upscaled, but never grain on a small preview (u_px about 6 there)
    c = clamp(c + n * (1.1 * min(u_px, 2.0)) / 255.0, 0.0, 1.0);
    float a = 1.0;
    if (u_radius > 0.0) {
        vec2 d = abs(px - 0.5 * u_res) - (0.5 * u_res - u_radius);
        float sd = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - u_radius;
        a = clamp(0.5 - sd / u_px, 0.0, 1.0);
    }
    return vec4(c * a, a);                                           // premultiplied, as Cogl blends
}
