#!/bin/bash
# bash tests/session_motion_cost.sh  -- motion-cost.js under cjs against a made-up Cinnamon on a made-up
# clock, then motion-cost.sh against a stand-in for gdbus. No display, no bus.
set -uo pipefail
REPO=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d)
trap 'rm -rf -- "${T:?}"' EXIT
PASS=0 FAIL=0
check() { local what=$1; shift; if "$@" >/dev/null 2>&1; then PASS=$((PASS + 1)); else FAIL=$((FAIL + 1)); echo "FAIL $what"; fi; }

# ---- the page -----------------------------------------------------------------------------------------
cat > "$T/page.js" <<'JS'
const GLib = imports.gi.GLib, Bytes = imports.byteArray, System = imports.system;
const [repo, out] = ARGV;
const SRC = Bytes.toString(GLib.file_get_contents(`${repo}/scripts/checks/js/motion-cost.js`)[1]);
const W = 1366, H = 768;
let failed = 0, passed = 0;
const ok = (what, cond, more = '') => { if (cond) passed++; else { failed++; print(`FAIL ${what} ${more}`); } };

// tooltip: a frame 300 ms after the pointer stopped; stray: a redraw of something else every so many ms;
// stalls: words to the window and notifications whose movement holds still for 80 ms half way;
// sent: notify-send has its message out already, so stopping it stops nothing
function World({ gc = true, lag = 0, brokenAt = 0, noWindows = false, otherBanner = false, tooltip = false,
                 stray = 0, stalls = [], sent = false, foreign = false } = {}) {
    const w = { now: 0, ptr: [1000, 200], timers: new Map(), handlers: new Map(), errors: [], dirtyUntil: 0,
        dirty: false, windows: [], spaces: [], trail: [], destroyed: 0, children: [], notes: [], moves: [],
        closing: [], stallFrom: 0, stallTo: 0, notices: [] };
    let ids = 0;
    const damage = (ms = 0) => { w.dirty = true; w.dirtyUntil = Math.max(w.dirtyUntil, w.now + ms); };
    const add = (ms, fn) => { const id = ++ids; w.timers.set(id, { at: w.now + Math.max(ms, 1), ms: Math.max(ms, 1), fn }); return id; };
    const FakeGLib = {
        PRIORITY_DEFAULT: 0, SOURCE_CONTINUE: true, SOURCE_REMOVE: false,
        get_monotonic_time: () => w.now * 1000,
        timeout_add: (_, ms, fn) => add(ms, fn),
        source_remove: id => { if (!w.timers.delete(id)) w.errors.push('removed an unknown source'); },
    };
    // half way into a movement the main loop is busy elsewhere
    const stall = what => { if (stalls.includes(what)) { w.stallFrom = w.now + 80; w.stallTo = w.now + 160; } };
    // an actor whose place differs in every frame while it moves
    const actor = more => {
        const a = Object.assign({ visible: true, opacity: 255, x: 0, y: 0, width: 700, height: 450, translation_x: 0,
            translation_y: 0, scale_x: 1, scale_y: 1, until: 0, gone: [] }, more);
        a.get_clip = () => [0, 0, 0, 0];
        a.connect = (signal, fn) => { if (signal === 'destroy') a.gone.push(fn); return 1; };
        return a;
    };
    const moving = (a, ms) => { a.until = w.now + ms; damage(ms); };
    const space = name => { const s = { name, activate: () => { w.active = s; damage(200); } }; return s; };
    w.spaces.push(space('home'));
    w.active = w.home = w.spaces[0];
    const manager = {
        get_active_workspace: () => w.active,
        append_new_workspace: () => { const s = space('new'); w.spaces.push(s); return s; },
        remove_workspace: s => { const i = w.spaces.indexOf(s); if (i < 0) throw new Error('no such workspace'); w.spaces.splice(i, 1); },
    };

    // the dock: hidden over a maximised window unless the pointer is at it, after the delay
    const dock = { visible: true, opacity: 255, scale_x: 1, y: H - 60, height: 50, translation_y: 0 };
    let leftAt = null, sinking = false, rising = false;
    const covered = () => { const f = w.display.focus_window; return !!f && (f.max || f.full) && f.space === w.active; };
    const dockTick = () => {
        const near = w.ptr[1] >= H - 2 || (dock.opacity > 0 && w.ptr[1] >= H - 70);
        const wanted = !covered() || near;
        if (wanted) {
            leftAt = null;
            sinking = false;
            if (dock.opacity < 255) rising = true;
        } else if (dock.opacity > 0 && !sinking) {
            if (leftAt === null) leftAt = w.now;
            if (w.now - leftAt >= 2670) sinking = true;
            rising = false;
        }
        if (rising) { dock.opacity = Math.min(255, dock.opacity + 1); damage(); if (dock.opacity === 255) rising = false; }
        if (sinking) { dock.opacity = Math.max(0, dock.opacity - 1); damage(); if (!dock.opacity) sinking = false; }
    };

    const icons = [...Array(12)].map((_, i) => ({
        visible: true, x: i * 52, width: 52, scale_x: 1, translation_x: 0,
        get_parent: () => ({ get_transformed_position: () => [371, H - 60] }),
    }));
    const swell = () => {
        w.trail.push([w.now, w.ptr[0], w.ptr[1]]);
        while (w.trail.length > 1 && w.trail[1][0] <= w.now - lag) w.trail.shift();
        const [, px, py] = w.trail[0];
        const inside = dock.opacity === 255 && py >= H - 70;
        icons.forEach(a => { const d = Math.abs(px - (371 + a.x + 26)) / 120; a.scale_x = inside && d < 1 ? 1 + 0.55 * (1 - d * d) : 1; });
    };

    // notifications
    const tray = {
        _notification: null, _notificationQueue: [], _notificationBin: actor({ visible: false }),
        _updateNotificationTimeout(ms) { if (ms === 0) this.expired = true; },
        _updateState() {
            if (!this._notification || !this.expired) return;
            moving(this._notificationBin, 280);
            stall('leave');
            add(280, () => { this._notificationBin.visible = false; this._notification = null; damage(); return false; });
        },
    };
    const daemon = { _sources: [] };
    const notify = title => {
        const source = { title, notifications: [] };
        const n = { source, destroy: () => {
            w.destroyed++;
            source.notifications = source.notifications.filter(x => x !== n);
            if (tray._notification === n) { tray._notification = null; tray._notificationBin.visible = false; damage(); }
        } };
        source.notifications.push(n);
        daemon._sources.push(source);
        w.notes.push(n);
        tray._notification = n;
        tray.expired = false;
        tray._notificationBin.visible = true;
        moving(tray._notificationBin, 240);
        stall('arrive');
    };

    const makeWindow = (title, child, wmClass = 'motion-test') => {
        const win = { title, child, space: w.active, max: false, full: false,
            get_title: () => title, get_wm_class_instance: () => wmClass,
            activate: () => { w.display.focus_window = win; damage(); },
            delete: () => dropWindow(win) };
        win.actor = actor({ meta_window: win });
        w.windows.push(win);
        win.activate();
        moving(win.actor, 200);
        return win;
    };
    const dropWindow = win => {
        w.windows = w.windows.filter(x => x !== win);
        if (w.display.focus_window === win) w.display.focus_window = w.windows[w.windows.length - 1] || null;
        w.closing.push(win.actor);
        moving(win.actor, 150);
    };
    const run = (child, word) => {
        const find = name => w.windows.find(x => x.child === child && x.title === 'Motion test ' + name);
        const win = find('window');
        child.words.push(word);
        if (noWindows) return;
        stall(word);
        if (word === 'cover') makeWindow('Motion test cover', child).max = true;
        else if (word === 'open') makeWindow('Motion test window', child);
        else if (word === 'close' && win) dropWindow(win);
        else if (word === 'uncover' && find('cover')) dropWindow(find('cover'));
        else if (win) { win[word.startsWith('un') ? (word === 'unmaximize' ? 'max' : 'full') : (word === 'maximize' ? 'max' : 'full')] = !word.startsWith('un'); moving(win.actor, 250); }
    };
    const Gio = {
        SubprocessFlags: { NONE: 0, STDIN_PIPE: 1 },
        Subprocess: { new: (argv) => {
            if (argv[0] === 'notify-send') {
                const notice = { at: w.now, stopped: false, force_exit: () => { notice.stopped = true; } };
                w.notices.push(notice);
                if (!otherBanner) add(60, () => { if (sent || !notice.stopped) notify(argv[2]); return false; });
                return notice;
            }
            const child = { argv, words: [], alive: true };
            child.get_stdin_pipe = () => ({
                write_all: b => { const t = Bytes.toString(b).trim(); add(80, () => { if (child.alive) run(child, t); return false; }); },
                close: () => {},
            });
            child.force_exit = () => { child.alive = false; w.windows.filter(x => x.child === child).forEach(dropWindow); };
            w.children.push(child);
            return child;
        } },
    };

    w.display = { focus_window: null };
    const userWindow = { get_title: () => 'work', activate: () => { w.display.focus_window = userWindow; }, space: w.home };
    w.display.focus_window = w.userWindow = userWindow;
    if (foreign) {                              // the owner's table of an earlier run, open in the editor
        w.foreign = makeWindow('Motion test results.txt', null, 'xed');
        w.display.focus_window = userWindow;
    }
    const stage = {
        connect: (n, f) => { w.handlers.set(++ids, [n, f]); return ids; },
        disconnect: id => { if (!w.handlers.delete(id)) w.errors.push('disconnected an unknown handler'); },
    };
    const groups = icons.map(a => ({ actor: a }));
    const panel = { actor: dock, panelPosition: 1 };
    w.global = {
        screen_width: W, screen_height: H, stage, display: w.display, workspace_manager: manager,
        get_pointer: () => [w.ptr[0], w.ptr[1], 0], get_current_time: () => 0,
        get_window_actors: () => w.windows.map(m => m.actor),
        logError: e => w.errors.push(e),
    };
    if (gc === true) w.global.lgGC = { count: 7, lastMs: 3, at: 0, pinnedMB: 1 };
    w.Main = { panelManager: { panels: [panel] }, messageTray: tray, notificationDaemon: daemon };
    const applet = { panel, getCurrentWorkspace: () => ({ appGroups: groups }) };
    w.imports = {
        byteArray: Bytes,
        ui: { appletManager: { getRunningInstancesForUuid: () => [applet] } },
        gi: { GLib: FakeGLib, Gio, Clutter: {
            InputDeviceType: { POINTER_DEVICE: 0 },
            get_default_backend: () => ({ get_default_seat: () => ({ create_virtual_device: () => ({
                notify_absolute_motion: (t, x, y) => {
                    if (brokenAt && w.now >= brokenAt) { brokenAt = 0; throw new Error("can't move"); }
                    w.ptr = [x, y];
                    w.moves.push([w.now, x, y]);
                    if (dock.opacity > 0 && y >= H - 70) damage();
                    if (tooltip) {
                        w.timers.delete(w.tip);
                        w.tip = add(300, () => { damage(); return false; });
                    }
                },
            }) }) }),
        } },
    };
    w.eval = () => new Function('imports', 'global', 'Main', 'source', 'return eval(source);')(w.imports, w.global, w.Main, SRC);
    w.state = () => w.global.__lgMC;
    let frame = 0, gcs = 0;
    // one millisecond at a time until the run is over or `until` is reached
    w.run = (until = 60000) => {
        while (w.now < until && !(w.state() && w.state().done)) {
            w.now++;
            for (const [id, t] of [...w.timers]) {
                if (t.at > w.now || !w.timers.has(id)) continue;
                if (t.fn()) t.at += t.ms; else w.timers.delete(id);
            }
            dockTick();
            // 'later': the collector writes its first note in the middle of the run
            if (gc === 'later' && w.now === 3500) w.global.lgGC = { count: 0, lastMs: 0, at: 0, pinnedMB: 1 };
            if (w.global.lgGC && gcs < 2 && w.now >= [9000, 17000][gcs]) { w.global.lgGC.count++; w.global.lgGC.lastMs = gcs++ ? 12.5 : 31.5; }
            // 'later': and the extension is reloaded, so the count starts again
            if (gc === 'later' && w.now === 25000) w.global.lgGC = { count: 1, lastMs: 5, at: 0, pinnedMB: 1 };
            if (stray && w.now % stray === 0) damage();
            if (w.now >= w.stallFrom && w.now < w.stallTo) continue;
            if (w.now < frame + 16 || !(w.dirty || w.now <= w.dirtyUntil)) continue;
            frame = w.now;
            w.dirty = false;
            swell();
            // the last step of a movement gets its frame too, as a changed property does in Clutter
            for (const a of [w.Main.messageTray._notificationBin, ...w.windows.map(m => m.actor), ...w.closing]) {
                if (!a.until) continue;
                a.translation_x = w.now;
                if (w.now < a.until) w.dirty = true; else a.until = 0;
            }
            w.closing.filter(a => !a.until).forEach(a => a.gone.forEach(fn => fn()));
            w.closing = w.closing.filter(a => a.until);
            for (const [name] of [['before-paint'], ['after-paint']]) {
                for (const [n, f] of [...w.handlers.values()]) if (n === name) f();
                if (name === 'before-paint') w.now += 4;
            }
        }
    };
    return w;
}

