// liquid-glass patch: rewritten by the liquid-glass-project, see ../NOTICE
// The clear glass. The effect frame, the sway and the shape started as Blur Cinnamon's refraction.glsl (a
// port of winaviation-tweaks/liquidass); the lens, the light and the colours are this project's own.
//
// One drop of clear glass per surface, thick in the middle and round at the rim, lit from the top left:
//   body    the whole surface is one shallow lens, so what is behind it looks a little larger
//   bezel   the last pixels bend so hard that the picture folds over, and its colours part
//   rim     a thin dark line where the glass is seen edge-on, a bright one just inside it
//   light   what enters at the top left is gathered at the far side, brighter when the scene is bright
//   touch   the glass swells under the pointer, and the lamp leans towards it
#ifdef GL_ES
precision highp float;
#endif
uniform sampler2D tex;
uniform float width;           // the texture, which is 3 px larger than the actor
uniform float height;
uniform float corner_radius;
uniform float clip_x0;         // the glass in texture pixels; a negative size: the whole actor
uniform float clip_y0;
uniform float clip_width;
uniform float clip_height;
uniform float opacity_factor;
// The look, 0..1 each, one for every surface (refraction.js set_look, live.js)
uniform float lg_depth;
uniform float lg_refraction;
uniform float lg_clarity;
uniform float lg_dispersion;
uniform float lg_light;
uniform float lg_reflection;
uniform float lg_iridescence;
uniform float lg_tint;
uniform float lg_touch;        // how much the glass answers the pointer
uniform float lg_scale;        // interface scale
// The pointer over this glass (touch.js), springs on the CPU. All zero when it is elsewhere.
uniform float touch_x;     // px inside the glass
uniform float touch_y;
uniform float touch_on;    // 0 away .. 1 here
uniform float touch_press; // 0 .. 1 held down
// Sway. All zero at rest.
uniform float sway_bx;     // cloth bend, px (a spring on the CPU)
uniform float sway_by;
uniform float sway_lx;     // the free edge lags: bend velocity * 45 ms, px
uniform float sway_ly;
uniform float sway_hx;     // unit vector from the pinned edge to the free edge
uniform float sway_hy;
uniform float sway_w0x;    // ripple 0: impulse point in the glass, seconds since, amplitude px
uniform float sway_w0y;
uniform float sway_w0t;
uniform float sway_w0a;
uniform float sway_w1x;    // ripple 1, so a second click does not cut the first
uniform float sway_w1y;
uniform float sway_w1t;
uniform float sway_w1a;
// Which side the text is on. +1 light text (dark mode), -1 dark text, 0 off.
uniform float legible;

const float PI = 3.14159265;
const vec2 LIGHT = vec2(-0.6, -0.8);       // towards the lamp: top left

float luminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

float bell(float x, float middle, float half_width) {
    float t = (x - middle) / half_width;
    return exp(-t * t);
}

// ---- what is behind the glass ---------------------------------------------------------------------

// p in texture pixels. Mirrored at the border, so a lens near the screen edge never runs dry.
vec3 behind(vec2 p) {
    vec2 low = vec2(3.0), high = vec2(width, height) - 4.0;
    p = low + abs(p - low);
    p = high - abs(high - p);
    // The wallpaper lies under everything, so the colour is complete as it is. Its alpha is not: shader
    // effects store too little of it where a shadow or a fading window lies on top.
    vec4 c = texture2D(tex, clamp(p, low, high) / vec2(width, height));
    return c.a > 0.01 ? c.rgb : vec3(0.5);
}

// The backdrop through the glass, softened by `soft` px. `split` parts the colours along the bend.
// Two rings of six: a chain of blur passes would cost three more textures per surface and frame.
vec3 through(vec2 p, vec2 split, float soft) {
    bool parted = dot(split, split) > 0.04;
    if (soft < 0.35) {
        vec3 c = behind(p);
        if (parted) {
            c.r = behind(p - split).r;
            c.b = behind(p + split).b;
        }
        return c;
    }
    vec3 sum = vec3(0.0);
    float total = 0.0;
    for (int i = 0; i < 13; i++) {
        float k = float(i);
        float ring = i == 0 ? 0.0 : i < 7 ? 0.5 : 1.0;
        float a = k * (PI / 3.0) + (i < 7 ? 0.0 : PI / 6.0);
        float w = i == 0 ? 1.3 : i < 7 ? 1.0 : 0.62;
        vec2 at = p + vec2(cos(a), sin(a)) * ring * soft * 1.5;
        vec3 c = behind(at);
        if (parted) {
            c.r = behind(at - split).r;
            c.b = behind(at + split).b;
        }
        sum += c * w;
        total += w;
    }
    return sum / total;
}

