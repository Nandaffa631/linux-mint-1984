// cjs tests/session_logic.js  -- the idle and drag decisions of glass-session, on a fake clock.
const GLib = imports.gi.GLib;
const here = GLib.path_get_dirname(imports.system.programInvocationName);
imports.searchPath.unshift(here + '/../extensions/glass-session@liquid-glass');
const Logic = imports.sessionLogic;

let failed = 0, passed = 0;
function eq(got, want, what) {
    if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
    failed++;
    printerr('FAIL ' + what + ': got ' + JSON.stringify(got) + ', want ' + JSON.stringify(want));
}

const MIN = 60000;

// Muffin's idle monitor, GLib timers and the check process on one virtual clock.
// Like muffin, idle watches fire once per idle period and are held back while idle is inhibited.
class Fake {
    constructor(codes = {}) {
        this.now = 0; this.lastInput = 0; this.inhibited = false; this.seq = 0;
        this.idle = new Map(); this.active = new Map(); this.timers = new Map(); this.checks = [];
        this.codes = codes; this.cancelled = []; this.took = 4000; this.pending = [];
        this.scheduler = new Logic.IdleScheduler({
            addIdleWatch: (ms, cb) => { this.idle.set(++this.seq, {ms, cb, fired: false}); return this.seq; },
            addActiveWatch: cb => { this.active.set(++this.seq, cb); return this.seq; },
            removeWatch: id => {
                if (!this.idle.delete(id) && !this.active.delete(id)) throw new Error('unknown watch ' + id);
            },
            idleTime: () => this.now - this.lastInput,
            addTimeout: (s, cb) => { this.timers.set(++this.seq, {at: this.now + s * 1000, cb}); return this.seq; },
            removeTimeout: id => { if (!this.timers.delete(id)) throw new Error('unknown timer ' + id); },
            runCheck: (kind, done) => {
                this.checks.push([kind, this.now / MIN]);
                let item = {at: this.now + this.took, kind, done, dead: false};
                this.pending.push(item);
                return {cancel: () => { item.dead = true; this.cancelled.push(kind); }};
            },
        });
    }
    input() {
        this.lastInput = this.now;
        for (let w of this.idle.values()) w.fired = false;
        let cbs = [...this.active.values()];
        this.active.clear();
        cbs.forEach(cb => cb());
    }
    inhibit(on) { this.inhibited = on; this.scheduler.setInhibited(on); }
    advance(ms) {
        let end = this.now + ms;
        for (;;) {
            let next = null;
            let offer = (at, run) => { if (at <= end && (!next || at < next.at)) next = {at, run}; };
            if (!this.inhibited)
                for (let w of this.idle.values())
                    if (!w.fired) offer(Math.max(this.now, this.lastInput + w.ms), () => { w.fired = true; w.cb(); });
            for (let [id, t] of this.timers) offer(t.at, () => { this.timers.delete(id); t.cb(); });
            for (let p of this.pending)
                offer(p.at, () => {
                    this.pending.splice(this.pending.indexOf(p), 1);
                    let codes = this.codes[p.kind] || [];
                    let code = codes.length > 1 ? codes.shift() : codes.length ? codes[0] : 0;
                    p.done(code);
                });
            if (!next) break;
            this.now = next.at;
            next.run();
        }
        this.now = end;
    }
    start(standby = 15, sleep = 60) {
        this.scheduler.setThresholds({standby: standby * MIN, sleep: sleep * MIN});
    }
    kinds() { return this.checks.map(c => c[0]); }
}

// ---- config ----
eq(Logic.parseThresholds(null), {standby: 15 * MIN, sleep: 60 * MIN}, 'no file: defaults');
eq(Logic.parseThresholds('{"face":"aurora"}'), {standby: 15 * MIN, sleep: 60 * MIN}, 'other keys only');
eq(Logic.parseThresholds('{"standby_min": 1, "sleep_min": 0}'), {standby: MIN, sleep: 0}, '0 = never');
eq(Logic.parseThresholds('{"standby_min": 0.1, "sleep_min": "2"}'), {standby: 6000, sleep: 2 * MIN}, 'fraction, string');
eq(Logic.parseThresholds('{"standby_min": -3, "sleep_min": "x"}'), {standby: 0, sleep: 60 * MIN}, 'bad values');
eq(Logic.parseThresholds('{"standby_min": '), null, 'half written file keeps the old times');
eq(Logic.parseThresholds('7'), null, 'not an object');

