// Glass Wallpaper (liquid-glass-project)
//
// Two jobs.
//  1. Keep the user's picture. Whenever picture-uri changes, "glass-wallpaper adopt" copies the file into
//     ~/.local/share/glass-wallpaper, so it survives restarts, moved files and unplugged drives. A still
//     picture is drawn by Cinnamon itself: this extension then has no actor, no timer and no process.
//  2. Live wallpapers. A child of Muffin's own background actor, so it stays under every window, cloned
//     into every other background actor (the glass of Blur Cinnamon, overview, expo) so the glass
//     refracts the moving picture. It stands still whenever it cannot be seen.
//     Glass blurs its backdrop again on every change, so it clones `back` instead: the same picture,
//     small, and changing only a few times a second.

const { Clutter, Cinnamon, Gio, GLib, Meta } = imports.gi;
const Main = imports.ui.main;
const ByteArray = imports.byteArray;
const Lib = require('./lib');
const Players = require('./players');
const Picker = require('./picker');

const IFACE = `<node><interface name="org.liquidglass.Wallpaper">
  <method name="Pick"/>
  <method name="Reload"/>
  <method name="Status"><arg type="s" direction="out"/></method>
</interface></node>`;

let meta = null;
let ctl = null;

function init(metadata) {
    meta = metadata;
    Players.setDir(metadata.path);
}

function enable() {
    try {
        ctl = new Controller();
        ctl.enable();
    } catch (e) {
        global.logError('glass-wallpaper enable: ' + e + '\n' + e.stack);
        disable();
    }
}

function disable() {
    if (ctl) ctl.disable();
    ctl = null;
    Players.stopTicker();
}

function cliPath() {
    let own = GLib.get_home_dir() + '/.local/bin/glass-wallpaper';
    return GLib.file_test(own, GLib.FileTest.IS_EXECUTABLE) ? own : GLib.find_program_in_path('glass-wallpaper') || own;
}

function readText(path) {
    try {
        return ByteArray.toString(GLib.file_get_contents(path)[1]);
    } catch (e) {
        return '';
    }
}

class Controller {
    constructor() {
        this.dataDir = GLib.get_user_data_dir() + '/glass-wallpaper';
        this.stateFile = GLib.get_user_config_dir() + '/glass-wallpaper/state.json';
        this.libraryFile = this.dataDir + '/library.json';
        this.gamingFile = GLib.get_user_state_dir() + '/glass-profile/saved';
        this.background = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.background' });
        this.slideshow = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.background.slideshow' });
        this.theme = new Gio.Settings({ schema_id: 'org.cinnamon.theme' });
        this.iface = new Gio.Settings({ schema_id: 'org.cinnamon.desktop.interface' });
        this.state = { kind: 'static', paused: false };
        this.wall = null;               // only exists while something of ours is on the desktop
        this.back = null;               // the wall as the glass sees it, see above; never painted itself
        this.layer = null;              // {show, holder, player}: what is on top of the wall
        this.clones = new Map();        // background actor -> its clone of the wall, or of the back
        this.locked = false;
        this.pauseWhy = null;
        this.error = null;
        this.picker = null;
        this._jobs = [];                // "set" commands, oldest first; [0] is running
        this._sigs = [];
        this._monitors = [];
        this._timers = {};
        this._bus = 0;
        this._dbus = null;
        this.disabled = false;          // set for good: late callbacks must not build anything again
    }

