// Geometry of the dock and the bar. Pure: no imports, tested headless.

// cos^2 falloff: full size under the pointer, 1 from `reach` px away, flat at both ends
var magnifyScale = function (distance, reach, max) {
    const d = Math.abs(distance);
    if (d >= reach) return 1;
    const c = Math.cos(Math.PI / 2 * d / reach);
    return 1 + (max - 1) * c * c;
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