// ---- drag ----
eq(Logic.carriesFiles(['DELETE', 'text/uri-list', 'TARGETS']), true, 'file drag');
eq(Logic.carriesFiles(['UTF8_STRING', 'text/plain']), false, 'text drag');
eq(Logic.carriesFiles([]), false, 'drag end');
eq(Logic.carriesFiles(null), false, 'no types');
eq(Logic.hasCard('{"5":{"x":1,"y":2,"w":260,"h":76}}'), true, 'one card');
eq(Logic.hasCard('{}'), false, 'card removed');
eq(Logic.hasCard(null), false, 'no file');
eq(Logic.hasCard('{"5":{"x":0,"y":0,"w":0,"h":0}}'), false, 'unallocated card');
eq(Logic.hasCard('garbage'), false, 'broken file');

// ---- idle ----
let f = new Fake();
f.start();
f.advance(14 * MIN);
eq(f.checks.length, 0, 'nothing before 15 min');
eq(f.timers.size, 0, 'no timer of ours while you are around');
f.advance(2 * MIN);
eq(f.checks, [['standby', 15]], 'standby at 15 min');
f.advance(50 * MIN);
eq(f.checks, [['standby', 15], ['sleep', 60]], 'sleep at 60 min');
f.advance(600 * MIN);
eq(f.checks.length, 2, 'after waking without input: no second sleep');
f.input();
eq(f.timers.size, 0, 'input leaves no timer');
f.advance(61 * MIN);
eq(f.kinds(), ['standby', 'sleep', 'standby', 'sleep'], 'real input starts over');

f = new Fake({standby: [3, 3, 0]});
f.start(15, 0);
f.advance(40 * MIN);
eq(f.checks.map(c => Math.round(c[1])), [15, 20, 25], 'blocked: every 5 minutes until it acts');
eq(f.timers.size, 0, 'no retry after acting');

f = new Fake({standby: [3]});
f.start(15, 0);
f.advance(17 * MIN);
eq(f.timers.size, 1, 'one retry pending');
f.input();
eq(f.timers.size, 0, 'input drops the retry');
f.advance(16 * MIN);
eq(f.checks.length, 2, 'and the idle watch works again');

f = new Fake();
f.start(15, 0);
f.advance(15 * MIN + 1000);
f.input();                                  // while the check is still looking
eq(f.cancelled, ['standby'], 'input cancels a running check');
f.advance(16 * MIN);
eq(f.kinds(), ['standby', 'standby'], 'the cancelled result is ignored, next period checks again');

f = new Fake();
f.start(15, 60);
f.inhibit(true);                            // e.g. an ignored app inhibiting idle for hours
f.advance(70 * MIN);
eq(f.kinds(), ['standby', 'sleep'], 'inhibited: our own timers ask at the same times');
eq(f.checks.map(c => Math.round(c[1])), [15, 60], 'inhibited: same minutes');
f.input();
f.advance(16 * MIN);
eq(f.kinds(), ['standby', 'sleep', 'standby'], 'inhibited: works again after input');

f = new Fake({standby: [3]});
f.start(15, 0);
f.inhibit(true);                            // a video
f.advance(10 * MIN);
f.input();                                  // the fallback timer does not know yet
f.advance(14 * MIN);
eq(f.checks.length, 0, 'input during inhibition postpones the fallback');
f.advance(2 * MIN);
eq(f.checks.map(c => Math.round(c[1])), [25], 'then 15 min after that input');
f.codes.standby = [0];
f.advance(MIN);
f.inhibit(false);                           // video over: muffin fires its watch at once
f.advance(1000);
eq(f.checks.length, 2, 'uninhibit checks right away instead of waiting for the retry');
f.advance(10 * MIN);
eq(f.timers.size, 0, 'nothing left over');

f = new Fake();
f.start();
f.advance(16 * MIN);
f.start(1, 0);                              // config changed while away
eq(f.idle.size, 1, 'sleep watch gone, standby watch replaced');
f.advance(10000);
eq(f.kinds(), ['standby'], 'already done: not opened twice');
f.input();
f.advance(2 * MIN);
eq(f.kinds(), ['standby', 'standby'], 'new time applies');
let ids = [...f.idle.keys()];
f.start(1, 0);
eq([...f.idle.keys()], ids, 'unchanged config keeps the watches');

f = new Fake({standby: [3]});
f.start();
f.inhibit(true);
f.advance(20 * MIN);
f.scheduler.destroy();
eq([f.idle.size, f.active.size, f.timers.size], [0, 0, 0], 'destroy leaves nothing');

print((failed ? 'FAILED ' + failed + ', ' : '') + passed + ' passed');
imports.system.exit(failed ? 1 : 0);
