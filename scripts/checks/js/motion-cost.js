// What does a person see move, and how smoothly? One scripted round on an empty workspace: the dock comes
// up, glides and leaves, a notification comes and goes, a test window opens, grows and closes. Every
// painted frame of each action is timed. Nothing is asked of Cinnamon from outside while a row is
// recorded. Uses only what stock Cinnamon has, so it also measures an older installed version.
// Result in global.__lgMC (JSON in .result) when .done. Run it with scripts/checks/motion-cost.sh.
(function () {
    const { Clutter, Gio, GLib } = imports.gi;
    const AM = imports.ui.appletManager;
    const NOTE = 'Motion test';                 // names the notification and the window titles
    // a plain GTK window, told what to do on its stdin; it dies with the pipe, so none is ever left over
    const CHILD = `
import os, gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib
GLib.set_prgname('motion-test')
windows = {}
def make(name):
    w = windows[name] = Gtk.Window(title='Motion test ' + name)
    w.set_default_size(700, 450)
    w.show_all()
    return w
def do(word):
    if word == 'cover': make('cover').maximize()
    elif word == 'open': make('window')
    elif word in ('close', 'uncover'):
        w = windows.pop('window' if word == 'close' else 'cover', None)
        if w: w.destroy()
    elif 'window' in windows:
        getattr(windows['window'], word)()
buf = b''
def read(fd, condition):
    global buf
    data = os.read(fd, 4096)
    if not data:
        Gtk.main_quit()
        return False
    *lines, buf = (buf + data).split(b'\\n')
    for line in lines: do(line.decode())
    return True
GLib.io_add_watch(0, GLib.IO_IN | GLib.IO_HUP, read)
Gtk.main()
`;
    const now = () => GLib.get_monotonic_time() / 1000;
    const ours = n => !!n && !!n.source && n.source.title === NOTE;
    // the helper's prgname as well: a file of the owner's may well be called "Motion test results"
    const helpers = w => w.get_wm_class_instance() === 'motion-test' && String(w.get_title()).startsWith(NOTE + ' ');
    // banners and windows of this test, whoever made them: also those of an aborted earlier run
    const sweep = () => {
        const tray = Main.messageTray, daemon = Main.notificationDaemon;
        const found = new Set([tray._notification, ...tray._notificationQueue].filter(ours));
        ((daemon && daemon._sources) || []).filter(s => s.title === NOTE)
            .forEach(s => (s.notifications || []).forEach(n => found.add(n)));
        found.forEach(n => { try { n.destroy(); } catch (e) {} });
        global.get_window_actors().map(a => a.meta_window).filter(helpers)
            .forEach(w => { try { w.delete(global.get_current_time()); } catch (e) {} });
    };
    if (global.__lgMC && !global.__lgMC.done) global.__lgMC.abort();
    sweep();
    const st = global.__lgMC = { done: false, result: null, abort: () => {} };

    const rows = [], timers = new Set(), ids = [];
    const later = (ms, fn) => {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            timers.delete(id);
            try { fn(); } catch (e) { finish(e); }
            return GLib.SOURCE_REMOVE;
        });
        timers.add(id);
    };
    let mouse = null, home = null, homeSpace = null, homeFocus = null, space = null, child = null;
    let seg = null, watch = null, mover = 0, begun = 0, centres = [], bannerNote = null, notice = null;
    // The collector's own notes, where the installed version keeps them. It makes them at its first use,
    // which may well be in the middle of this run, and starts again at 0 when it is reloaded.
    const gcSeen = () => (global.lgGC && typeof global.lgGC.count === 'number' ? global.lgGC : null);
    let gcKept = !!gcSeen(), gcLast = gcKept ? gcSeen().count : 0, gcCount = 0, gcLongest = 0;
    const gcLook = () => {
        const gc = gcSeen();
        if (!gc) return;
        gcKept = true;
        if (gc.count === gcLast) return;
        const more = gc.count > gcLast ? gc.count - gcLast : gc.count;
        gcLast = gc.count;
        gcCount += more;
        if (more) gcLongest = Math.max(gcLongest, gc.lastMs || 0);
    };

    const move = (x, y) => mouse.notify_absolute_motion(GLib.get_monotonic_time(), x, y);
    const stopMoving = () => { if (mover) GLib.source_remove(mover); mover = 0; };
    // 125 Hz like a mouse; the place comes from the clock, so a late tick does not slow the pointer
    const slide = (ms, at) => {
        stopMoving();
        const t0 = now();
        mover = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            try {
                const t = Math.min(ms, now() - t0);
                move(...at(t));
                if (t < ms) return GLib.SOURCE_CONTINUE;
            } catch (e) { mover = 0; finish(e); return GLib.SOURCE_REMOVE; }
            mover = 0;
            return GLib.SOURCE_REMOVE;
        });
    };
    const glideTo = (x, y, ms) => {
        const [fx, fy] = global.get_pointer();
        slide(ms, t => [fx + (x - fx) * t / ms, fy + (y - fy) * t / ms]);
    };

    // ---- rows: each is timed in one or more stretches; gaps are only counted inside a stretch ----
    // whole: something must move all the time. Else pose says how the thing the row is about stands, and
    // only its movement counts.
    const row = (name, whole, pose = null) => {
        const r = { name, whole, pose, parts: [], note: '', hits: 0, seen: 0, glide: false };
        rows.push(r);
        return r;
    };
    // first: started by the frame in which something shows, so that frame counts as movement
    const start = (r, first) => {
        end();
        seg = { r, t0: now(), t1: 0, starts: [], ends: [], poses: [], from: r.pose && !first ? r.pose() : null };
    };
    const end = () => {
        if (!seg) return;
        seg.t1 = now();
        seg.r.parts.push(seg);
        seg = null;
    };
    const record = (r, ms, first) => { start(r, first); later(ms, end); };
    // begin with the frame in which something first shows
    const recordWhen = (r, ms, cond) => { watch = { r, ms, cond }; };

    const dockPanel = () => Main.panelManager.panels.find(p => p && p.panelPosition === 1);
    const list = () => AM.getRunningInstancesForUuid('grouped-window-list@cinnamon.org').find(a => a.panel === dockPanel());
    const groups = () => (list() && list().getCurrentWorkspace() ? list().getCurrentWorkspace().appGroups : []);
    const W = global.screen_width, H = global.screen_height;
    const shown = () => { const a = dockPanel().actor; return a.visible && a.opacity > 0 && a.scale_x > 0.01; };
    const up = () => { const a = dockPanel().actor; return shown() && a.opacity === 255 && a.y < H - a.height / 2; };
    const dockY = () => Math.round(dockPanel().actor.y + dockPanel().actor.height / 2);
    // where each icon rests: its place in the layout, which the swell does not move
    const readCentres = () => {
        centres = groups().map(g => g.actor).filter(a => a.visible).map(a => {
            const [px] = a.get_parent().get_transformed_position();
            return { actor: a, x: px + a.x + a.width / 2, half: a.width / 2 };
        }).sort((p, q) => p.x - q.x);
    };
    // was the biggest icon the one under the pointer, in the frame just painted?
    const judge = r => {
        if (!centres.length) return;
        const [px] = global.get_pointer();
        const under = centres.reduce((a, b) => (Math.abs(b.x - px) < Math.abs(a.x - px) ? b : a));
        const biggest = Math.max(...centres.map(c => c.actor.scale_x));
        r.seen++;
        if (biggest > 1.02 && under.actor.scale_x >= biggest - 0.01) r.hits++;
    };

    const testActor = name => global.get_window_actors()
        .find(a => helpers(a.meta_window) && a.meta_window.get_title() === NOTE + ' ' + name);
    const testWindow = name => { const a = testActor(name); return a ? a.meta_window : null; };

    // ---- poses: what must differ from one frame to the next for it to count as movement ----
    const dockPose = () => {
        const p = dockPanel().actor;
        return [p.y, p.translation_y, p.opacity, p.scale_x,
            ...groups().map(g => `${g.actor.scale_x} ${g.actor.translation_x}`)].join();
    };
    const bannerPose = () => {
        const b = Main.messageTray._notificationBin;
        return [b.visible, b.opacity, b.x, b.y, b.translation_x, b.translation_y, b.scale_x, b.scale_y].join();
    };
    // the actor is kept: a closing window is no longer found by its name while it fades
    const windowPose = () => {
        let kept = null;
        return () => {
            if (!kept) {
                kept = testActor('window') || null;
                if (kept) kept.connect('destroy', () => { kept = 'gone'; });
            }
            if (!kept || kept === 'gone') return String(kept);
            const a = kept;
            return [a.visible, a.opacity, a.x, a.y, a.width, a.height, a.translation_x, a.translation_y,
                a.scale_x, a.scale_y, a.get_clip()].join();
        };
    };
    const focus = name => {
        const w = testWindow(name);
        if (w && global.display.focus_window !== w) w.activate(global.get_current_time());
        return w;
    };
    const tell = word => {
        if (child) child.get_stdin_pipe().write_all(imports.byteArray.fromString(word + '\n'), null);
    };

    const stats = r => {
        const at = (sorted, q) => (sorted.length ? +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))].toFixed(1) : null);
        const gaps = [], paint = [];
        let frames = 0, time = 0;
        for (const p of r.parts) {
            const n = p.starts.length;
            const moved = p.poses.map((pose, k) => pose !== (k ? p.poses[k - 1] : p.from));
            p.starts.forEach((s, k) => {
                paint.push(p.ends[k] - s);
                // movement before the gap and after it: else it is a rest, or a redraw of something else
                if (!k || !(r.whole || (moved[k - 1] && moved[k]))) return;
                const gap = s - p.starts[k - 1];
                gaps.push(gap);
                if (!r.whole) { frames++; time += gap; }
            });
            // over the whole stretch where something must move all the time, else while it moved
            if (r.whole) { frames += n; time += p.t1 - p.t0; }
        }
        gaps.sort((a, b) => a - b);
        paint.sort((a, b) => a - b);
        return {
            name: r.name, frames: paint.length, fps: time > 0 ? +(frames / time * 1000).toFixed(1) : null,
            late: gaps.filter(g => g > 25).length, worst: at(gaps, 1), paint50: at(paint, 0.5), paint95: at(paint, 0.95),
            glide: r.glide, share: r.seen ? Math.round(r.hits / r.seen * 100) : null, note: r.note,
        };
    };

    // ---- the end, however it comes: everything goes back ----
    const finish = error => {
        if (st.done) return;
        st.done = true;
        const quietly = fn => { try { fn(); } catch (e) { global.logError('motion-cost cleanup: ' + e); } };
        quietly(() => { gcLook(); end(); });
        watch = null;
        quietly(stopMoving);
        timers.forEach(id => GLib.source_remove(id));
        timers.clear();
        ids.forEach(id => global.stage.disconnect(id));
        quietly(sweep);
        // a banner still on its way would come after the sweep above
        quietly(() => {
            if (!notice || bannerNote) return;
            notice.force_exit();
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 300, () => { quietly(sweep); return GLib.SOURCE_REMOVE; });
        });
        quietly(() => { if (child) { child.get_stdin_pipe().close(null); child.force_exit(); } });
        quietly(() => { if (mouse) move(home[0], home[1]); });
        quietly(() => {
            if (!space) return;
            const t = global.get_current_time();
            homeSpace.activate(t);
            global.workspace_manager.remove_workspace(space, t);
            if (homeFocus) homeFocus.activate(t);
        });
        quietly(() => {
            st.result = JSON.stringify({
                rows: rows.map(stats), error: error ? String(error) : null,
                gc: gcKept ? { count: gcCount, longest: +gcLongest.toFixed(1) } : null,
            });
        });
        // st stays in global until the next run: it must not keep the icons and the recordings alive. The
        // abort that is left is made outside this scope, or it would hold on to all of it.
        st.abort = Function.prototype;
        rows.length = 0;
        centres = [];
    };
    st.abort = () => finish('stopped before the end');

    // ---- the round: [milliseconds until the next step, what to do] ----
    const steps = [];
    const step = (ms, fn) => steps.push([ms, fn]);
    const after = (ms, fn) => later(ms, fn);

    step(900, () => {
        const t = global.get_current_time(), manager = global.workspace_manager;
        homeSpace = manager.get_active_workspace();
        homeFocus = global.display.focus_window;
        move(W / 2, H * 0.45);
        space = manager.append_new_workspace(false, t);
        space.activate(t);
        child = Gio.Subprocess.new(['python3', '-c', CHILD], Gio.SubprocessFlags.STDIN_PIPE);
        tell('cover');                      // a maximised window: the dock hides, as over any work
    });
    step(3700, () => focus('cover'));       // the hide delay and the sinking

    let idle, rise;
    step(1500, () => {
        idle = row('idle (nothing moving)', true);
        if (!testWindow('cover')) idle.note = 'the test window did not open';
        record(idle, 1500);
    });
    step(1300, () => {
        rise = row('dock comes up', false, dockPose);
        if (shown()) rise.note = 'the dock had not hidden';
        record(rise, 1200);
        move(W / 2, H - 2);
        after(16, () => move(W / 2, H - 1));
    });
    step(0, () => {
        readCentres();
        if (!up()) rise.note = 'the dock did not come up';
        else if (centres.length < 2) rise.note = 'no icons found';
    });

    const usable = () => up() && centres.length > 1;
    for (const speed of [250, 500, 900]) {
        step(500, () => { if (usable()) glideTo(centres[0].x, dockY(), 300); });
        step(2450, () => {
            const r = row(`glide at ${speed} px/s`, true);
            r.glide = true;
            if (!usable()) { r.note = 'no dock to glide on'; return; }
            const first = centres[0].x, reach = centres[centres.length - 1].x - first, y = dockY();
            slide(2400, t => {
                const d = (speed * t / 1000) % (2 * reach);
                return [first + (d > reach ? 2 * reach - d : d), y];
            });
            record(r, 2400);
        });
    }

    let rest;
    step(500, () => { rest = row('rest on icons, 3 times', false, dockPose); if (usable()) glideTo(centres[0].x, dockY(), 300); });
    for (let i = 1; i <= 3; i++) {
        step(560, () => {
            if (!usable()) { rest.note = 'no dock to rest on'; return; }
            const icon = centres[Math.min(centres.length - 1, Math.round(i * (centres.length - 1) / 4))];
            record(rest, 550);
            glideTo(icon.x, dockY(), 150);
        });
    }

    let leave;
    step(600, () => {
        leave = row('leave upwards', false, dockPose);
        record(leave, 550);
        glideTo(W / 2, H * 0.45, 200);
    });
    step(3400, () => {
        const y = dockPanel().actor.y;
        recordWhen(leave, 900, () => {
            const a = dockPanel().actor;
            return !shown() || a.opacity < 255 || a.scale_x < 0.999 || Math.abs(a.y - y) > 0.5;
        });
    });
    step(1200, () => {
        if (watch || shown()) leave.note = 'the dock did not sink in time';
        watch = null;
        tell('uncover');
    });
    // the rows below run here, where cards, eyes and wallpaper may move on their own
    step(1500, () => record(row('idle, bare desktop', true), 1200));

    let arrive, depart;
    step(2000, () => {
        arrive = row('a notification arrives', false, bannerPose);
        const tray = Main.messageTray;
        recordWhen(arrive, 1000, () => {
            if (!ours(tray._notification) || !tray._notificationBin.visible) return false;
            bannerNote = tray._notification;
            return true;
        });
        notice = Gio.Subprocess.new(['notify-send', '-a', NOTE, NOTE, 'A banner, to see how it comes and goes.'],
            Gio.SubprocessFlags.NONE);
    });
    step(1000, () => {
        depart = row('a notification leaves', false, bannerPose);
        watch = null;
        const tray = Main.messageTray;
        if (!bannerNote || tray._notification !== bannerNote) {
            if (!bannerNote) arrive.note = 'no banner appeared';
            depart.note = 'no banner to dismiss';
            return;
        }
        record(depart, 800);
        // as if its time were up, so that it leaves the way it always does
        tray._updateNotificationTimeout(0);
        tray._updateState();
    });
    step(100, () => sweep());               // gone from the notification list too

    const windowStep = (name, word, ms) => step(ms, () => {
        const r = row(name, false, windowPose());
        if (word !== 'open' && !focus('window')) { r.note = 'no test window'; return; }
        record(r, ms - 50);
        tell(word);
    });
    windowStep('window opens', 'open', 1000);
    windowStep('window maximises', 'maximize', 900);
    windowStep('window goes back', 'unmaximize', 900);
    windowStep('window goes full screen', 'fullscreen', 900);
    windowStep('window comes back', 'unfullscreen', 900);
    windowStep('window closes', 'close', 800);

    const run = i => {
        if (i >= steps.length) { finish(null); return; }
        const [ms, fn] = steps[i];
        gcLook();
        fn();
        later(ms, () => run(i + 1));
    };

    const total = steps.reduce((sum, s) => sum + s[0], 0);
    try {
        const seat = Clutter.get_default_backend().get_default_seat();
        mouse = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        home = global.get_pointer();
        ids.push(global.stage.connect('before-paint', () => {
            begun = now();
            if (watch && watch.cond()) {
                const { r, ms } = watch;
                watch = null;
                record(r, ms, true);
            }
        }));
        ids.push(global.stage.connect('after-paint', () => {
            gcLook();
            if (!seg) return;
            seg.starts.push(begun);
            seg.ends.push(now());
            if (seg.r.pose) seg.poses.push(seg.r.pose());
            if (seg.r.glide) judge(seg.r);
        }));
        later(total + 5000, () => finish('it took too long'));      // nothing stays behind a stuck step
        run(0);
    } catch (e) { finish(e); }
    return 'started ' + Math.ceil(total / 1000);
})();