// ---- shape ----------------------------------------------------------------------------------------

// Distance to the outline (negative inside), exactly the rounded rectangle the corner effect cuts out
float outline(vec2 c, vec2 halfSize, float radius) {
    vec2 q = abs(c) - halfSize + radius;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - radius;
}

// How far into the bezel: x 0 where it begins, 1 at the outline; yz the way out. Measured along rays from
// a point well inside each corner, so the bands in between turn from the outline into a wider curve. The
// plain distance to a rounded rectangle would come to a point at the centre of every corner.
vec3 bezelAt(vec2 c, vec2 halfSize, float radius, float bezel) {
    vec2 core = max(halfSize - bezel, vec2(0.0));
    float soft = min(bezel * 0.95, min(core.x, core.y));    // radius of the inner curve
    vec2 r = max(abs(c) - core + soft, 0.0);
    float away = length(r);
    if (away <= soft)
        return vec3(0.0, 0.0, 0.0);
    vec2 ray = r / away;
    float k = bezel + soft, small = min(radius, k);
    // where the ray leaves the glass: through a straight side, or through the round corner
    float edge = min(k / max(ray.x, 1e-4), k / max(ray.y, 1e-4));
    vec2 hit = ray * edge;
    if (min(hit.x, hit.y) > k - small) {
        vec2 centre = vec2(k - small);
        float along = dot(centre, ray);
        edge = along + sqrt(max(along * along - dot(centre, centre) + small * small, 0.0));
    }
    vec2 side = vec2(c.x < 0.0 ? -1.0 : 1.0, c.y < 0.0 ? -1.0 : 1.0);
    return vec3(clamp((away - soft) / max(edge - soft, 0.001), 0.0, 1.0), ray * side);
}

// ---- sway -----------------------------------------------------------------------------------------

// A ring travelling out from the impulse point: 620 px/s, 120 px long, gone within 0.9 s
vec2 swayRipple(vec2 p, vec2 centre, float age, float amplitude) {
    if (amplitude <= 0.0 || age >= 0.9)
        return vec2(0.0);
    vec2 d = p - centre;
    float r = length(d);
    float f = r - 620.0 * age;
    float k = 2.0 * PI / 120.0;
    float env = exp(-age / 0.22)
        * smoothstep(0.0, 0.05, age) * (1.0 - smoothstep(0.585, 0.9, age))
        * smoothstep(0.0, 14.0, r) / sqrt(1.0 + r / 240.0);
    float g = exp(-(f * f) / (70.0 * 70.0));
    float slope = g * (-sin(k * f) - (2.0 * f / (k * 70.0 * 70.0)) * cos(k * f));
    return (d / max(r, 1.0)) * slope * env * amplitude;
}

// How far the glass is pushed at p (px inside the glass of the given size)
vec2 swayOffset(vec2 p, vec2 size) {
    vec2 bend = vec2(sway_bx, sway_by);
    vec2 lag = vec2(sway_lx, sway_ly);
    if (sway_w0a <= 0.0 && sway_w1a <= 0.0 && dot(bend, bend) + dot(lag, lag) <= 0.0)
        return vec2(0.0);
    float lever = clamp(dot(p / max(size, vec2(1.0)) - 0.5, vec2(sway_hx, sway_hy)) + 0.5, 0.0, 1.0);
    // A thin bar still moves along its whole height, a long menu mostly at its free end
    vec2 cloth = (bend - lag * lever) * mix(0.35, 1.0, lever * lever);
    return cloth
        + swayRipple(p, vec2(sway_w0x, sway_w0y), sway_w0t, sway_w0a)
        + swayRipple(p, vec2(sway_w1x, sway_w1y), sway_w1t, sway_w1a);
}