const clean = (what, w) => {
    ok(`${what}: pointer back`, w.ptr[0] === 1000 && w.ptr[1] === 200, w.ptr);
    ok(`${what}: workspace removed, home active`, w.spaces.length === 1 && w.active === w.home, w.spaces.length);
    ok(`${what}: focus back`, w.display.focus_window === w.userWindow);
    ok(`${what}: no window left`, w.windows.every(x => x === w.foreign) && w.children.every(c => !c.alive));
    ok(`${what}: no banner left`, !w.Main.messageTray._notification && w.notes.every(n => !n.source.notifications.length));
    ok(`${what}: nothing connected or ticking of ours`, w.handlers.size === 0 && ![...w.timers.values()].some(t => t.ms === 8 || t.ms > 300),
        `${w.handlers.size} ${[...w.timers.values()].map(t => t.ms)}`);
    ok(`${what}: no errors`, w.errors.length === 0, w.errors);
    ok(`${what}: the abort left behind holds on to nothing`, w.state().abort === Function.prototype);
};
const data = w => JSON.parse(w.state().result);
const byName = (d, name) => d.rows.find(r => r.name === name);
const NAMES = ['idle (nothing moving)', 'dock comes up', 'glide at 250 px/s', 'glide at 500 px/s', 'glide at 900 px/s',
    'rest on icons, 3 times', 'leave upwards', 'idle, bare desktop', 'a notification arrives', 'a notification leaves', 'window opens',
    'window maximises', 'window goes back', 'window goes full screen', 'window comes back', 'window closes'];

