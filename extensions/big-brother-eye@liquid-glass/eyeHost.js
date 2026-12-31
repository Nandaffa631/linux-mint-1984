// eyeHost.js: puts the eye of glassEye.js on screen. The same file sits in the extension and in the
// desklet. It owns the frame clock, the pointer, idleness and the screen lock; the xlet only says what
// the eye feels (sense) and whether it can be seen (shown).
//
// What runs, and when:
//   something moves          one Clutter.Timeline, a step per frame
//   at rest, user active     one timer that looks at the pointer 12 times a second (muffin sends no
//                            cursor-moved signal on X11, checked on 6.6.3)
//   user idle, hidden, lock  nothing at all
//
// Shell modules are imported where they are used, so Loop and Pop also run under plain cjs in the tests.

const GLib = imports.gi.GLib;

var POLL = 1 / 12;          // s between two looks at the pointer
var IDLE_MS = 5000;         // no input for this long: stop every timer until input returns
var SQUASH = 0.9;           // the eye under a finger
var POP = { chance: 0.07, length: 1.1 };    // minitrue: a blink that turns into a laugh, and its seconds

function seconds() { return GLib.get_monotonic_time() / 1e6; }

// ---- when to run --------------------------------------------------------------------------------

// env: tick(inFrame) moves the eye one step and returns { moving, wake }; frames(on) starts or stops the
// frame clock; later(s, fn) is a one-shot timer that returns its cancel function; pointer() is
// [x, y]; now() is seconds.
var Loop = class {
    constructor(env) {
        this.env = env;
        this.running = false; this.idle = false; this.paused = false; this.dead = false;
        this.cancel = null; this.due = 0; this.seen = [0, 0];
    }

    // Something changed: answer now, in this very event, not at the next look.
    poke() {
        if (this.paused || this.dead) return;
        this.disarm();
        let r = this.env.tick(false);
        if (r.moving) this.run(true); else this.rest(r.wake);
    }

    frame() {
        if (!this.running) return;
        let r = this.env.tick(true);
        if (!r.moving) this.rest(r.wake);
    }

    setIdle(on) {
        if (on === this.idle) return;
        this.idle = on;
        if (on) this.disarm();      // what is moving may finish; nothing new is scheduled
        else this.poke();
    }

    setPaused(on) {
        if (on === this.paused) return;
        this.paused = on;
        if (on) { this.disarm(); this.run(false); }
        else this.poke();
    }

    destroy() { this.dead = true; this.disarm(); this.run(false); }

    run(on) { if (on !== this.running) { this.running = on; this.env.frames(on); } }
    disarm() { if (this.cancel) { this.cancel(); this.cancel = null; } }

    rest(wake) {
        this.run(false);
        this.disarm();
        if (this.idle || this.paused || this.dead) return;
        this.due = this.env.now() + wake;
        this.seen = this.env.pointer();
        this.look();
    }

    look() {
        let wait = Math.max(0.02, Math.min(POLL, this.due - this.env.now()));
        this.cancel = this.env.later(wait, () => {
            this.cancel = null;
            let p = this.env.pointer();
            if (p[0] !== this.seen[0] || p[1] !== this.seen[1] || this.env.now() >= this.due - 0.005) this.poke();
            else this.look();
        });
    }
};

// ---- minitrue's habits --------------------------------------------------------------------------

// A click is answered with a short happy pop, and now and then an ordinary blink turns into one.
var Pop = class {
    constructor(brain, opts = {}) {
        this.brain = brain;
        this.chance = opts.chance === undefined ? POP.chance : opts.chance;
        this.length = opts.length || POP.length;
        this.random = opts.random || Math.random;
        this.until = 0;
    }

    click(t) { this.until = t + this.length; }

    step(input) {
        let had = this.brain.blinkT0;
        let busy = input.busy || input.t < this.until;
        let r = this.brain.step(Object.assign({}, input, { busy }));
        // a blink that began in this step has not closed anything yet, so it can still become a laugh
        if (!busy && had === null && this.brain.blinkT0 !== null && this.random() < this.chance) {
            this.brain.blinkT0 = null;
            this.brain.scheduleBlink(input.t, false);
            this.click(input.t);
            r.moving = true;
        }
        return r;
    }
};

