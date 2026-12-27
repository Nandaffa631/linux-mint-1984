// Geometry of the dock and the bar. Pure: no imports, tested headless.

// The dock's wave. falloff, falloffIntegral, centreShift and solvePointer are ported from the dock of
// SmoothUI (MIT, (c) 2024 Eduardo Calvo).

// Raised cosine: 1 under the pointer, 0 from `reach` px away, flat at both ends
var falloff = function (delta, reach) {
    const d = Math.abs(delta);
    return d < reach ? (1 + Math.cos(Math.PI * d / reach)) / 2 : 0;
};

// Signed integral of falloff from 0 to `delta`
var falloffIntegral = function (delta, reach) {
    const d = Math.min(Math.abs(delta), reach);
    return Math.sign(delta) * (reach / (2 * Math.PI) * Math.sin(Math.PI * d / reach) + d / 2);
};

// How far (per unit of gain) the point under the wave moves because the row stays centred while it
// grows. `first` and `last` are the resting centres of the end icons, `width` that of an icon.
var centreShift = function (pointer, first, last, width, reach) {
    const a = first - pointer, b = last - pointer;
    return (falloffIntegral(a, reach) + falloffIntegral(b, reach)) / 2 +
        width * (falloff(b, reach) - falloff(a, reach)) / 4;
};

// The pointer is seen on the magnified row, the wave lives on the resting one: find the resting place
// that is drawn at `seen`, so that the peak stays under the pointer. A few fixed-point steps do it.
var solvePointer = function (seen, gain, first, last, width, reach) {
    let pointer = seen;
    for (let step = 0; step < 3; step++) pointer = seen + gain * centreShift(pointer, first, last, width, reach);
    return pointer;
};

var magnifyScale = function (distance, reach, max) {
    return 1 + (max - 1) * falloff(distance, reach);
};

// How far each icon moves so that scaled neighbours never overlap; the row grows from its centre
var spreadShifts = function (scales, widths) {
    const extra = scales.map((s, i) => (s - 1) * widths[i]);
    const total = extra.reduce((p, q) => p + q, 0);
    let before = 0;
    return extra.map(e => {
        const shift = before + e / 2 - total / 2;
        before += e;
        return shift;
    });
};

// Width of the content-sized bar: the three boxes plus padding, never off the screen
var barWidth = function (boxes, padding, monitorWidth, margin = 20) {
    const content = boxes.reduce((p, q) => p + q, 0);
    return Math.max(2 * padding, Math.min(Math.ceil(content) + 2 * padding, monitorWidth - 2 * margin));
};

var centredX = function (monitorX, monitorWidth, width) {
    return monitorX + Math.round((monitorWidth - width) / 2);
};

// The bar leans towards the pointer by at most `max` px
var lean = function (pointerX, x, width, max) {
    if (width <= 0) return 0;
    return Math.max(-1, Math.min(1, (pointerX - (x + width / 2)) / (width / 2))) * max;
};

// Launch hop: a ballistic arc of `height` px lasting `seconds`; 0 on the ground at both ends
var hop = function (t, height, seconds) {
    if (t <= 0 || t >= seconds) return 0;
    const q = t / seconds;
    return 4 * height * q * (1 - q);
};