let w = World();
const answer = w.eval();
ok('it says how long', /^started \d+$/.test(answer), answer);
w.run();
let d = data(w);
ok('it ends in time', w.state().done && w.now < 45000, w.now);
ok('no error', d.error === null, d.error);
ok('a row per action', JSON.stringify(d.rows.map(r => r.name)) === JSON.stringify(NAMES), JSON.stringify(d.rows.map(r => r.name)));
ok('no notes', d.rows.every(r => !r.note), JSON.stringify(d.rows.filter(r => r.note).map(r => [r.name, r.note])));
ok('nothing paints while nothing moves', byName(d, NAMES[0]).frames === 0, byName(d, NAMES[0]).frames);
const acting = d => d.rows.filter(r => !r.name.startsWith('idle') && !r.glide);
ok('every other action was seen', acting(d).every(r => r.frames > 3), JSON.stringify(d.rows.map(r => r.frames)));
const smooth = r => r.fps > 55 && r.fps < 63 && r.late === 0 && r.worst < 25;
ok('every movement is smooth', acting(d).every(smooth), JSON.stringify(acting(d).filter(r => !smooth(r))));
ok('nothing paints on the bare desktop', byName(d, 'idle, bare desktop').frames === 0);
for (const s of [250, 500, 900]) {
    const r = byName(d, `glide at ${s} px/s`);
    ok(`glide ${s}: about 55 to 62 fps, none late`, r.fps > 55 && r.fps < 63 && r.late === 0, JSON.stringify(r));
    ok(`glide ${s}: biggest icon under the pointer`, r.share >= 98, r.share);
}
ok('paint time is the time between the two signals', byName(d, NAMES[2]).paint50 === 4);
ok('leaving: the pause before sinking is no late frame', byName(d, 'leave upwards').late === 0 && byName(d, 'leave upwards').worst < 25,
    JSON.stringify(byName(d, 'leave upwards')));