    // ---- life cycle ----------------------------------------------------------------------------------------------
    enable() {
        this._hook();
        let on = (obj, sig, fn) => this._sigs.push([obj, obj.connect(sig, fn)]);
        let changed = () => this._queueUpdate();
        for (let s of ['map', 'destroy', 'minimize', 'unminimize', 'size-changed', 'switch-workspace'])
            on(global.window_manager, s, changed);
        on(global.display, 'in-fullscreen-changed', changed);
        on(global.display, 'notify::focus-window', changed);
        on(global.display, 'grab-op-end', changed);              // a window was moved or tiled
        on(global.workspace_manager, 'showing-desktop-changed', changed);
        on(Main.layoutManager, 'monitors-changed', () => { this._removeWall(); this.load(); });
        on(this.background, 'changed::picture-uri', () => this._checkPicture());
        on(this.slideshow, 'changed::slideshow-enabled', () => this._checkPicture());
        on(this.theme, 'changed::name', () => this._toneChanged());
        on(this.iface, 'changed::enable-animations', changed);

        for (let f of [this.stateFile, this.gamingFile, this.libraryFile])
            GLib.mkdir_with_parents(GLib.path_get_dirname(f), 0o755);
        this._watch(this.stateFile, () => this.load());
        this._watch(this.gamingFile, changed);
        this._watch(this.libraryFile, () => { if (this.picker) this.picker.refresh(); });

        this._bus = Gio.DBus.session.signal_subscribe('org.cinnamon.ScreenSaver', 'org.cinnamon.ScreenSaver',
            'ActiveChanged', '/org/cinnamon/ScreenSaver', null, Gio.DBusSignalFlags.NONE,
            (c, sender, path, iface, name, value) => { this.locked = value.deep_unpack()[0]; this._queueUpdate(); });

        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, {
            Pick: () => this.pick(),
            Reload: () => this.load(),
            Status: () => JSON.stringify(this.status()),
        });
        this._dbus.export(Gio.DBus.session, '/org/liquidglass/Wallpaper');

