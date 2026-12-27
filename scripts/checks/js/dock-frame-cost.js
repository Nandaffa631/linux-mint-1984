// What drops frames while the pointer glides along the dock? The same glide again and again, each time
// with one other thing switched off, on the running desktop. Moves the real pointer, puts everything back.
// Result in global.__lgFC (JSON in .result) after about 23 s. Run it with scripts/checks/dock-frame-cost.sh.
(function () {
    const { Clutter, GLib, St } = imports.gi;
    const AM = imports.ui.appletManager;
    const SPEED = global.__lgFCspeed || 1;                    // the headless try-out runs faster
    const WARM = 500 / SPEED, RUN = 2200 / SPEED;
    const st = global.__lgFC = { done: false, result: null, error: null };
    const now = () => GLib.get_monotonic_time() / 1000;
    const read = path => { try { return imports.byteArray.toString(GLib.file_get_contents(path)[1]); } catch (e) { return ''; } };
    const card = [0, 1, 2].map(n => `/sys/class/drm/card${n}/device`).find(d => read(d + '/gpu_busy_percent'));

    const panel = Main.panelManager.panels.find(p => p && p.panelPosition === 1);
    const top = Main.panelManager.panels.find(p => p && p.panelPosition === 0);
    const list = AM.getRunningInstancesForUuid('grouped-window-list@cinnamon.org').find(a => a.panel === panel);
    const groups = () => (list && list.getCurrentWorkspace() ? list.getCurrentWorkspace().appGroups : []);
    const areas = root => {
        const found = [], walk = (a, d) => { if (a instanceof St.DrawingArea) found.push(a); if (d < 30) a.get_children().forEach(c => walk(c, d + 1)); };
        if (root) walk(root, 0);
        return found.filter(a => a.visible);
    };
    const hide = find => { let gone = []; return { on() { gone = find().filter(a => a && a.visible); gone.forEach(a => a.hide()); }, off() { gone.forEach(a => a.show()); } }; };
    let was = null;
    const parts = {
        menuEye: hide(() => areas(top && top.actor)),
        cardEye: hide(() => areas(Main.deskletContainer.actor)),
        glass: hide(() => [panel.actor._lgViewport]),
        popups: {
            on() {
                was = { click: list.state.settings.onClickThumbs, tips: groups().map(g => g.groupState.tooltip).filter(Boolean) };
                list.state.settings.onClickThumbs = true;
                was.tips.forEach(t => { t.preventShow = true; });
            },
            off() { list.state.settings.onClickThumbs = was.click; was.tips.forEach(t => { t.preventShow = false; }); },
        },
    };
    const variants = [
        ['pointer elsewhere', [], true], ['everything on', []], ['no menu eye', ['menuEye']], ['no card eye', ['cardEye']],
        ['no dock glass', ['glass']], ['no previews, no tooltips', ['popups']], ['none of these', Object.keys(parts)], ['everything on, again', []],
    ];

    const W = global.screen_width, H = global.screen_height;
    const seat = Clutter.get_default_backend().get_default_seat();
    const mouse = seat.create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
    const move = (x, y) => mouse.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
    const home = global.get_pointer();
    let starts = [], ends = [], begun = 0, recording = false;
    const ids = [
        global.stage.connect('before-paint', () => { begun = now(); }),
        global.stage.connect('after-paint', () => { if (recording) { starts.push(begun); ends.push(now()); } }),
    ];
    const ticks = () => { const f = read('/proc/self/stat').replace(/^.*\) /, '').split(' '); return Number(f[11]) + Number(f[12]); };
    const at = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0;
    const out = [];
    let off = [];
    const finish = error => {
        off.forEach(p => { try { p.off(); } catch (e) {} });
        off = [];
        ids.forEach(id => global.stage.disconnect(id));
        move(home[0], home[1]);
        st.error = error ? String(error) : null;
        st.result = JSON.stringify(out);
        st.done = true;
    };
    const next = i => {
        if (i >= variants.length) { finish(null); return; }
        const [name, without, away] = variants[i];
        const y = away ? H * 0.45 : panel.actor.y + panel.actor.height / 2;
        const mid = W / 2, reach = panel.actor.width / 2 - 60;
        off = without.map(k => parts[k]);
        off.forEach(p => p.on());
        starts = []; ends = [];
        const t0 = now();
        let gpu = [], clock = [], cpu0 = 0;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            try {
                const t = now() - t0;
                if (!recording && t >= WARM && t < WARM + RUN) { recording = true; cpu0 = ticks(); }
                move(mid + reach * Math.sin(t * SPEED / 1000 * 1.7), y);             // up to about 500 px/s
                if (recording && card && gpu.length < (t - WARM) / 100) {
                    gpu.push(Number(read(card + '/gpu_busy_percent')));
                    clock.push(Number((read(card + '/pp_dpm_sclk').match(/(\d+)Mhz \*/) || [0, 0])[1]));
                }
                if (t < WARM + RUN) return GLib.SOURCE_CONTINUE;
                recording = false;
                const cpu = ticks() - cpu0, mean = v => v.length ? v.reduce((p, q) => p + q, 0) / v.length : 0;
                const gaps = starts.slice(1).map((s, k) => s - starts[k]).sort((p, q) => p - q);
                const paint = ends.map((e, k) => e - starts[k]).sort((p, q) => p - q);
                out.push({
                    name, fps: +(starts.length / RUN * 1000).toFixed(1), late: gaps.filter(g => g > 25).length,
                    gap95: +at(gaps, 0.95).toFixed(1), worst: +at(gaps, 1).toFixed(1),
                    paint50: +at(paint, 0.5).toFixed(1), paint95: +at(paint, 0.95).toFixed(1),
                    cpu: +(cpu / 100 / (RUN / 1000) * 100).toFixed(0), gpu: Math.round(mean(gpu)), mhz: Math.round(mean(clock)),
                    swell: +Math.max(1, ...groups().map(g => g.actor.scale_x)).toFixed(2),
                });
                off.forEach(p => p.off());
                off = [];
                next(i + 1);
            } catch (e) { recording = false; finish(e); }
            return GLib.SOURCE_REMOVE;
        });
    };
    // bring a hidden dock up first, then keep it by staying on it
    move(W / 2, H - 1);
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 900 / SPEED, () => { next(0); return GLib.SOURCE_REMOVE; });
    return 'started';
})();
