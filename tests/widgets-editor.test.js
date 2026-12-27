#!/usr/bin/cjs
// The Widgets editor's page script against a small stand-in DOM: elements stay per item, travel is a
// transform that carries on from where it is, and Save sends what it always sent.  cjs tests/widgets-editor.test.js
const GLib = imports.gi.GLib;
const System = imports.system;
const here = GLib.canonicalize_filename(GLib.path_get_dirname(System.programInvocationName), null);
const html = imports.byteArray.toString(GLib.file_get_contents(here + '/../apps/glass-widgets-editor/editor.html')[1]);
const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));

let failed = 0, passed = 0;
function ok(cond, what) {
    if (cond) passed++;
    else { failed++; printerr('FAIL ' + what); }
}

// ---- just enough page ----
function page(reduced = false) {
    let timers = [], tid = 0;
    class El {
        constructor(tag = 'div') {
            this.tag = tag; this.kids = []; this.parentElement = null; this.style = {}; this.on = {}; this.dataset = {};
            this.names = new Set(); this.textContent = ''; this.innerHTML = ''; this.disabled = false; this.offsetWidth = 1;
            this.log = [];                      // class changes, to see what an element went through
            const me = this;
            this.classList = {
                add: (...c) => c.forEach(x => { me.names.add(x); me.log.push('+' + x); }),
                remove: (...c) => c.forEach(x => me.names.delete(x)),
                contains: c => me.names.has(c),
                toggle: (c, v) => (v ? me.names.add(c) : me.names.delete(c)),
            };
        }
        get className() { return [...this.names].join(' '); }
        set className(v) { this.names = new Set(v.split(' ').filter(x => x)); }
        appendChild(c) { c.remove(); c.parentElement = this; this.kids.push(c); return c; }
        remove() { if (this.parentElement) this.parentElement.kids = this.parentElement.kids.filter(k => k !== this); this.parentElement = null; }
        addEventListener(t, f) { (this.on[t] = this.on[t] || []).push(f); }
        removeEventListener(t, f) { this.on[t] = (this.on[t] || []).filter(g => g !== f); }
        fire(t, e = {}) { const ev = Object.assign({target: this, preventDefault() {}}, e); (this.on[t] || []).slice().forEach(f => f(ev)); }
        click() { if (!this.disabled) this.fire('click'); }
        setPointerCapture() {}
        getBoundingClientRect() { return {width: 1000, height: 640}; }
    }
    const ids = {};
    for (const id of ['screen', 'toast', 'remove', 'save', 'close']) ids[id] = new El();
    new El().appendChild(ids.screen);
    const button = (key, v) => { const b = new El('button'); b.dataset[key] = v; return b; };
    const adds = ['clock', 'calendar', 'system', 'music', 'ai', 'localsend'].map(k => button('add', k));
    const arranges = ['right', 'left', 'grid'].map(k => button('arrange', k));
    const document = {
        createElement: t => new El(t), getElementById: id => ids[id],
        querySelectorAll: q => (q === '[data-add]' ? adds : arranges),
    };
    const sent = [], keys = {};
    const window = {
        webkit: {messageHandlers: {app: {postMessage: m => sent.push(JSON.parse(m))}}},
        matchMedia: () => ({matches: reduced}),
    };
    // a test can say where a glide has got to with el.seen = [x, y]
    const getComputedStyle = el => {
        const m = /translate\((-?[\d.e-]+)px, (-?[\d.e-]+)px\)/.exec(el.style.transform || '');
        const at = el.seen || (m ? [m[1], m[2]] : null);
        return {transform: at ? `matrix(1, 0, 0, 1, ${at[0]}, ${at[1]})` : 'none'};
    };
    const setTimeout = (fn, ms) => { timers.push({id: ++tid, fn, ms}); return tid; };
    const clearTimeout = id => { timers = timers.filter(t => t.id !== id); };
    const api = new Function('document', 'window', 'getComputedStyle', 'setTimeout', 'clearTimeout', 'addEventListener',
        script + '\nreturn {get items() { return items; }, get sel() { return sel; }, get scale() { return scale; }, get dirty() { return dirty; }, els};')(
        document, window, getComputedStyle, setTimeout, clearTimeout, (t, f) => { keys[t] = f; });
    const screen = ids.screen;
    return Object.assign(api, {
        window, ids, sent, keys, screen,
        add: k => adds.find(b => b.dataset.add === k).click(),
        arrange: h => arranges.find(b => b.dataset.arrange === h).click(),
        widgets: () => screen.kids.filter(k => k.names.has('w')),
        ghost: () => screen.kids.find(k => k.names.has('ghost')),
        run: () => { while (timers.length) timers.shift().fn(); },
        timers: () => timers.length,
        delays: () => timers.map(t => t.ms),
    });
}