// ---- colour ---------------------------------------------------------------------------------------

// Keeps the glass on the readable side of the text, whatever is behind it: a soft knee on its
// luminance (dark mode: from 0.20 towards at most 0.39; light mode: the mirror image). Below the
// knee nothing changes. One recipe for every surface, so they all still match.
vec3 keepLegible(vec3 rgb) {
    if (legible == 0.0)
        return rgb;
    vec3 c = legible > 0.0 ? rgb : 1.0 - rgb;
    float cap = legible > 0.0 ? 0.39 : 0.36;
    float knee = 0.20;
    float l = luminance(c);
    if (l > knee)
        c *= (knee + (cap - knee) * (1.0 - exp(-(l - knee) / (cap - knee)))) / l;
    return legible > 0.0 ? c : 1.0 - c;
}

// How much of a lamp a piece of the rim sees. The lamp stands just outside one corner, so its light lies
// along both sides of that corner and is gone further on: a glint, not a frame.
float seen(vec2 c, vec2 halfSize, float round_, vec2 lamp, float width_) {
    // the way out turns slowly here, around a point well inside, or the light would come to a point
    vec2 side = vec2(c.x < 0.0 ? -1.0 : 1.0, c.y < 0.0 ? -1.0 : 1.0);
    vec2 r = max(abs(c) - halfSize + round_, 0.0) + 1e-3;
    vec2 v = lamp - c;
    float far = length(v);
    float facing = max(dot(r / length(r) * side, v / max(far, 1.0)), 0.0);
    return facing * facing * facing / (1.0 + pow(far / width_, 2.0) * 0.12);
}

// A caustic: light that the glass has gathered. It ends in a sharp bright edge and fades away inwards.
float gathered(float u, float at, float tail) {
    return exp(-max(at - u, 0.0) / tail) * (1.0 - smoothstep(at, at + 0.05, u));
}

// What the thick rim shows of the lamps, for one colour. near: at the lamp; far: on the other side, where
// its light comes out again; bent: slow unevenness. The bands run along the rim, drift outwards and thin
// out where the lamp is seen less, so they end as strokes of light and never close into a frame.
// Light in x, shade in y.
vec2 studio(float u, float near, float far, float bent) {
    float n = smoothstep(0.0, 0.85, near), f = smoothstep(0.0, 0.85, far);
    float slack = 0.030 * bent;
    float light = n * bell(u, mix(0.93, 0.79, n) + slack, 0.030 + 0.045 * n)
        + 0.36 * n * bell(u, mix(0.72, 0.52, n) + 1.6 * slack, 0.04 + 0.07 * n)
        + 1.05 * f * gathered(u, mix(0.80, 0.60, f) + 1.4 * slack, 0.04 + 0.12 * f)
        + 0.80 * f * bell(u, mix(0.95, 0.87, f) + 0.7 * slack, 0.022 + 0.025 * f);
    float shade = 0.9 * n * bell(u, mix(0.82, 0.655, n) + 1.3 * slack, 0.035 + 0.030 * n)
        + f * bell(u, mix(0.88, 0.735, f) + slack, 0.035 + 0.035 * f)
        + 0.5 * f * bell(u, 0.965, 0.025);
    return vec2(light, shade);
}

