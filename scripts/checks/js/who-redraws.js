// Which actors ask for the frames, and how much of the screen is drawn for them? Started and read by
// scripts/checks/who-redraws.sh through org.Cinnamon.Eval; global.lgWho.stop() returns the table.
(() => {
    if (global.lgWho) global.lgWho.stop();
    const started = imports.gi.GLib.get_monotonic_time();
    const who = global.lgWho = { frames: 0, moved: 0, alone: new Map(), seen: new Map(), now: new Set(), at: global.get_pointer().slice(0, 2).join() };
    const own = a => {
        const d = a._delegate, name = a.name || a.style_class || '';
        const more = a._blurCinnamonName ? 'glass of ' + a._blurCinnamonName
            : d && d.metadata && d.metadata.uuid ? d.metadata.uuid + (d.kind ? ' ' + d.kind : '')
            : a.meta_window ? 'window ' + a.meta_window.get_wm_class() : '';
        return (a.constructor && a.constructor.name || 'Actor') + (name ? '#' + name : '') + (more ? ' (' + more + ')' : '');
    };
    const describe = actor => {
        const path = [];
        for (let a = actor; a && a !== global.stage && path.length < 7; a = a.get_parent()) path.push(own(a));
        return path.length ? path.join(' < ') : 'the stage itself';
    };
    // lies over the whole stage, shows nothing, and is told in every frame which part is being drawn
    const { Clutter, GObject, GLib } = imports.gi;
    const Probe = GObject.registerClass({ GTypeName: 'LgRedrawProbe' + GLib.random_int() }, class extends Clutter.Actor {
        vfunc_paint(context) {
            const clip = context.get_redraw_clip();
            let part = 1;
            if (clip) {
                part = 0;
                for (let i = 0; i < clip.numRectangles(); i++) {
                    const r = clip.getRectangle(i);
                    part += r.width * r.height / (global.stage.width * global.stage.height);
                }
            }
            who.area = (who.area || 0) + Math.min(1, part);
            who.areas = (who.areas || 0) + 1;
        }
    });
    who.probe = new Probe({ width: global.stage.width, height: global.stage.height, reactive: false });
    global.stage.add_child(who.probe);
    const names = new WeakMap();
    who.redraw = global.stage.connect('queue-redraw', (stage, origin) => {
        if (!origin) return;
        let name = names.get(origin);
        if (!name) names.set(origin, name = describe(origin));
        who.now.add(name);
    });
    who.paint = global.stage.connect('after-paint', () => {
        who.frames++;
        const at = global.get_pointer().slice(0, 2).join();
        if (at !== who.at) { who.moved++; who.at = at; }
        for (const name of who.now) who.seen.set(name, (who.seen.get(name) || 0) + 1);
        if (who.now.size === 1) { const [only] = who.now; who.alone.set(only, (who.alone.get(only) || 0) + 1); }
        who.now.clear();
    });
    who.stop = () => {
        global.stage.disconnect(who.redraw);
        global.stage.disconnect(who.paint);
        who.probe.destroy();
        if (who.round) { GLib.source_remove(who.round); who.move(...who.home); }
        delete global.lgWho;
        const seconds = (imports.gi.GLib.get_monotonic_time() - started) / 1e6;
        const rows = [...who.seen].sort((a, b) => b[1] - a[1]).slice(0, 14)
            .map(([name, n]) => `${(n / seconds).toFixed(1).padStart(6)}/s ${String(((who.alone.get(name) || 0) / seconds).toFixed(1)).padStart(6)} alone  ${name}`);
        return [`${(who.frames / seconds).toFixed(1)} frames/s, the pointer moved in ${who.moved} of ${who.frames} frames, it is at ${who.at}`,
            who.areas ? `${(100 * who.area / who.areas).toFixed(0)} % of the screen is drawn per frame` : 'the drawn area is unknown', ...rows].join('|');
    };
    // Moves the real pointer in a circle over empty desktop, a round every 3 s, so that two measurements see
    // the same movement. It goes back to where it was.
    who.glide = () => {
        const mouse = Clutter.get_default_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        const { width, height } = global.stage, begun = GLib.get_monotonic_time();
        who.home = global.get_pointer().slice(0, 2);
        who.move = (x, y) => mouse.notify_absolute_motion(GLib.get_monotonic_time(), Math.round(x), Math.round(y));
        who.round = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 8, () => {
            const angle = (GLib.get_monotonic_time() - begun) / 3e6 * 2 * Math.PI;
            who.move(width * 0.5 + height * 0.14 * Math.cos(angle), height * 0.61 + height * 0.14 * Math.sin(angle));
            return GLib.SOURCE_CONTINUE;
        });
        return 'on';
    };
    return 'on';
})()