// ---- the session --------------------------------------------------------------------------------

// fn(true) while the screen is locked. Returns the undo.
function watchLock(fn) {
    let proxy = new imports.misc.screenSaver.ScreenSaverProxy();
    let id = proxy.connectSignal('ActiveChanged', (p, sender, [active]) => fn(active));
    // a screensaver that quits without saying so has unlocked
    let owner = proxy.connect('notify::g-name-owner', () => { if (!proxy.g_name_owner) fn(false); });
    if (proxy.g_name_owner)
        proxy.GetActiveRemote((result, error) => { if (!error && result && proxy) fn(result[0]); });
    return () => { proxy.disconnectSignal(id); proxy.disconnect(owner); proxy = null; };
}

// fn(true) after IDLE_MS without input, fn(false) when it returns. Returns the undo.
function watchIdle(fn) {
    let monitor = imports.gi.Meta.IdleMonitor.get_core();
    let activeId = 0;
    let idle = () => {
        fn(true);
        if (!activeId) activeId = monitor.add_user_active_watch(() => { activeId = 0; fn(false); });
    };
    let idleId = monitor.add_idle_watch(IDLE_MS, idle);
    if (monitor.get_idletime() >= IDLE_MS) idle();
    return () => {
        monitor.remove_watch(idleId);
        if (activeId) monitor.remove_watch(activeId);
        activeId = 0;
    };
}

// ---- the eye on an actor ------------------------------------------------------------------------

// Whoever may do with every second frame draws in the same ones: the eye in the menu button, the one on the
// card and the live wallpaper that looks at the pointer. Taking turns, two of them would still make the
// screen draw 60 times a second. Each keeps this function (they are separate xlets) and shares the count in
// global.lgBeat. Counted in frames, because by the clock a late frame would allow the next one, and keep them
// all late: the first to ask in a frame counts it, the others follow within a few milliseconds.
var BEAT_GAP = 0.006;
function onBeat(t) {
    let beat = global.lgBeat || (global.lgBeat = { at: 0, n: 0 });
    if (Math.abs(t - beat.at) > BEAT_GAP) { beat.at = t; beat.n++; }
    return beat.n % 2 === 0;
}

// While the pointer is far away an eye turns by fractions of a pixel per frame, so it keeps to the beat.
// Lids and moods are drawn at once, and so is the last step of a movement.
var FAR = 160;
function drawDue({ distance, moving, sameLids, beat }) {
    return distance < FAR || !moving || !sameLids || beat;
}