        this.load();
        this._checkPicture();           // the login guard: a missing file is replaced by our copy
    }

    disable() {
        this.disabled = true;
        this._jobs = [];
        if (this.picker) this.picker.destroy();
        this.picker = null;
        if (Meta.X11BackgroundActor.new_for_display === this._wrapper)
            Meta.X11BackgroundActor.new_for_display = this._original;
        this._sigs.forEach(([o, id]) => o.disconnect(id));
        this._sigs = [];
        this._monitors.forEach(m => m.cancel());
        this._monitors = [];
        if (this._bus) Gio.DBus.session.signal_unsubscribe(this._bus);
        this._bus = 0;
        if (this._dbus) this._dbus.unexport();
        this._dbus = null;
        Object.keys(this._timers).forEach(k => this._cancel(k));
        this._removeWall();
    }

    _watch(path, fn) {
        let m = Gio.File.new_for_path(path).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        m.connect('changed', (mon, file, other, event) => {
            if (event !== Gio.FileMonitorEvent.ATTRIBUTE_CHANGED && event !== Gio.FileMonitorEvent.CHANGED) fn();
        });
        this._monitors.push(m);
    }

    // one-shot timers by name, so none is ever left behind
    _after(name, ms, fn) {
        this._cancel(name);
        this._timers[name] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            delete this._timers[name];
            try { fn(); } catch (e) { global.logError('glass-wallpaper ' + name + ': ' + e + '\n' + e.stack); }
            return GLib.SOURCE_REMOVE;
        });
    }
    _cancel(name) {
        if (this._timers[name]) GLib.source_remove(this._timers[name]);
        delete this._timers[name];
    }

    // ---- the command line does every change ----------------------------------------------------------------------
    run(args, done) {
        try {
            let p = Gio.Subprocess.new([cliPath()].concat(args),
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            p.communicate_utf8_async(null, null, (proc, res) => {
                let out = '', err = '';
                try { [, out, err] = proc.communicate_utf8_finish(res); } catch (e) {}
                if (!proc.get_successful()) global.logError(`glass-wallpaper ${args[0]}: ${err || out}`);
                if (done) done(proc.get_successful(), (err || out || '').trim());
            });
        } catch (e) {
            global.logError('glass-wallpaper: ' + e);
            if (done) done(false, e.message);
        }
    }

    _checkPicture() {
        let uri = this.background.get_string('picture-uri');
        let path = uri.startsWith('file:') ? Gio.File.new_for_uri(uri).get_path() : uri;
        let action = Lib.pictureAction({
            uri, state: Lib.parseState(readText(this.stateFile)),
            slideshow: this.slideshow.get_boolean('slideshow-enabled'),
            libPrefix: GLib.filename_to_uri(this.dataDir + '/', null),
            exists: GLib.file_test(path || '', GLib.FileTest.EXISTS),
        });
        if (action === 'adopt') this.run(['adopt']);
    }

    _toneChanged() {
        if (this.layer && this.layer.player)
            this.layer.player.setDay(this.tone() === 'day' ? 1 : 0);
        if (this.state.kind !== 'static') this.run(['tone']);
    }

    tone() {
        return Lib.toneFor(this.theme.get_string('name'));
    }

    // ---- what is on the desktop ------------------------------------------------------------------------------------
    get screenW() { return global.screen_width; }
    get screenH() { return global.screen_height; }

    load() {
        // While a choice is on its way the saved state is older than the screen; _next() calls again.
        if (this.disabled || this._jobs.length) return;
        this.state = Lib.parseState(readText(this.stateFile));
        if (this.state.kind === 'static') {
            // csd-background repaints the root window meanwhile; then our layer fades away over it
            if (this.layer) this._after('release', this.layer.show.kind === 'still' ? 1200 : 450, () => this._release());
        } else if (!this.layer || !Lib.sameShow(this.layer.show, this.state)) {
            this.show(this.state);
        } else {
            this._cancel('release');
        }
        this._update();
    }

    // Cross-fade to `show`: {kind: 'shader', id} | {kind: 'frames', id, frames, ...} | {kind: 'still', path}
    show(show) {
        this._cancel('release');
        this._cancel('free');
        this.error = null;
        let wall = this._ensureWall();
        let holder = new Clutter.Actor({ width: this.screenW, height: this.screenH, opacity: 0 });
        wall.add_child(holder);
        // a scene draws its own small copy for the glass; anything else is simply cloned
        let small = { width: this.back.width, height: this.back.height, opacity: 0 };
        let behind = show.kind === 'shader' ? new Clutter.Actor(small)
            : new Clutter.Clone(Object.assign({ source: holder }, small));
        this.back.add_child(behind);
        let layer = { show: Object.assign({}, show), holder, player: null };
        let below = this.layer;
        this.layer = layer;
        let dropBelow = (parent, child) => {
            let all = parent.get_children();
            all.slice(0, all.indexOf(child)).forEach(c => c.destroy());
        };
        let fade = () => {
            let mode = Clutter.AnimationMode.EASE_IN_OUT_QUAD;
            behind.ease({ opacity: 255, duration: Lib.FADE_MS, mode });
            holder.ease({
                opacity: 255, duration: Lib.FADE_MS, mode,
                onComplete: () => {
                    if (this.wall !== wall) return;
                    behind.remove_all_transitions();
                    behind.opacity = 255;
                    dropBelow(this.back, behind);           // the clones go before what they show
                    dropBelow(wall, holder);
                },
            });
        };
        try {
            let size = { width: this.screenW, height: this.screenH };
            if (show.kind === 'shader') {
                layer.player = new Players.ShaderPlayer(holder, show.id, Object.assign({
                    screenW: this.screenW, screenH: this.screenH, day: this.tone() === 'day' ? 1 : 0, behind,
                }, size));
                fade();
            } else if (show.kind === 'frames') {
                layer.player = new Players.FramePlayer(holder, show, Object.assign({
                    onError: msg => { this.error = msg; },       // null: it is decoding again
                }, size));
                fade();
            } else {
                Players.stillActor(holder, show.path, this.screenW, this.screenH, fade);
            }
        } catch (e) {
            this.error = String(e);
            global.logError('glass-wallpaper: ' + e + '\n' + e.stack);
        }
        if (below && below.player) {        // the covered one stops at once; its last picture fades out
            below.player.pause();
            below.player.free();
        }
        this._update();
    }

    _release() {
        let wall = this.wall;
        if (!wall) return;
        let player = this.layer && this.layer.player;
        if (player) {
            player.pause();
            player.free();          // nothing will ask for its frames again
        }
        this.layer = null;
        // a clone ignores the opacity of what it shows, so the glass needs its own fade
        this.back.get_children().forEach(c => c.ease({
            opacity: 0, duration: Lib.FADE_MS, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
        }));
        wall.ease({
            opacity: 0, duration: Lib.FADE_MS, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
            onComplete: () => { if (this.wall === wall && !this.layer) this._removeWall(); },
        });
    }

    _ensureWall() {
        if (this.wall) {
            this.wall.remove_all_transitions();
            this.wall.opacity = 255;
            return this.wall;
        }
        this.wall = new Clutter.Actor({ width: this.screenW, height: this.screenH, reactive: false, clip_to_allocation: true });
        this.back = new Clutter.Actor({
            width: Math.ceil(this.screenW / Lib.GLASS_SCALE), height: Math.ceil(this.screenH / Lib.GLASS_SCALE),
            reactive: false, clip_to_allocation: true, opacity: 0,
        });
        global.background_actor.add_child(this.back);
        global.background_actor.add_child(this.wall);
        this._walk(global.stage, 0);
        return this.wall;
    }

    _removeWall() {
        this._cancel('release');
        this._cancel('free');
        this._cancel('sort');
        for (let [bg, clone] of [...this.clones]) {
            this.clones.delete(bg);
            clone.destroy();
        }
        if (this.layer && this.layer.player) this.layer.player.destroy();
        this.layer = null;
        if (this.back) this.back.destroy();
        this.back = null;
        if (this.wall) this.wall.destroy();
        this.wall = null;
    }

    // ---- the same picture behind the glass ------------------------------------------------------------------------
    _hook() {
        let self = this;
        this._original = Meta.X11BackgroundActor.new_for_display;
        this._wrapper = function (display) {
            let bg = self._original.call(Meta.X11BackgroundActor, display);
            try { self._attach(bg); } catch (e) { global.logError(e); }
            return bg;
        };
        Meta.X11BackgroundActor.new_for_display = this._wrapper;
    }

    _attach(bg) {
        if (!this.wall || this.clones.has(bg) || bg === global.background_actor) return;
        // a clone stretches what it shows to its own size, so the small back fills the screen again
        let clone = new Clutter.Clone({
            source: this._sourceFor(bg), reactive: false, width: this.screenW, height: this.screenH,
        });
        if (bg._blurCinnamonGroup) bg.insert_child_below(clone, bg._blurCinnamonGroup);
        else bg.add_child(clone);
        this.clones.set(bg, clone);
        clone.connect('destroy', () => { if (this.clones.get(bg) === clone) this.clones.delete(bg); });
        // Blur Cinnamon marks its backgrounds only after making them: look again in a moment
        if (!bg._blurCinnamonGroup) this._after('sort', 0, () => this._sort());
    }

    // overview and expo show the wallpaper as it is; glass blurs it, and gets the calmer copy
    _sourceFor(bg) { return bg._blurCinnamonGroup ? this.back : this.wall; }
    _sort() {
        for (let [bg, clone] of this.clones) {
            let source = this._sourceFor(bg);
            if (clone.get_source() !== source) clone.set_source(source);
        }
    }

    _walk(actor, depth) {
        if (actor instanceof Meta.X11BackgroundActor) this._attach(actor);
        if (depth < 40) actor.get_children().forEach(c => this._walk(c, depth + 1));
    }

    // ---- standing still when it cannot be seen --------------------------------------------------------------------
    _covered() {
        let ws = global.workspace_manager.get_active_workspace();
        let windows = [];
        for (let a of global.get_window_actors()) {
            let w = a.get_meta_window();
            // hidden ones do not count, also not those that "show desktop" put away
            if (!w || w.minimized || !w.located_on_workspace(ws) || !w.showing_on_its_workspace()) continue;
            let t = w.get_window_type();
            if (t === Meta.WindowType.DESKTOP || t === Meta.WindowType.DOCK) continue;
            let r = w.get_frame_rect();
            windows.push({
                x: r.x, y: r.y, width: r.width, height: r.height, monitor: w.get_monitor(),
                fullscreen: w.is_fullscreen(), maximized: w.get_maximized() === Meta.MaximizeFlags.BOTH,
            });
        }
        let areas = Main.layoutManager.monitors.map(m => ws.get_work_area_for_monitor(m.index));
        return Lib.outOfSight(windows, areas);
    }

    _queueUpdate() {
        if (this.layer && !this._timers.update) this._after('update', 200, () => this._update());
    }

    _update() {
        let player = this.layer && this.layer.player;
        if (!player) return;
        this.pauseWhy = Lib.pauseReason({
            paused: this.state.paused,
            locked: this.locked,
            gaming: GLib.file_test(this.gamingFile, GLib.FileTest.EXISTS),
            covered: this._covered(),
            reducedMotion: !this.iface.get_boolean('enable-animations'),
        });
        if (!this.pauseWhy) {
            this._cancel('free');
            player.play();
            return;
        }
        player.pause();
        // a video: after a while the decoder ends, and only the last picture stays
        if (player.proc && !this._timers.free) this._after('free', Lib.FREE_AFTER_S * 1000, () => player.free());
    }

    // ---- picker and status -----------------------------------------------------------------------------------------
    pick() {
        if (this.picker) {
            this.picker.close();
            return;
        }
        this.picker = new Picker.Picker(this, () => { this.picker = null; });
        this.picker.open();
    }

    status() {
        let player = this.layer && this.layer.player;
        return {
            kind: this.state.kind,
            id: this.state.id || null,
            showing: this.layer ? this.layer.show.kind : null,
            playing: !!(player && player.playing),
            pause: player && !player.playing ? this.pauseWhy : null,
            clones: this.clones.size,
            ticking: Players.ticking(),
            frames: player && player.frames !== undefined ? player.frames : null,
            decoder: player && player.proc ? player.proc.get_identifier() : null,
            time: player && player.t !== undefined ? Math.round(player.t * 100) / 100 : null,
            error: this.error,
        };
    }

    // ---- what the picker needs ---------------------------------------------------------------------------------------
    library() {
        let lib = {};
        try { lib = JSON.parse(readText(this.libraryFile)); } catch (e) {}
        lib.items = lib.items || {};
        return lib;
    }

    items() {
        let lib = this.library();
        let tone = this.tone();
        let list = Lib.SCENES.map(s => ({
            id: s.id, title: s.title, kind: 'shader', own: false,
            thumb: `${meta.path}/posters/thumb-${s.id}-${tone}.png`,
        }));
        let own = Object.values(lib.items).sort((a, b) => b.added - a.added);
        for (let i of own) {
            list.push({
                id: i.id, title: i.name, kind: i.kind, own: true, item: i,
                thumb: `${this.dataDir}/thumbs/${i.id}.png`,
            });
        }
        if (lib.last_stock) {
            let path = Gio.File.new_for_uri(lib.last_stock).get_path();
            let base = GLib.path_get_basename(path).replace(/\.[^.]*$/, '');
            list.push({ id: 'stock', title: 'Mint picture', kind: 'stock', own: false, path,
                thumb: `${this.dataDir}/thumbs/stock-${base}.png` });
        }
        return list;
    }

    currentId() {
        let chosen = this._jobs.filter(j => j.id).pop();
        if (chosen) return chosen.id;
        if (this.state.kind !== 'static') return this.state.id;
        let path = Gio.File.new_for_uri(this.background.get_string('picture-uri')).get_path() || '';
        if (path.startsWith('/usr/share/')) return 'stock';
        return GLib.path_get_basename(path).replace(/\.[^.]*$/, '');
    }

    // Show it at once, then let the command line make it permanent.
    choose(entry, done) {
        let show;
        if (entry.kind === 'shader') {
            show = { kind: 'shader', id: entry.id };
        } else if (entry.kind === 'video') {
            let i = entry.item;
            show = { kind: 'frames', id: i.id, frames: `${this.dataDir}/${i.file}`,
                width: i.width, height: i.height, fps: i.fps };
        } else {
            show = { kind: 'still', path: entry.kind === 'stock' ? entry.path : `${this.dataDir}/${entry.item.file}` };
        }
        // already on screen: starting it again would make the scene jump
        if (this.layer && Lib.sameShow(this.layer.show, show) && !this.error) this._cancel('release');
        else this.show(show);
        // only the latest choice still waiting matters
        this._jobs = this._jobs.filter((j, n) => n === 0 || !j.id);
        this._queue({ args: ['set', entry.id], id: entry.id, done });
    }

    // A new file from the picker. It takes the same line as the choices, so none overtakes another.
    add(path, done) {
        this._queue({ args: ['set', path], id: null, done });
    }

    // One command at a time: two processes would race for the lock and could save the older choice.
    _queue(job) {
        this._jobs.push(job);
        if (this._jobs.length === 1) this._next();
    }

    _next() {
        let job = this._jobs[0];
        this.run(job.args, (ok, message) => {
            if (this.disabled) return;
            this._jobs.shift();
            if (this._jobs.length) this._next();
            else this.load();               // also after a failure: back to what is saved
            if (job.done) job.done(ok, message);
        });
    }
}