ok('collections counted, the longest kept', d.gc.count === 2 && d.gc.longest === 31.5, JSON.stringify(d.gc));
ok('the window was told all of it', w.children[0].words.join() === 'cover,uncover,open,maximize,unmaximize,fullscreen,unfullscreen,close',
    w.children[0].words.join());
// the pointer really moves at the named speed, 125 times a second
const glides = [];
{
    let run = [];
    for (let i = 1; i < w.moves.length; i++) {
        const [t0, x0] = w.moves[i - 1], [t1, x1] = w.moves[i];
        if (t1 - t0 === 8) run.push(Math.abs(x1 - x0) / 8 * 1000);
        else { if (run.length > 250) glides.push(run.sort((a, b) => a - b)[run.length >> 1]); run = []; }
    }
    ok('three glides at 250, 500 and 900 px/s', glides.length === 3 && [250, 500, 900].every((s, i) => Math.abs(glides[i] - s) < s * 0.06),
        glides.map(Math.round));
}
clean('a whole run', w);
GLib.file_set_contents(out, w.state().result);

w = World({ gc: false });                     // the version before: no notes of the collector, no lgBusy
w.eval(); w.run();
ok('old version: not recorded', data(w).gc === null && data(w).error === null);
clean('old version', w);

w = World({ gc: 'later' });
w.eval(); w.run();
ok('notes that begin in the run, and begin again', JSON.stringify(data(w).gc) === '{"count":3,"longest":31.5}', JSON.stringify(data(w).gc));