void blurcinnamon_main() {
    vec2 at = cogl_tex_coord_in[0].xy * vec2(width, height);
    vec4 bounds = clip_width < 0.0 || clip_height < 0.0
        ? vec4(2.0, 2.0, width - 3.0, height - 3.0)
        : vec4(clip_x0, clip_y0, clip_width, clip_height);
    vec2 size = max(bounds.zw, vec2(1.0));
    vec2 halfSize = size * 0.5;
    vec2 p = at - bounds.xy;
    vec2 c = p - halfSize;
    float shortest = min(size.x, size.y);
    float radius = clamp(corner_radius, 0.0, shortest * 0.5);

    float d = outline(c, halfSize, radius);
    float alpha = clamp(1.0 - d, 0.0, 1.0);
    if (alpha <= 0.0) {
        cogl_color_out = vec4(0.0);
        return;
    }
    float inside = max(0.0, -d);

    float bezel = min(mix(14.0, 32.0, lg_depth) * lg_scale, shortest * 0.36);
    vec3 b = bezelAt(c, halfSize, radius, bezel);
    float u = b.x;
    vec2 dir = b.yz;
    float lit = dot(dir, LIGHT);

    // body: larger towards the middle, by no more than a few px on a long bar
    vec2 q = c / halfSize;
    float dome = (1.0 - q.x * q.x) * (1.0 - q.y * q.y);
    vec2 reach = min(halfSize, vec2(shortest));
    vec2 body = -(c / (1.0 + abs(c) / reach)) * dome * 0.42 * lg_depth * lg_refraction;
    // bezel: steeper and steeper, the picture folds over before the outline
    float bend = bezel * (0.55 + 1.75 * lg_depth) * lg_refraction * u * u * (0.35 + 0.65 * u);
    vec2 sway = swayOffset(p, size);
    vec2 look = at + body - dir * bend * (1.0 + 0.30 * touch_press * lg_touch) - sway;
    vec2 split = -dir * bend * 0.30 * lg_dispersion;
    // under the pointer the glass swells into a drop: larger in its middle, folded and coloured at its foot
    float held = touch_on * lg_touch, swell = 0.0, relief = 0.0;
    // a glass that bends turns its rim to the lamp; less on a wide one, where the light has further to go
    vec2 lean = vec2(sway_bx, sway_by) / max(11.0, 0.07 * max(halfSize.x, halfSize.y) / lg_scale);
    if (held > 0.001) {
        vec2 touch = vec2(touch_x, touch_y), from = p - touch;
        float wide = min(74.0 * lg_scale, shortest * 0.62) * (1.0 - 0.16 * touch_press);
        float drop = exp(-dot(from, from) / (wide * wide));
        swell = held * drop;
        // with the body's own lens and the blue that bends further it stays under 1, or the picture would
        // turn over in the middle of the drop
        float larger = min(held * (1.05 + 0.10 * touch_press) * (0.30 + 0.70 * lg_refraction),
                           (0.85 - 0.42 * lg_depth * lg_refraction) / (1.0 + 0.34 * lg_dispersion));
        vec2 pull = from * drop * larger * (1.0 - u);
        relief = dot(from, LIGHT) / wide * swell;
        look -= pull;
        split -= pull * 0.34 * lg_dispersion;
        lean += clamp((touch - halfSize) / halfSize, -1.0, 1.0) * held;
    }
    float soft = 11.0 * lg_scale * pow(1.0 - lg_clarity, 1.5) * (1.0 - 0.55 * u);

    vec3 rgb = through(look, split, soft);

    // light gathered from the bright side of the scene, so it changes with what moves behind the glass
    vec3 lamp = behind(at + LIGHT * shortest * 0.45) * 0.5 + behind(at - dir * bezel * 1.6) * 0.5;
    float scene = luminance(lamp);
    float power = (0.70 + 0.35 * smoothstep(0.0, 0.62, scene)) * (legible < 0.0 ? 0.60 : 1.0);
    vec3 warm = mix(vec3(1.0), lamp / max(scene, 0.04), 0.45 * smoothstep(0.02, 0.2, scene));

    // a pool of light in the body, opposite the lamp; under the legible cap like the backdrop itself
    vec2 pool = (q - vec2(0.60, 0.62)) * vec2(1.5, 1.7);
    rgb += warm * lg_light * power * 0.13 * exp(-dot(pool, pool) * 1.6);
    vec2 sheen = (q - vec2(-0.55, -0.80)) * vec2(0.9, 1.9);
    rgb += lg_reflection * power * 0.07 * exp(-dot(sheen, sheen) * 1.8);
    rgb += warm * power * swell * swell * (0.045 + 0.05 * touch_press);
    // the drop is round: one side catches the lamp, the other lies in its own shade
    rgb += warm * power * 0.30 * max(relief, 0.0);
    rgb *= 1.0 + 0.50 * min(relief, 0.0);

    float veil = legible < 0.0 ? pow(lg_tint, 0.45) : 0.467 * lg_tint;
    rgb = keepLegible(mix(rgb, vec3(1.0), veil));

    // the lamp and its way out on the far side
    // it stands off the top left corner and leans after the pointer, so the light glides along the rim
    vec2 stand = normalize(vec2(0.72) - 0.60 * lean / max(1.0, length(lean)));
    vec2 corner = 1.4142 * stand * (halfSize + vec2(0.42, 0.55) * shortest);
    float spread = shortest * 0.55;
    float round_ = min(shortest * 0.5, 2.6 * bezel);
    float near = seen(c, halfSize, round_, -corner, spread);
    float far = seen(c, halfSize, round_, corner, spread);
    if (u > 0.0) {
        vec2 wave = (p + size * 1.7) / lg_scale;
        float bent = 0.5 * sin(wave.x * 0.037 + wave.y * 0.021) + 0.5 * sin(wave.y * 0.043 - wave.x * 0.017 + 2.1);
        // red and blue leave the glass at other places: orange on one side of the light, blue on the other
        float part = 0.045 * lg_dispersion;
        vec2 red = studio(u + part, near, far, bent), green = studio(u, near, far, bent),
            blue = studio(u - part, near, far, bent);
        float thick = smoothstep(4.0, 11.0, bezel / lg_scale);
        rgb *= 1.0 - vec3(red.y, green.y, blue.y) * lg_reflection * (legible < 0.0 ? 0.35 : 0.60) * thick;
        vec3 light = vec3(red.x, green.x, blue.x);
        rgb += light * warm * power * mix(lg_reflection, lg_light * 1.45, step(near, far)) * thick;

        // thick glass is a little darker towards its edge, except where the lamp shines into it
        rgb *= 1.0 - 0.34 * lg_depth * u * u * (1.0 - min(near + far, 1.0)) * (legible < 0.0 ? 0.5 : 1.0);

        // A soap film where the glass is steep and lit: each colour of light has its own wavelength, so they
        // cancel out at different thicknesses. Blue, a little yellow, magenta, and pale rather than loud.
        float film = 0.35 + u * 1.45 + bent * 0.30 + (near - far) * 0.35;
        vec3 hue = 0.5 + 0.5 * cos(2.0 * PI * film * vec3(0.84, 1.0, 1.24) + vec3(2.2, 2.6, 0.4));
        hue = mix(vec3(luminance(hue)), hue, 0.78);
        float shine = lg_iridescence * u * (0.05 + 0.62 * (near + far)) * power;
        rgb = rgb * (1.0 - 0.35 * shine) + (hue - 0.22) * shine * (legible < 0.0 ? 0.55 : 0.85);
    }

    // the rim itself, in real pixels: edge-on glass is dark, with a bright line just inside
    float px = lg_scale;
    float edge = 1.0 - smoothstep(0.35 * px, 1.35 * px, inside);
    float line = bell(inside, 1.70 * px, 0.70 * px);
    rgb *= 1.0 - edge * (0.25 + 0.45 * lg_reflection) * (1.0 - 0.6 * near);
    rgb += warm * line * (0.17 + 0.20 * abs(lit) + 0.95 * near + 0.75 * far)
        * (0.20 + 0.80 * lg_reflection) * power;

    // the moving glint: displacement alone is invisible over a flat backdrop
    float glint = dot(sway, LIGHT) / 14.0;
    rgb += 0.30 * max(glint, 0.0) - 0.12 * max(-glint, 0.0);

    // The light may be as bright as it likes along the rim. Where text begins it bows to it.
    float room = min(15.0 * lg_scale, shortest * 0.22);
    rgb = clamp(rgb, 0.0, 1.0);
    rgb = mix(rgb, keepLegible(rgb), smoothstep(room * 0.62, room, inside));

    float opacity = alpha * opacity_factor;
    cogl_color_out = vec4(rgb * opacity, opacity);
}

// Apply the actor's paint opacity. ClutterOffscreenEffect passes the actor's paint opacity to the final
// on-screen pass only as the (premultiplied) pipeline colour, cogl_color_in. Inner passes in an effect chain
// are rendered with the opacity forced to 255 (cogl_color_in == 1), so multiplying in every shader applies
// the opacity exactly once. Without this, actor.opacity has no effect on any actor using these effects.
void main() {
    blurcinnamon_main();
    cogl_color_out *= cogl_color_in;
}
