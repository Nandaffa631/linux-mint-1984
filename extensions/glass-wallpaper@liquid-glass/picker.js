// Glass Wallpaper: the picker, one wide sheet of glass above the dock. It is a real panel popup menu
// without a grab, so Blur Cinnamon gives it the same glass as every menu and files can still be
// dragged in from a file manager. Built on open, destroyed on close.

const { Clutter, Cinnamon, Gio, GLib, Pango, St } = imports.gi;
const Main = imports.ui.main;
const Applet = imports.ui.applet;
const Panel = imports.ui.panel;
const Lib = require('./lib');
const Players = require('./players');

const TW = 208, TH = 117;                   // thumbnails, 16:9
const GAP = 14;
const CELL = TW + 8;                        // the thumbnail and its selection ring
const UNDO_MS = 8000;
const OPEN_MS = 160, CLOSE_MS = 120;
const CLOSE_LIMIT_MS = 500;                 // the sheet goes by then even if no frame reaches the ticker
// GTK patterns are case-sensitive and cameras write .MP4, .MOV or .HEIC
const EXTS = 'jpg jpeg png webp bmp tif tiff gif heic heif avif svg mp4 webm mkv mov m4v avi'.split(' ');
const FILTER = 'Pictures and videos | ' + EXTS.concat(EXTS.map(e => e.toUpperCase())).map(e => '*.' + e).join(' ');

// A fade on the same frame clock as the springs: time is summed from delivered frames, at most 1/30 s
// each, so a frame that comes late (the glass being set up, thumbnails landing) does not end it early.
var Tween = class {
    constructor(ms, ease) {
        this.secs = ms / 1000; this.ease = ease; this.t = 0; this.x = 0;
    }

    step(dt) {
        this.t += Math.min(Math.max(dt, 0), 1 / 30);
        let p = Math.min(1, this.t / this.secs);
        this.x = this.ease(p);
        return p < 1;
    }
};
const easeOut = p => 1 - Math.pow(1 - p, 3);
const easeIn = p => p * p;