// a rest before the tooltip and somebody else's redraw are no stutter
for (const stray of [170, 700, 3000]) {
    w = World({ tooltip: true, stray });
    w.eval(); w.run();
    d = data(w);
    ok(`tooltip, a redraw every ${stray} ms: every movement still smooth`, acting(d).every(smooth),
        JSON.stringify(acting(d).filter(r => !smooth(r)).map(r => [r.name, r.fps, r.late, r.worst])));
    if (stray === 170) ok('the bare desktop shows the redraws', byName(d, 'idle, bare desktop').frames > 3);
}

// but a real hold in the middle of a movement is
w = World({ tooltip: true, stalls: ['arrive', 'leave', 'open', 'maximize', 'close'] });
w.eval(); w.run();
d = data(w);
for (const name of ['a notification arrives', 'a notification leaves', 'window opens', 'window maximises', 'window closes']) {
    const r = byName(d, name);
    ok(`${name}: an 80 ms stall is counted`, r.late === 1 && r.worst >= 80 && r.worst < 110 && r.fps < 55, JSON.stringify(r));
}
ok('and nowhere else', acting(d).filter(r => r.late).length === 5);

w = World({ foreign: true });
w.eval(); w.run();
ok('a window of the owner with such a title stays open', w.windows.length === 1 && w.windows[0] === w.foreign);
clean('beside a window of the owner', w);

// stopped while notify-send is on its way, whether it can still be stopped or not
for (const sent of [false, true]) {
    for (const ms of [1, 30, 59]) {
        w = World();
        w.eval(); w.run();
        const at = w.notices[0].at;
        w = World({ sent });
        w.eval(); w.run(at + ms);
        w.global.__lgMC.abort();
        w.run(w.now + 500);
        ok(`notify ${ms} ms old, sent ${sent}: stopped`, w.notices.length === 1 && w.notices[0].stopped);
        clean(`notify ${ms} ms old, sent ${sent}`, w);
    }
}

w = World({ lag: 120 });
w.eval(); w.run();
ok('a dock that trails the pointer scores lower', byName(data(w), 'glide at 900 px/s').share < 60, byName(data(w), 'glide at 900 px/s').share);