const LAYOUT = () => ({screen: [1366, 768], top: 40, dock: [383, 700, 600, 68], wallpaper: 'file:///w.png', items: [
    {id: '3', kind: 'clock', x: 1040, y: 48, w: 302, h: 107},
    {id: '4', kind: 'system', x: 1040, y: 170, w: 302, h: 226},
]});
const px = v => parseFloat(v);
const near = (a, b) => Math.abs(a - b) < 1e-6;

// first layout: there at once
let p = page();
p.window.loadLayout(LAYOUT());
let [clock, system] = p.widgets();
ok(p.widgets().length === 2, 'two widgets');
ok(p.widgets().every(w => !w.log.includes('+enter') && !w.log.includes('+moving') && !w.style.transform), 'no parade');
ok(p.timers() === 0, 'nothing pending at rest');
ok(near(px(clock.style.left), 1040 * p.scale) && near(px(clock.style.top), 48 * p.scale), 'positions');
ok(p.sent[0].cmd === 'ready', 'ready');

// selecting keeps the elements
clock.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
ok(p.widgets()[0] === clock && p.widgets()[1] === system, 'same elements after select');
ok(clock.names.has('sel') && clock.names.has('drag'), 'lifted at once');
ok(!clock.names.has('moving'), 'a press leaves the glass alone');
clock.fire('pointermove', {clientX: 0, clientY: 0});
ok(!clock.names.has('moving') && !p.ghost().names.has('on') && p.items[0].x === 1040, 'a move of nothing is no move');
ok(!p.ghost().names.has('on'), 'no outline for a plain press');
clock.fire('pointerup'); p.run();
ok(!clock.names.has('drag') && !clock.names.has('moving') && clock.names.has('sel'), 'put down');
ok(!clock.log.includes('+moving') && !clock.log.includes('+drop') && !p.dirty, 'a click: glass untouched, nothing to save');
ok(p.items[0].x === 1040 && p.items[0].y === 48, 'a click moves nothing');
p.screen.fire('pointerdown');
ok(!clock.names.has('sel') && p.ids.remove.disabled, 'deselect');

// drag: exact while held, outline on the grid, settles on drop
clock.fire('pointerdown', {clientX: 100, clientY: 100, pointerId: 1});
const s = p.scale, baseX = px(clock.style.left), baseY = px(clock.style.top);
clock.fire('pointermove', {clientX: 63, clientY: 129});
ok(clock.style.transform === 'translate(-37px, 29px)' && clock.style.transition === 'none', 'follows the pointer exactly');
ok(px(clock.style.left) === baseX && px(clock.style.top) === baseY, 'left/top untouched during drag');
ok(clock.names.has('moving') && !p.dirty, 'blur rests from the first real move');
const snap = v => Math.round(v / 8) * 8;
const wantX = snap(1040 - 37 / s), wantY = snap(48 + 29 / s);
ok(p.items[0].x === wantX && p.items[0].y === wantY, 'data is the grid place');
ok(p.ghost().names.has('on') && p.ghost().style.transform === `translate(${wantX * s}px, ${wantY * s}px)`, 'outline at the grid place');
clock.fire('pointerup');
ok(!p.ghost().names.has('on') && near(px(clock.style.left), wantX * s), 'left/top now the grid place');
ok(clock.style.transform === 'translate(0px, 0px)' && /^transform 240ms .* 0ms$/.test(clock.style.transition), 'settles');
ok((clock.on.pointermove || []).length === 0 && (clock.on.pointerup || []).length === 0, 'listeners gone');
ok(p.dirty, 'dirty after drop');
ok(clock.names.has('drop') && clock.names.has('moving'), 'on top while it settles');
p.run();
ok(!clock.names.has('drop') && !clock.names.has('moving'), 'settled');