// opts: E (the glassEye module), area (St.DrawingArea), brain (EyeBrain options), pop (Pop options or
// nothing), sense() -> { hovered, menuOpen, gaming, busy }, shown() -> can it be seen right now.
var Eye = class {
    constructor(opts) {
        const Clutter = imports.gi.Clutter;
        this.E = opts.E;
        this.area = opts.area;
        this.sense = opts.sense;
        this.shown = opts.shown;
        this.brain = new this.E.EyeBrain(opts.brain);
        this.pop = opts.pop ? new Pop(this.brain, opts.pop) : null;
        this.squash = new this.E.Spring(320, 22, 1, 0.001);
        this.drawn = ''; this.lids = ''; this.colour = null; this.t = seconds();
        this.locked = false; this.errors = 0;

        this.timeline = new Clutter.Timeline({ duration: 1000 });
        this.timeline.set_repeat_count(-1);
        this.frameId = this.timeline.connect('new-frame', () => this.loop.frame());

        this.loop = new Loop({
            tick: inFrame => this.tick(inFrame),
            frames: on => { if (on) this.timeline.start(); else this.timeline.stop(); },
            later: (s, fn) => {
                let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(s * 1000), () => {
                    id = 0; fn(); return GLib.SOURCE_REMOVE;
                });
                return () => { if (id) GLib.source_remove(id); id = 0; };
            },
            pointer: () => global.get_pointer(),
            now: seconds,
        });
        this.loop.paused = true;            // until look() says it can be seen

        this.signals = [
            this.area.connect('repaint', () => this.paint()),
            this.area.connect('style-changed', () => { this.colour = null; this.area.queue_repaint(); }),
            this.area.connect('notify::mapped', () => this.look()),
            this.area.connect('destroy', () => this.destroy()),
        ];
        this.undo = [
            watchIdle(idle => this.loop.setIdle(idle)),
            watchLock(locked => { this.locked = locked; this.look(); }),
        ];
        this.look();
    }

    // Call when something may have covered or uncovered the eye.
    look() {
        if (!this.loop) return;
        this.loop.setPaused(this.locked || !this.area.mapped || !this.shown());
    }

    // Call when what the eye feels has changed.
    poke() { if (this.loop) this.loop.poke(); }

    // Pointer down on the button: squashed in this frame, then it springs back.
    press() {
        if (!this.loop) return;
        this.squash.x = SQUASH; this.squash.v = 0;
        this.t = seconds();
        this.area.queue_repaint();
        this.loop.poke();
    }

    // A happy pop (minitrue's card).
    click() {
        if (!this.pop) return;
        this.pop.click(seconds());
        this.poke();
    }

    tick(inFrame) {
        try {
            let t = seconds();
            let beat = inFrame && onBeat(t);        // asked in every frame, or it would not be counted
            let [x, y] = global.get_pointer();
            let [ax, ay] = this.area.get_transformed_position();
            let [aw, ah] = this.area.get_transformed_size();
            let dx = x - ax - aw / 2, dy = y - ay - ah / 2;
            if (!isFinite(dx) || !isFinite(dy)) dx = dy = 0;      // a NaN would stay in the springs for good
            let mind = this.pop || this.brain;
            let r = mind.step(Object.assign({ t, x, y, dx, dy, hovered: false, menuOpen: false,
                                              gaming: false, busy: false }, this.sense()));
            let squashing = this.squash.step(Math.min(1 / 30, t - this.t));
            this.t = t;
            let key = this.brain.key() + ',' + Math.round(this.squash.x * 200), moving = r.moving || squashing;
            let lids = key.split(',').slice(3).join();              // all but where it looks and the pupil
            if (key !== this.drawn && drawDue({ distance: Math.hypot(dx, dy), moving, sameLids: lids === this.lids, beat })) {
                this.drawn = key; this.lids = lids;
                this.area.queue_repaint();
            }
            return { moving, wake: r.wake };
        } catch (e) {
            this.complain(e);
            return { moving: false, wake: 5 };
        }
    }

    paint() {
        try {
            let cr = this.area.get_context();
            let [w, h] = this.area.get_surface_size();
            if (!this.colour) {
                let c = this.area.get_theme_node().get_foreground_color();
                this.colour = [c.red / 255, c.green / 255, c.blue / 255, c.alpha / 255];
            }
            cr.translate(0, h / 2);
            cr.scale(1, this.squash.x);
            cr.translate(0, -h / 2);
            this.E.drawEye(cr, w, h, this.brain.pose, this.colour);
            cr.$dispose();
        } catch (e) {
            this.complain(e);
        }
    }

    complain(e) {
        if (this.errors++ === 0) global.logError('glass eye: ' + e + '\n' + (e.stack || ''));
    }

    // What the eye is doing, for the test scripts.
    probe() {
        let p = this.brain.pose, l = this.loop, s = this.sense();
        let f = v => v.toFixed(2);
        return `gx=${f(p.gx)} gy=${f(p.gy)} open=${f(p.open)} pupil=${f(p.pupil)} angry=${f(p.angry)} ` +
               `lazy=${f(p.lazy)} happy=${f(p.happy)} hover=${s.hovered ? 1 : 0} menu=${s.menuOpen ? 1 : 0} ` +
               `gaming=${s.gaming ? 1 : 0} running=${l.running ? 1 : 0} idle=${l.idle ? 1 : 0} ` +
               `paused=${l.paused ? 1 : 0}`;
    }

    destroy() {
        if (!this.loop) return;
        this.loop.destroy();
        this.loop = null;
        this.timeline.disconnect(this.frameId);
        for (let undo of this.undo) { try { undo(); } catch (e) { this.complain(e); } }
        for (let id of this.signals) { try { this.area.disconnect(id); } catch (e) {} }
        this.undo = []; this.signals = [];
    }
};