var Picker = class {
    constructor(ctl, onClosed) {
        this.ctl = ctl;
        this.onClosed = onClosed;
        this.tiles = [];
        this.cursor = 0;
        this.offset = 0;
        this.springs = new Set();
        this.closed = false;
        this._sigs = [];
        this._drop = null;
        this._undoId = 0;
        this._closeId = 0;
        this._shown = new Set();            // thumbnails on screen: a rebuilt row does not fade them again
        this._last = 0;
        this._tick = now => this._animate(now);
    }

    open() {
        let screenW = global.screen_width, screenH = global.screen_height;
        this.anchor = new St.Widget({ width: 1, height: 1, x: Math.round(screenW / 2), y: screenH - 2 });
        Main.uiGroup.add_child(this.anchor);
        let menu = this.menu = new Applet.AppletPopupMenu({ actor: this.anchor }, St.Side.BOTTOM);
        menu.setCustomStyleClass('popup-menu lg-sheet' + (this.ctl.tone() === 'day' ? ' lg-day' : ''));
        menu._calculatePosition = () => this._position();

        let box = new St.BoxLayout({ vertical: true, style_class: 'lg-wall-sheet' });
        let head = new St.BoxLayout({ style_class: 'lg-wall-head' });
        head.add_child(new St.Label({ text: 'Wallpaper', style_class: 'lg-wall-heading', y_align: Clutter.ActorAlign.CENTER }));
        this.status = new St.Label({ text: '', style_class: 'lg-wall-status', x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        this.status.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        head.add_child(this.status);
        this.undoButton = new St.Button({ label: 'Undo', style_class: 'lg-wall-button', visible: false, reactive: true, track_hover: true });
        head.add_child(this.undoButton);
        this.undoButton.connect('clicked', () => this._undo());
        let done = new St.Button({ label: 'Done', style_class: 'lg-wall-button', reactive: true, track_hover: true });
        done.connect('clicked', () => this.close());
        head.add_child(done);
        box.add_child(head);

        this.viewW = Math.min(screenW - 96, 5 * CELL + 4 * GAP + 40);
        this.view = new Clutter.Actor({ width: this.viewW, height: TH + 44, clip_to_allocation: true, reactive: true });
        this.view.connect('scroll-event', (a, e) => this._scroll(e));
        box.add_child(this.view);
        menu.addActor(box);
        this._fill();

        menu.actor.connect('captured-event', (a, event) => this._event(event));
        this._sigs.push([menu, menu.connect('open-state-changed', (m, open) => { if (!open) this.destroy(); })]);
        for (let [obj, sig] of [[Main.overview, 'showing'], [Main.expo, 'showing'], [global.window_manager, 'switch-workspace']])
            this._sigs.push([obj, obj.connect(sig, () => this.close())]);

        menu.animating = true;          // we move it ourselves
        menu.open(false);
        menu.animating = true;
        Main.layoutManager.addChrome(menu.actor, { doNotAdd: true, visibleInFullscreen: false });
        this._chrome = true;
        let [x, y] = this._position();
        menu.actor.set_position(x, y + 36);
        menu.actor.opacity = 0;
        this._spring('menuOpen', y + 36, y, 0.2, v => menu.actor.set_y(Math.round(v)), () => { menu.animating = false; },
            menu.actor);
        this._tween(menu.actor, OPEN_MS, easeOut, v => { menu.actor.opacity = Math.round(255 * v); });
        this.tiles.forEach((t, i) => {
            if (i > 7) return;
            t.button.translation_y = 14 + i * 5;
            this._spring('menuOpen', 14 + i * 5, 0, 0.2, v => { t.button.translation_y = v; }, null, t.button);
        });
        this._focus();
        this._startDropTarget();
    }

    _position() {
        let monitor = Main.layoutManager.primaryMonitor;
        let dock = 0;
        for (let p of Main.panelManager.getPanelsInMonitor(monitor.index))
            if (p && p.panelPosition === Panel.PanelLoc.bottom) dock = Math.max(dock, p.actor.height);
        let [, , w, h] = this.menu.actor.get_preferred_size();
        return [Math.round(monitor.x + (monitor.width - w) / 2), Math.round(monitor.y + monitor.height - dock - 14 - h)];
    }

    _focus() {
        global.set_stage_input_mode(Cinnamon.StageInputMode.FOCUSED);
        this.menu.actor.grab_key_focus();
    }

    // ---- tiles --------------------------------------------------------------------------------------------------
    // what a tile shows; the row is rebuilt only when this changes
    _rowKey(items) {
        return JSON.stringify([this.ctl.tone()].concat(items.map(e =>
            [e.id, e.title, e.thumb, GLib.file_test(e.thumb, GLib.FileTest.EXISTS)])));
    }

    _fill() {
        let items = this.ctl.items();
        this._key = this._rowKey(items);
        this.tiles.forEach(t => this._stopPreview(t));
        // springs would go on writing to the destroyed tiles
        for (let s of this.springs)
            if (this.tiles.some(t => s.key === t.button || s.key === t.frame)) this.springs.delete(s);
        this.tiles = [];                    // hover signals fired while destroying are ignored
        // one that left the row fades in again if it comes back
        let kept = new Set(items.map(e => this._thumbKey(e)));
        for (let key of this._shown) if (!kept.has(key)) this._shown.delete(key);
        this.view.destroy_all_children();
        this.row = new St.BoxLayout({ style: `spacing: ${GAP}px; padding: 4px 0px;` });
        this.view.add_child(this.row);
        this.tiles = [this._tile({ id: null, title: 'Add picture or video', kind: 'add' })]
            .concat(items.map(e => this._tile(e)));
        let cur = this.ctl.currentId();
        let at = this.tiles.findIndex(t => t.entry.id === cur);
        this.cursor = at < 0 ? Math.min(this.cursor, this.tiles.length - 1) : at;
        this.tiles.forEach((t, i) => this._mark(t, i));
        this.offset = Lib.scrollFor(this.offset, this.cursor, CELL, GAP, this.viewW, this.tiles.length);
        this.offset = Math.max(0, this.offset);
        this.row.set_position(-Math.round(this.offset), 0);
    }

    // Every "set" rewrites library.json: rebuild only when a tile would look different.
    refresh() {
        if (this.closed || !this.row) return;
        if (this._rowKey(this.ctl.items()) === this._key) this.tiles.forEach((t, i) => this._mark(t, i));
        else this._fill();
    }

    _tile(entry) {
        let button = new St.Button({ style_class: 'lg-wall-tile', reactive: true, track_hover: true });
        button.set_pivot_point(0.5, 0.5);
        let column = new St.BoxLayout({ vertical: true, style: 'spacing: 6px;' });
        let frame = new St.Widget({ style_class: 'lg-wall-frame', layout_manager: new Clutter.BinLayout() });
        let picture = new Clutter.Actor({ width: TW, height: TH });
        let holder = new St.Bin({ x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        holder.set_child(picture);
        frame.add_child(holder);
        let tile = { entry, button, frame, picture, preview: null, remove: null };

        if (entry.kind === 'add') {
            frame.add_style_class_name('lg-wall-add');
            let icon = new St.Icon({ icon_name: 'list-add-symbolic', icon_size: 24, style_class: 'lg-wall-plus',
                x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER });
            frame.add_child(icon);
        } else {
            this._load(tile);
        }
        column.add_child(frame);
        let label = new St.Label({ text: entry.title, style_class: 'lg-wall-name' });
        label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        label.set_width(CELL);
        column.add_child(label);
        button.set_child(column);
        this.row.add_child(button);

        if (entry.own) {
            let x = new St.Button({ style_class: 'lg-wall-remove', reactive: true, track_hover: true, visible: false });
            x.set_child(new St.Icon({ icon_name: 'window-close-symbolic', icon_size: 12 }));
            x.connect('clicked', () => this._remove(tile));
            // St.Button has its own x_align (for its child), so a plain actor places it in the corner
            let corner = new Clutter.Actor({ layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START });
            corner.add_child(x);
            frame.add_child(corner);
            tile.remove = x;
        }
        button.connect('clicked', () => {
            this.cursor = this.tiles.indexOf(tile);
            this._choose(tile);
        });
        button.connect('notify::hover', () => this._hover(tile, button.hover));
        button.connect('button-press-event', () => {
            this._spring('press', button.scale_x, 0.965, 0.001, v => button.set_scale(v, v), null, button);
            return Clutter.EVENT_PROPAGATE;
        });
        button.connect('button-release-event', () => {
            this._spring('press', button.scale_x, 1, 0.001, v => button.set_scale(v, v), null, button);
            return Clutter.EVENT_PROPAGATE;
        });
        return tile;
    }

    _thumbKey(entry) {
        return JSON.stringify([entry.id, entry.thumb]);
    }

    _load(tile) {
        let path = tile.entry.thumb;
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) path = tile.entry.path;
        if (!path) return;
        St.TextureCache.get_default().load_image_from_file_async(path, TW, TH, (cache, handle, actor) => {
            if (this.closed || !actor || !this.tiles.includes(tile)) return;
            actor.set_size(TW, TH);
            tile.picture.insert_child_at_index(actor, 0);
            let key = this._thumbKey(tile.entry);
            if (this._shown.has(key)) {
                actor.opacity = 255;
                return;
            }
            this._shown.add(key);
            // keyed by the frame: _fill drops it with the tile
            this._tween(tile.frame, OPEN_MS, easeOut, v => { actor.opacity = Math.round(255 * v); });
        });
    }

    _hover(tile, over) {
        if (!this.tiles.includes(tile)) return;
        if (tile.remove) tile.remove.visible = over;
        this._spring('hover', tile.frame.translation_y, over ? -3 : 0, 0.1, v => { tile.frame.translation_y = v; }, null, tile.frame);
        if (over) this._startPreview(tile);
        else this._stopPreview(tile);
    }

    // live ones move only while the pointer is on them
    _startPreview(tile) {
        let e = tile.entry;
        if (tile.preview || (e.kind !== 'shader' && e.kind !== 'video')) return;
        try {
            if (e.kind === 'shader') {
                let sw = this.ctl.screenW, sh = this.ctl.screenH;
                tile.preview = new Players.ShaderPlayer(tile.picture, e.id, { width: TW, height: TH, screenW: sw, screenH: sh,
                    day: this.ctl.tone() === 'day' ? 1 : 0, radius: 12 * sw / TW, full: true });
            } else {
                let i = e.item;
                tile.preview = new Players.FramePlayer(tile.picture, { frames: `${this.ctl.dataDir}/${i.file}`, width: i.width,
                    height: i.height, fps: i.fps }, { width: TW, height: TH });
                tile.preview.actor.add_effect(Players.roundEffect(TW, TH, 12));
            }
            tile.preview.play();
        } catch (err) {
            global.logError('glass-wallpaper preview: ' + err);
        }
    }
    _stopPreview(tile) {
        if (tile.preview) tile.preview.destroy();
        tile.preview = null;
    }

    _mark(tile, i) {
        let cur = this.ctl.currentId();
        let set = (cls, on) => on ? tile.frame.add_style_class_name(cls) : tile.frame.remove_style_class_name(cls);
        set('lg-wall-current', tile.entry.id !== null && tile.entry.id === cur);
        set('lg-wall-cursor', i === this.cursor && this._keys);
    }

    // ---- actions --------------------------------------------------------------------------------------------------
    _choose(tile) {
        if (tile.entry.kind === 'add') {
            this._add();
            return;
        }
        let wanted = tile.entry.id;
        this.tiles.forEach(t => {
            if (t.entry.id === wanted) t.frame.add_style_class_name('lg-wall-current');
            else t.frame.remove_style_class_name('lg-wall-current');
        });
        this._say('');
        this.ctl.choose(tile.entry, (ok, message) => {
            if (this.closed) return;
            if (!ok) this._say(message.replace(/^glass-wallpaper: /, ''));
            this.tiles.forEach((t, i) => this._mark(t, i));
        });
    }

    _add() {
        let ctl = this.ctl;
        this.close();
        let zenity;
        try {
            let start = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
            zenity = Gio.Subprocess.new(['zenity', '--file-selection', '--title=Add picture or video', `--filename=${start}/`,
                `--file-filter=${FILTER}`, '--file-filter=All files | *'], Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            Main.notify('Wallpaper', 'zenity is not installed, so there is no file dialog.');
            return;
        }
        zenity.communicate_utf8_async(null, null, (p, res) => {
            let path = '';
            try { path = p.communicate_utf8_finish(res)[1].replace(/\n$/, ''); } catch (e) {}
            if (ctl.disabled) return;
            if (!ctl.picker) ctl.pick();
            if (path && ctl.picker) ctl.picker.addFile(path);
        });
    }

    addFile(path) {
        this._say(`Adding ${GLib.path_get_basename(path)}…`);
        this.ctl.add(path, (ok, message) => {
            if (this.closed) return;
            this._say(ok ? '' : message.replace(/^glass-wallpaper: /, ''));
            this.refresh();
        });
    }

    _remove(tile) {
        if (!tile.entry.own) return;
        let id = tile.entry.id, title = tile.entry.title;
        this._stopPreview(tile);
        this.ctl.run(['remove', id], (ok, message) => {
            if (this.closed) return;
            if (!ok) {
                this._say(message);
                return;
            }
            this._say(`Removed ${title}`);
            this.removed = id;
            this.undoButton.show();
            if (this._undoId) GLib.source_remove(this._undoId);
            this._undoId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UNDO_MS, () => {
                this._undoId = 0;
                this.undoButton.hide();
                this._say('');
                return GLib.SOURCE_REMOVE;
            });
            this.refresh();
        });
    }

    _undo() {
        if (!this.removed) return;
        this.undoButton.hide();
        this._say('');
        this.ctl.run(['restore', this.removed], () => this.refresh());
        this.removed = null;
    }

    _say(text) {
        this.status.text = text;
    }

    // ---- keyboard and wheel ---------------------------------------------------------------------------------------
    _event(event) {
        let type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS) {
            this._focus();                      // take the keyboard back after a visit to another window
            return Clutter.EVENT_PROPAGATE;
        }
        if (type !== Clutter.EventType.KEY_PRESS) return Clutter.EVENT_PROPAGATE;
        let key = event.get_key_symbol();
        let move = key === Clutter.KEY_Left ? -1 : key === Clutter.KEY_Right || key === Clutter.KEY_Tab ? 1 : 0;
        if (key === Clutter.KEY_Escape) {
            this.close();
        } else if (move) {
            if (this._keys) this.cursor = (this.cursor + move + this.tiles.length) % this.tiles.length;
            else this.cursor = Math.max(0, Math.min(this.tiles.length - 1, this.cursor + move));
            this._keys = true;
            this.tiles.forEach((t, i) => this._mark(t, i));
            this._reveal(Lib.scrollFor(this.offset, this.cursor, CELL, GAP, this.viewW, this.tiles.length));
        } else if (key === Clutter.KEY_Return || key === Clutter.KEY_KP_Enter || key === Clutter.KEY_space) {
            this._choose(this.tiles[this.cursor]);
        } else if (key === Clutter.KEY_Delete) {
            this._remove(this.tiles[this.cursor]);
        } else {
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _scroll(event) {
        let d = event.get_scroll_direction();
        let step = d === Clutter.ScrollDirection.UP || d === Clutter.ScrollDirection.LEFT ? -1
            : d === Clutter.ScrollDirection.DOWN || d === Clutter.ScrollDirection.RIGHT ? 1 : 0;
        if (!step) return Clutter.EVENT_PROPAGATE;
        let max = Math.max(0, this.tiles.length * (CELL + GAP) - GAP - this.viewW);
        this._reveal(Math.max(0, Math.min(max, (this.scrollTarget ?? this.offset) + step * (CELL + GAP))));
        return Clutter.EVENT_STOP;
    }

    _reveal(target) {
        target = Math.max(0, target);
        this.scrollTarget = target;
        this._spring('settle', this.offset, target, 0.2, v => {
            this.offset = v;
            this.row.set_position(-Math.round(v), 0);
        }, null, this);
    }

    // ---- springs on the shared ticker --------------------------------------------------------------------------------
    // with animations switched off it is at `to` at once, like a fade
    _spring(preset, from, to, eps, apply, done, key) {
        let old = key && [...this.springs].find(s => s.key === key && s.preset === preset);
        if (!this.ctl.iface.get_boolean('enable-animations')) {
            if (old) this.springs.delete(old);
            apply(to);
            if (done) done();
            return;
        }
        if (old) {                              // retarget: the velocity carries over
            old.spring.to(to);
            old.apply = apply;
        } else {
            let spring = new Lib.Spring(preset, from, eps);
            spring.to(to);
            this.springs.add({ spring, preset, apply, done, key });
        }
        this._start();
    }

    // 0 to 1 in `ms`; with animations switched off it is there at once
    _tween(key, ms, ease, apply, done) {
        for (let s of this.springs) if (s.key === key && s.preset === 'fade') this.springs.delete(s);
        if (!this.ctl.iface.get_boolean('enable-animations')) {
            apply(1);
            if (done) done();
            return;
        }
        apply(0);
        this.springs.add({ spring: new Tween(ms, ease), preset: 'fade', apply, done, key });
        this._start();
    }

    _start() {
        if (this._running) return;
        this._running = true;
        this._last = 0;
        Players.addTick(this._tick);
    }

    _animate(now) {
        let dt = this._last ? (now - this._last) / 1e6 : 1 / 60;
        this._last = now;
        for (let s of this.springs) {
            let moving = s.spring.step(dt);
            s.apply(s.spring.x);
            if (!moving) {
                this.springs.delete(s);
                if (s.done) s.done();
            }
        }
        if (!this.springs.size) {
            this._running = false;
            Players.removeTick(this._tick);
        }
    }

    // ---- files dragged onto the sheet -------------------------------------------------------------------------------
    _startDropTarget() {
        this._dropLater = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
            this._dropLater = 0;
            let a = this.menu.actor;
            let rect = [a.x, a.y, a.width, a.height].map(v => `${Math.round(v)}`);
            try {
                this._drop = Gio.Subprocess.new([GLib.get_home_dir() + '/.local/bin/glass-wallpaper', 'drop-target'].concat(rect),
                    Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
            } catch (e) {
                return GLib.SOURCE_REMOVE;      // no drag and drop; the Add tile still works
            }
            let out = Gio.DataInputStream.new(this._drop.get_stdout_pipe());
            let read = () => out.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, r) => {
                let line = null;
                try { [line] = s.read_line_finish_utf8(r); } catch (e) {}
                if (line === null || this.closed) return;
                this._dropped(line);
                read();
            });
            read();
            return GLib.SOURCE_REMOVE;
        });
    }

    _dropped(line) {
        let a = this.menu.actor;
        if (line === 'drag' && this._chrome) {
            // let the drag reach the window underneath: the sheet leaves the input region meanwhile
            Main.layoutManager.untrackChrome(a);
            this._chrome = false;
            this._say('Drop a picture or video here to add it');
        } else if (line === 'over') {
            a.add_style_class_name('lg-wall-dropping');
        } else if (line === 'out') {
            a.remove_style_class_name('lg-wall-dropping');
        } else if (line === 'end') {
            a.remove_style_class_name('lg-wall-dropping');
            if (!this._chrome) Main.layoutManager.addChrome(a, { doNotAdd: true, visibleInFullscreen: false });
            this._chrome = true;
            if (this.status.text.startsWith('Drop ')) this._say('');
        } else if (line.startsWith('drop ')) {
            this.addFile(line.slice(5));
        }
    }

    // ---- closing ----------------------------------------------------------------------------------------------------
    close() {
        if (this.closed || this.closing) return;
        this.closing = true;
        let a = this.menu.actor;
        this.menu.animating = true;
        // the opening must not go on writing to the sheet while it leaves
        for (let s of this.springs) if (s.key === a) this.springs.delete(s);
        let y = a.y, opacity = a.opacity;
        this.onClosed();
        // the ticker can stop under us (extension switched off mid-fade); armed first, so destroy() removes it
        this._closeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CLOSE_LIMIT_MS, () => {
            this._closeId = 0;
            this.destroy();
            return GLib.SOURCE_REMOVE;
        });
        this._tween(a, CLOSE_MS, easeIn, v => {
            a.opacity = Math.round(opacity * (1 - v));
            a.set_y(Math.round(y + 16 * v));
        }, () => this.destroy());
    }

    destroy() {
        if (this.closed) return;
        this.closed = true;
        if (!this.closing) this.onClosed();
        this._sigs.forEach(([o, id]) => o.disconnect(id));
        this._sigs = [];
        if (this._undoId) GLib.source_remove(this._undoId);
        if (this._closeId) GLib.source_remove(this._closeId);
        this._closeId = 0;
        if (this._dropLater) GLib.source_remove(this._dropLater);
        if (this._drop) {
            try { this._drop.get_stdin_pipe().close(null); } catch (e) {}
            this._drop.wait_async(null, null);
            this._drop = null;
        }
        Players.removeTick(this._tick);
        this.springs.clear();
        this.tiles.forEach(t => this._stopPreview(t));
        this.tiles = [];
        // a picker reopened while this one faded out keeps the keyboard
        if (!this.ctl.picker || this.ctl.picker === this)
            global.set_stage_input_mode(Cinnamon.StageInputMode.NORMAL);
        let a = this.menu.actor;
        if (this._chrome) Main.layoutManager.untrackChrome(a);
        this._chrome = false;
        if (this.menu.isOpen) this.menu.close(false);
        this.menu.destroy();
        this.anchor.destroy();
    }
};