// let go exactly on a grid place: no way to travel, but the card still sinks
let q = page();
q.window.loadLayout(LAYOUT());
let w = q.widgets()[0];
w.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
w.fire('pointermove', {clientX: -8 * q.scale, clientY: 0});
w.fire('pointerup');
ok(w.style.transform === '' && w.names.has('moving') && w.names.has('drop') && q.timers() === 1, 'no blur under a sinking card');
q.run();
ok(!w.names.has('moving') && !w.names.has('drop') && q.dirty, 'then at rest');
// there and back again is not a move
q = page();
q.window.loadLayout(LAYOUT());
w = q.widgets()[0];
w.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
w.fire('pointermove', {clientX: 40, clientY: 0});
w.fire('pointermove', {clientX: 0, clientY: 0});
w.fire('pointerup'); q.run();
ok(!q.dirty, 'back where it was: nothing to save');

// arrange: FLIP, staggered, then carried on from mid-glide
const before = p.widgets().map(w => [px(w.style.left), px(w.style.top)]);
p.arrange('left');
ok(p.widgets()[0] === clock && p.widgets()[1] === system, 'same elements after arrange');
for (const [i, w] of p.widgets().entries()) {
    ok(near(px(w.style.left), 24 * s), 'new left ' + i);
    ok(w.style.transition === `transform 320ms cubic-bezier(0.22, 1, 0.36, 1) ${i * 25}ms`, 'stagger ' + i);
    ok(w.style.transform === 'translate(0px, 0px)' && w.names.has('moving'), 'gliding ' + i);
}
ok(before[0][0] !== px(clock.style.left), 'it did move');
// half way: clock is seen 100 px right of its target, then Right column is clicked
clock.seen = [100, 0];
const seenAt = px(clock.style.left) + 100;
let held = null;
Object.defineProperty(clock, 'offsetWidth', {get: () => { held = clock.style.transform; return 1; }});   // the flush
p.arrange('right');
const dx = seenAt - px(clock.style.left);
ok(held === `translate(${dx}px, ${px('0')}px)`, 'starts where it was seen: ' + held);
ok(/ 0ms$/.test(clock.style.transition), 'no second wait for one already on its way');
ok(/ 0ms$/.test(system.style.transition), 'nor for the second, which waits only for those that start: ' + system.style.transition);
delete clock.seen; p.run();
// both caught mid-glide: neither waits
p.arrange('left');
clock.seen = [100, 0]; system.seen = [100, 0];
p.arrange('right');
ok([clock, system].every(el => / 0ms$/.test(el.style.transition)), 'the second does not wait either: ' + system.style.transition);
delete clock.seen; delete system.seen; p.run();
ok(p.widgets().every(w => !w.names.has('moving')), 'blur back at rest');
const t = clock.style.transition;
p.arrange('right');
ok(clock.style.transition === t && p.timers() === 0, 'same place: left alone');

// picked up in the middle of a glide: no jump
p.arrange('left');
clock.seen = [60, 10];
const x0 = p.items[0].x;
clock.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
ok(clock.style.transform === 'translate(60px, 10px)' && clock.style.transition === 'none', 'held where seen');
ok(p.items[0].x === x0, 'destination unchanged by a press');
clock.fire('pointermove', {clientX: 5, clientY: 0});
ok(clock.style.transform === 'translate(65px, 10px)', 'follows from there');
ok(p.items[0].x === snap(x0 + 65 / s), 'place from what was seen');
delete clock.seen; clock.fire('pointercancel'); p.run();
ok(!clock.names.has('drag'), 'cancel ends the drag');

// add grows in; save sends exactly the same data
p.add('music');
const music = p.widgets()[2];
ok(p.widgets()[0] === clock && music.log.includes('+enter') && !music.names.has('enter') && music.names.has('born'), 'grows in');
ok(!clock.log.includes('+enter'), 'only the new one');
p.run();
ok(!music.names.has('born') && !music.names.has('moving'), 'born rests');
p.ids.save.click();
ok(p.ids.toast.textContent === 'Saving…' && p.ids.toast.names.has('show'), 'save answers at once');
const saved = p.sent[p.sent.length - 1];
ok(JSON.stringify(saved) === JSON.stringify({cmd: 'save', items: p.items.map(i => ({id: i.id, kind: i.kind, x: Math.round(i.x), y: Math.round(i.y)}))}), 'save shape');
ok(Object.keys(saved.items[2]).join() === 'id,kind,x,y' && saved.items[2].id === null, 'new widget has no id');

// the layout comes back after the save: same elements, keys kept, moved ones glide
p.window.loadLayout({screen: [1366, 768], top: 40, dock: [383, 700, 600, 68], items: saved.items.map((i, n) =>
    ({id: i.id || '9', kind: i.kind, x: i.x, y: i.y + (n === 0 ? 40 : 0), w: 302, h: [107, 226, 150][n]}))});