for (const at of [2000, 9000, 24000, 29000]) {
    w = World();
    w.eval(); w.run(at);
    w.global.__lgMC.abort();                  // what Ctrl+C sends
    w.global.__lgMC.abort();
    w.run(w.now + 500);
    ok(`aborted at ${at}: says so`, data(w).error === 'stopped before the end');
    clean(`aborted at ${at}`, w);
}

for (const at of [3000, 24500]) {             // an earlier run still there when the next one starts
    w = World();
    w.eval(); w.run(at);
    w.eval();
    // the old workspace and handlers are gone, the new run has its own
    ok(`leftover at ${at}: swept first`, w.spaces.length === 2 && w.handlers.size === 2 && !w.children[0].alive,
        `${w.spaces.length} ${w.handlers.size}`);
    w.run(w.now + 60000);
    ok(`leftover at ${at}: the new run is whole`, data(w).error === null && data(w).rows.length === NAMES.length, data(w).error);
    clean(`leftover at ${at}`, w);
}

w = World({ brokenAt: 9000 });
w.eval(); w.run(); w.run(w.now + 500);
ok('an error on the way is reported', /can't move/.test(data(w).error), data(w).error);
clean('an error on the way', w);

w = World({ noWindows: true, otherBanner: true });
w.eval(); w.run();
d = data(w);
ok('no window: the rows say so', byName(d, 'window maximises').note === 'no test window' && /did not open/.test(byName(d, NAMES[0]).note));
ok('no banner: the rows say so', byName(d, 'a notification arrives').note === 'no banner appeared' && byName(d, 'a notification leaves').note === 'no banner to dismiss');
ok('a dock that never hid is said', byName(d, 'dock comes up').note === 'the dock had not hidden' && byName(d, 'leave upwards').note === 'the dock did not sink in time');
clean('nothing to show', w);

print(`page: ${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
JS
cjs "$T/page.js" "$REPO" "$T/result.json"
check "the page under cjs" [ $? = 0 ]
# the window's own program, with the real GLib loop on a real pipe and a stand-in for Gtk
cat > "$T/child.py" <<'P'
import re, sys, types, gi, gi.repository
from gi.repository import GLib
src = open(sys.argv[1]).read()
code = re.search(r"const CHILD = `\n(.*?)`;", src, re.S).group(1).replace("\\\\", "\\")
loop = GLib.MainLoop()
class Window:
    def __init__(self, title): self.title = title
    def __getattr__(self, name): return lambda *a: print(name, self.title.split()[-1], flush=True)
gtk = types.ModuleType('Gtk')
gtk.Window, gtk.main, gtk.main_quit = Window, loop.run, loop.quit
gi.require_version = lambda *a: None
sys.modules['gi.repository.Gtk'] = gi.repository.Gtk = gtk
exec(compile(code, 'child', 'exec'), {'__name__': 'child'})
print('ended')
P
said=$(printf 'cover\nmaximize\nopen\nmaximize\nunmaximize\nfullscreen\nunfullscreen\nclose\nuncover\n' |
    timeout 10 python3 -W ignore "$T/child.py" "$REPO/scripts/checks/js/motion-cost.js" | tr '\n' ';')
want='set_default_size cover;show_all cover;maximize cover;set_default_size window;show_all window;maximize window;'
want+='unmaximize window;fullscreen window;unfullscreen window;destroy window;destroy cover;ended;'
check "the window does what it is told, and ends with the pipe" [ "$said" = "$want" ]

# ---- the script ---------------------------------------------------------------------------------------
mkdir -p "$T/shim"
cat > "$T/shim/gdbus" <<'S'
#!/bin/bash
all="$*"; last=${all##*Eval }
echo "$last" >> "$FAKE/calls"
case $last in
    eval\(*) [ -n "${DEAD:-}" ] && { echo "Error: no such name" >&2; exit 1; }
        [ -n "${REFUSE:-}" ] && { echo "(false, 'SyntaxError: no')"; exit; }; echo "(true, '\"started 33\"')" ;;
    global.__lgMC.done) n=$(( $(cat "$FAKE/n" 2>/dev/null || echo 0) + 1 )); echo $n > "$FAKE/n"
        if [ $n -le "${NOT_YET:-1}" ]; then echo "(true, 'false')"; else echo "(true, 'true')"; fi ;;
    global.__lgMC.result) python3 -c 'import json, sys
from gi.repository import GLib
print(GLib.Variant("(bs)", (True, json.dumps(open(sys.argv[1]).read()))).print_(False))' "$FAKE/result.json" ;;
    *) echo "(true, '')" ;;
esac
S
printf '#!/bin/sh\necho "sleep $1" >> "$FAKE/calls"\n[ -n "$STOP" ] && [ "$1" -gt 1 ] && kill -$STOP $PPID\nexec /bin/sleep 0.05\n' > "$T/shim/sleep"
chmod 755 "$T"/shim/*
run() { rm -f "$T/calls" "$T/n"; FAKE=$T PATH="$T/shim:$PATH" bash "$REPO/scripts/checks/motion-cost.sh" 2>&1; }

out=$(run); code=$?
echo "$out"
check "it ends well" [ $code = 0 ]
check "it sleeps through the run before it asks" [ "$(sed -n 2p "$T/calls")" = "sleep 34" ]
check "asked again after (true, 'false')" [ "$(grep -c '^global.__lgMC.done' "$T/calls")" = 2 ]
for name in 'idle \(nothing moving\)' 'idle, bare desktop' 'dock comes up' 'glide at 900 px/s' 'leave upwards' 'a notification leaves' 'window closes'; do
    check "a row for $name" grep -Eq "^$name +[0-9.-]+ +[0-9-]+ " <<< "$out"
done
check "collections below the table" grep -q "^garbage collections: 2, longest 31.5 ms" <<< "$out"
check "the share of each glide" [ "$(grep -c 'the biggest icon was the one under the pointer in [0-9]* %' <<< "$out")" = 3 ]
check "nothing to abort is still asked for" grep -q abort "$T/calls"

cp "$T/result.json" "$T/whole.json"
echo '{"rows": [], "gc": null, "error": "Error: can'"'"'t move"}' > "$T/result.json"
out=$(run); code=$?
check "an error with a quote in it comes through" grep -q "error: Error: can't move" <<< "$out"
check "and fails" [ $code != 0 ]
check "no notes: not recorded" grep -q "garbage collections: not recorded" <<< "$out"
echo '{"rows": [{"name": "still", "frames": 2, "fps": null, "late": 0, "worst": null, "paint50": 4, "paint95": 4, "glide": false, "share": null, "note": ""}], "gc": null, "error": null}' > "$T/result.json"
check "no movement: late is not 0 but unknown" grep -Eq "^still +- +- +- " <<< "$(run)"
cp "$T/whole.json" "$T/result.json"

for sig in INT TERM; do
    rm -f "$T/calls"
    # a shell started in the background ignores INT; setsid and env give the script a normal one
    out=$(STOP=$sig FAKE=$T PATH="$T/shim:$PATH" env --default-signal=INT bash "$REPO/scripts/checks/motion-cost.sh" 2>&1); code=$?
    check "$sig: the run is aborted" grep -q 'global.__lgMC.abort()' "$T/calls"
    check "$sig: and it stops there" [ "$code" != 0 ]
    check "$sig: no result asked for" [ "$(grep -c result "$T/calls")" = 0 ]
done

out=$(DEAD=1 run); code=$?
check "no Cinnamon: said" grep -q "it did not start" <<< "$out"
check "no Cinnamon: fails" [ $code != 0 ]
check "no Cinnamon: what gdbus said" grep -q "it did not start: Error: no such name" <<< "$out"
out=$(REFUSE=1 run); code=$?
check "refused: Cinnamon's answer is shown" grep -qF "it did not start: (false, 'SyntaxError: no')" <<< "$out"
check "refused: fails" [ $code != 0 ]
out=$(NOT_YET=99 run); code=$?
check "never done: said" grep -q "it did not finish" <<< "$out"
check "never done: aborted" grep -q 'abort()' "$T/calls"
echo "$PASS passed, $FAIL failed"
[ $FAIL = 0 ]