ok(p.widgets().length === 3 && p.widgets()[0] === clock && p.widgets()[2] === music, 'elements survive the reload');
ok(music.item === p.items[2] && music.item.id === '9' && music.item.key === 'n1', 'key kept, item fresh');
ok(/^transform 320ms/.test(clock.style.transition) && clock.names.has('moving'), 'moved one glides');
ok(px(music.style.height) === 150 * p.scale, 'real size applied');
p.run();

// remove: out of the data at once, off the screen after the fade
music.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1}); music.fire('pointerup'); p.run();
p.keys.keydown({key: 'Delete'});
ok(p.items.length === 2 && p.ids.remove.disabled, 'gone from the list');
ok(music.parentElement === p.screen && music.names.has('leave'), 'still fading');
ok(p.delays().includes(260), 'kept until well after the 160 ms fade: ' + p.delays());
p.ids.save.click();
ok(p.sent[p.sent.length - 1].items.length === 2, 'not saved while fading');
p.run();
ok(!music.parentElement && p.widgets().length === 2, 'removed');

// a resize moves without gliding, and ends a drag
p.window.saved();
clock.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
p.keys.resize();
ok(!clock.names.has('drag') && clock.style.transform === '' && p.timers() === 1, 'resize drops and rests');   // the toast
ok(!p.dirty, 'held and not moved: nothing to save');
clock.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1});
clock.fire('pointermove', {clientX: -80, clientY: 0});
p.keys.resize();
ok(!clock.names.has('drag') && p.dirty, 'a resize that ends a real move leaves it to be saved');
p.run();

// keys are unique
p.add('clock'); p.add('clock');
ok(new Set(p.items.map(i => i.key)).size === p.items.length, 'unique keys');

// two new widgets of one kind come back from the save as two
p = page();
p.window.loadLayout(LAYOUT());
p.add('clock'); p.add('clock'); p.run();
const twins = p.widgets().slice(2), keys2 = p.items.slice(2).map(i => i.key);
p.window.loadLayout({screen: [1366, 768], top: 40, dock: [383, 700, 600, 68],
    items: p.items.map((i, n) => ({id: i.id || String(10 + n), kind: i.kind, x: i.x, y: i.y, w: i.w, h: i.h}))});
ok(p.widgets().length === 4 && twins.every(t => p.widgets().includes(t)), 'two elements stay');
ok(p.items.slice(2).map(i => i.key).join() === keys2.join() && new Set(keys2).size === 2, 'two keys: ' + p.items.map(i => i.key));

// what is changed between Save and the desktop's answer is kept, and still to be saved
const answer = (q, more = {}) => {      // what the desktop has after that Save: new ones get an id, all their size
    const last = q.sent.filter(m => m.cmd === 'save').pop();
    return {screen: [1366, 768], top: 40, dock: [383, 700, 600, 68], items: last.items.map((i, n) =>
        Object.assign({id: i.id || String(20 + n), kind: i.kind, x: i.x, y: i.y, w: 302, h: 120}, more))};
};
const pull = (el, dx, dy) => { el.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1}); el.fire('pointermove', {clientX: dx, clientY: dy}); };
p = page();
p.window.loadLayout(LAYOUT());
p.add('music'); p.run();
p.ids.save.click();
let [m0, m1, m2] = p.widgets(), other = p.items[1].y;
pull(m0, -200, 60); m0.fire('pointerup');
const put = [p.items[0].x, p.items[0].y];
p.window.loadLayout(answer(p)); p.window.saved('ok');
ok(p.items[0].x === put[0] && p.items[0].y === put[1], 'moved after Save: stays where it was put');
ok(p.dirty && /not what you changed/.test(p.ids.toast.textContent), 'and is still to be saved, and says so');
ok(p.items[2].id === '22' && p.items[0].h === 120 && p.items[1].y === other, 'the rest takes its id and size');
ok(p.widgets().length === 3 && p.widgets()[0] === m0 && m0.item === p.items[0], 'same elements');
p.ids.save.click();
ok(p.sent[p.sent.length - 1].items.map(i => i.id).join() === '3,4,22' && p.sent[p.sent.length - 1].items[0].x === put[0],
   'the next Save sends the move, and no widget twice');
p.window.loadLayout(answer(p)); p.window.saved('ok');
ok(!p.dirty && p.ids.toast.textContent === 'ok', 'then all is saved');

p.ids.save.click();
pull(m1, -300, 0);                      // still in the hand when the answer comes
p.window.loadLayout(answer(p)); p.window.saved('ok');
ok(m1.names.has('drag') && /translate\(-300px/.test(m1.style.transform), 'the answer does not take it out of the hand');
m1.fire('pointermove', {clientX: -320, clientY: 0}); m1.fire('pointerup');
ok(!m1.names.has('drag') && p.dirty && p.items[1].x < 800, 'and it lands where it is let go');

p.ids.save.click(); p.ids.save.click(); // twice, then a change before either answer
p.add('ai'); m2.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1}); m2.fire('pointerup'); p.ids.remove.click();
for (let n = 0; n < 2; n++) { p.window.loadLayout(answer(p)); p.window.saved('ok'); }
ok(p.items.map(i => i.kind).join() === 'clock,system,ai' && p.items[2].id === null && p.dirty,
   'added and removed after Save: both stand, after two answers too ' + p.items.map(i => i.kind));
p.run();

// two columns: as ever with a few, and two more beside them when they are full
p = page();
p.window.loadLayout(LAYOUT());
['calendar', 'music', 'ai', 'localsend'].forEach(k => p.add(k));
p.arrange('grid');
ok(p.items.every(i => i.x === 1040 || i.x === 728 || i.x === 724), 'six widgets: two columns ' + p.items.map(i => i.x));
for (const n of [0, 7]) {
    ['clock', 'calendar', 'system', 'music', 'ai', 'localsend', 'system'].slice(0, n).forEach(k => p.add(k));
    p.arrange('grid');
    const l = p.items;
    ok(l.every(a => l.every(b => a === b || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)) &&
       l.every(a => a.x >= 16 && a.y >= 40 && a.x + a.w <= 1366 - 16 && a.y + a.h <= 768 - 16),
       `grid, ${l.length} widgets: no overlap, on the screen ` + JSON.stringify(l.map(i => [i.kind, i.x, i.y])));
}

// a column that is full goes on beside it: nothing overlaps at 768 px
for (const how of ['right', 'left']) {
    p = page();
    p.window.loadLayout(LAYOUT());
    ['calendar', 'music', 'ai', 'localsend', 'system'].forEach(k => p.add(k));
    p.arrange(how);
    const l = p.items;
    ok(l.every(a => a.x >= 16 && a.y >= 40 && a.x + a.w <= 1366 - 16 && a.y + a.h <= 768 - 16), how + ': on the screen');
    ok(l.every(a => l.every(b => a === b || a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)),
       how + ': no overlap ' + JSON.stringify(l.map(i => [i.kind, i.x, i.y])));
    const xs = [...new Set(l.map(i => i.x))];
    ok(xs.length > 1 && (how === 'left' ? xs[0] === 24 && xs[1] > 24 : xs[0] === 1040 && xs[1] < 1040), how + ': towards the middle ' + xs);
}

// reduced motion: same results, nothing travels
p = page(true);
p.window.loadLayout(LAYOUT());
[clock, system] = p.widgets();
p.arrange('left');
ok(near(px(clock.style.left), 24 * p.scale) && !clock.style.transform && !clock.names.has('moving'), 'jumps');
p.add('ai');
ok(!p.widgets()[2].log.includes('+enter'), 'no grow');
clock.fire('pointerdown', {clientX: 0, clientY: 0, pointerId: 1}); clock.fire('pointerup');
p.ids.remove.click();
ok(p.widgets().length === 2 && !clock.parentElement, 'removed at once');

// the style keeps to the rules
const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
ok(!/transition:\s*all/.test(css), 'no transition: all');
for (const m of css.matchAll(/transition:([^;}]*)/g))
    ok(!/\b(left|top|width|height|box-shadow|background)\b/.test(m[1].replace(/cubic-bezier\([^)]*\)/g, '')), 'animates ' + m[1]);
ok(/prefers-reduced-motion: reduce/.test(css), 'reduced motion rule');
ok(/\.stage-wrap \{[^}]*min-width: 0;/.test(css), 'the preview may get narrower again');
ok(css.includes('button.danger:active { transition-duration: 60ms; }') &&
   css.indexOf('button.danger:active') > css.indexOf('button.danger {'), 'Remove presses in 60 ms like the others');
ok(+css.match(/\.w\.drag \{ z-index: (\d)/)[1] > +css.match(/\.w\.drop \{ z-index: (\d)/)[1] &&
   +css.match(/\.w\.drop \{ z-index: (\d)/)[1] > +css.match(/\.ghost \{[^}]*z-index: (\d)/)[1], 'held over dropped over the rest');

print(`${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
