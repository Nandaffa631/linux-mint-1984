// Glass Widgets (liquid-glass-project): light desktop widgets in the Liquid Glass style.
// One desklet, several instances; each instance is one widget kind (right-click -> Configure):
//   clock     time and date (Cinnamon's wall clock, on the minute)
//   calendar  this month, today marked (redrawn when the date changes)
//   system    CPU %, RAM used, GPU and CPU temperature (reads /proc and /sys every 3 s, while seen)
//   music     now playing from any MPRIS player, with previous / play-pause / next (D-Bus signals)
//   ai        Ministry of Truth: opens minitrue; its eye is glassEye.js
//   localsend drop files on it (or click it) to send them with LocalSend. Cinnamon does not hand dropped
//             files to desklets, so the card writes where it is on screen to ~/.cache/glass-widgets/localsend.json
//             and the helper glass-localsend-drop puts a drop target exactly over it while a drag is going on.
// Runs inside the Cinnamon process: no extra program, no web engine. Colours and the card itself come
// from the theme (.lg-widget* classes in LiquidGlass-Dark / LiquidGlass-Light); the glass behind it is
// drawn by the blur layer. Nothing is drawn unless it changed.
const Desklet = imports.ui.desklet;
const Main = imports.ui.main;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const CinnamonDesktop = imports.gi.CinnamonDesktop;
const Util = imports.misc.util;

const E = require('./glassEye');
const Host = require('./eyeHost');
const Cards = require('./cards');

const EDITOR = GLib.get_home_dir() + '/.local/bin/glass-widgets-editor';
const LS_HELPER = GLib.get_home_dir() + '/.local/bin/glass-localsend-drop';
const MINITRUE = GLib.get_home_dir() + '/.local/bin/ministry-of-truth';
const BAR_AIR = 12;          // px between the top bar's reserved strip and the highest card
const BAR_GLIDE = 0.08;      // share of the track a bar must move to glide: less is noise between readings
const LS_RECTS = GLib.get_user_cache_dir() + '/glass-widgets/localsend.json';
// minitrue writes {pid, busy} here while an answer is streaming.
const MT_STATE = GLib.get_user_cache_dir() + '/ministry-of-truth/state.json';

const decoder = new TextDecoder();

function readText(path) {
    try {
        let [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decoder.decode(bytes) : null;
    } catch (e) {
        return null;
    }
}

function findHwmon(name) {
    // /sys/class/hwmon/hwmonN/name == name  ->  that directory
    for (let i = 0; i < 16; i++) {
        let dir = '/sys/class/hwmon/hwmon' + i;
        let n = readText(dir + '/name');
        if (n === null) continue;
        if (n.trim() === name) return dir;
    }
    return null;
}

// Writing the same value again would still redraw.
function put(actor, property, value) {
    if (actor[property] !== value) actor[property] = value;
}

class GlassWidgets extends Desklet.Desklet {
    constructor(metadata, deskletId) {
        super(metadata, deskletId);
        this.kind = 'clock';
        this.cleanups = [];
        this.sources = new Map();
        this.built = 0;             // replies for an earlier build are dropped
        this.musicRound = 0;        // and so are replies to an earlier look at the players
        this.seen = null;            // unknown until the first look
        this.iface = new Gio.Settings({schema_id: 'org.cinnamon.desktop.interface'});
        this.settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
        this.settings.bind('kind', 'kind', () => this.build());
        // positions are edited in the Widgets app, not by dragging on the desktop
        if (this._draggable) this._draggable.inhibit = true;
        this._menu.addAction('Edit widgets…', () => Util.spawn([EDITOR]));
        this.setupMotion();
        this.build();
        this.desk = Cards.watchDesktop(() => this.look());
        // the lock screen is no window of ours to measure: it is told apart
        this.locked = false;
        this.unlock = Host.watchLock(locked => { this.locked = locked; if (this.desk) this.desk.check(); });
        this.actor.connect('notify::allocation', () => this.desk && this.desk.check());
        this.actor.connect('notify::mapped', () => this.desk && this.desk.check());
        // the work area moves when the bar arrives or leaves; the list changes when the editor saves
        this.areaId = global.display.connect('workareas-changed', () => this.keepBelowBar());
        this.listId = global.settings.connect('changed::enabled-desklets', () => this.keepBelowBar());
    }

    on_desklet_added_to_desktop() {
        this.keepBelowBar();
    }

    // Shows the card below the top bar without rewriting its saved position
    keepBelowBar() {
        const index = Main.layoutManager.primaryIndex, monitor = Main.layoutManager.primaryMonitor;
        const saved = global.settings.get_strv('enabled-desklets').map(line => line.split(':'))
            .map(([uuid, id, x, y]) => ({ uuid, id, x: Number(x), y: Number(y) }))
            .filter(card => card.uuid === this.metadata.uuid && card.x >= monitor.x && card.x < monitor.x + monitor.width &&
                card.y >= monitor.y && card.y < monitor.y + monitor.height);
        const mine = saved.find(card => card.id === String(this.instance_id));
        if (!mine) return;
        const area = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(index);
        // nothing reserved at the top means no bar to keep clear of
        const shift = area.y > monitor.y ? Cards.topShift(saved.map(card => card.y), area.y + BAR_AIR) : 0;
        this.actor.set_position(mine.x, mine.y + shift);
    }

    // ---- lifecycle ----
    own(undo) { this.cleanups.push(undo); }

    listen(object, signal, fn) {
        let id = object.connect(signal, fn);
        this.own(() => object.disconnect(id));
    }

    // A named timer: arming it again replaces it. It repeats while fn returns true.
    arm(name, ms, fn) {
        this.disarm(name);
        this.sources.set(name, GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => {
            if (fn() === true) return GLib.SOURCE_CONTINUE;
            this.sources.delete(name);
            return GLib.SOURCE_REMOVE;
        }));
    }

    disarm(name) {
        let id = this.sources.get(name);
        if (id) GLib.source_remove(id);
        this.sources.delete(name);
    }

    clear() {
        this.glides.finish();       // before the actors they move are destroyed
        this.built++;
        for (let undo of this.cleanups.reverse()) { try { undo(); } catch (e) { global.logError('glass-widgets: ' + e); } }
        this.cleanups = [];
        for (let name of [...this.sources.keys()]) this.disarm(name);
        this.onSeen = null;
    }

    look() {
        let seen = this.locked ? false : Cards.seen(this.content);
        if (seen === null) return;          // the allocation brings another look
        let changed = seen !== this.seen;
        this.seen = seen;
        if (!seen) this.glides.finish();
        if (this.eye) this.eye.look();
        if (changed && this.onSeen) this.onSeen(seen);
    }

    on_desklet_removed() {
        global.display.disconnect(this.areaId);
        global.settings.disconnect(this.listId);
        this.clear();
        this.writeRect(null);
        this.motion.stop();
        this.glides.finish();
        this.timeline.disconnect(this.frameId);
        if (this.desk) { this.desk.undo(); this.desk = null; }
        this.unlock();
        this.settings.finalize();
    }

    build() {
        this.clear();
        this.motion.reset();
        let box = new St.BoxLayout({vertical: true, style_class: 'lg-widget lg-widget-' + this.kind});
        if (this.kind === 'calendar') this.buildCalendar(box);
        else if (this.kind === 'system') this.buildSystem(box);
        else if (this.kind === 'music') this.buildMusic(box);
        else if (this.kind === 'localsend') this.buildLocalSend(box);
        else if (this.kind === 'ai') this.buildAI(box);
        else this.buildClock(box);
        if (this.kind !== 'localsend') this.writeRect(null);
        this.setContent(box);
        // the next look starts whatever the new card only does while seen
        this.seen = null;
        if (this.desk) this.desk.check();
    }

    // ---- how a card moves ----
    setupMotion() {
        this.timeline = new Clutter.Timeline({ duration: 1000 });
        this.timeline.set_repeat_count(-1);
        // one clock for the pointer motion and the gliding values: it runs while either of them does
        this.frameId = this.timeline.connect('new-frame', () => {
            if (this.motion.running) this.motion.frame();
            this.glides.frame();
        });
        let frames = () => {
            if (this.motion.running || this.glides.running) this.timeline.start();
            else this.timeline.stop();
        };
        this.glides = new Cards.Glides({frames, now: () => GLib.get_monotonic_time() / 1e6});
        // the whole desklet actor moves, not the card inside it: the glass behind a card follows the actor
        this.actor.set_pivot_point(0.5, 0.5);
        this.motion = new Cards.Motion(E.Spring, {
            frames,
            apply: (scale, shift) => {
                this.actor.set_scale(scale, scale);
                this.actor.translation_x = shift;
            },
            now: () => GLib.get_monotonic_time() / 1e6,
        });
        // the Ministry of Truth's card is water: Mac Dock FX ripples its glass at the pointer, and no other's
        let ripple = how => { if (global.lgRipple) global.lgRipple(this.actor, how, ...global.get_pointer()); };
        this.actor.connect('notify::hover', () => {
            this.motion.hover(this.actor.hover);
            if (this.actor.hover) ripple('enter');
        });
        this.actor.connect('captured-event', (actor, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) {
                this.motion.press(true);
                ripple('press');
            } else if (event.type() === Clutter.EventType.BUTTON_RELEASE) this.motion.press(false);
            return Clutter.EVENT_PROPAGATE;
        });
        // while the drag code holds the pointer, the release reaches the actor only this way
        this.actor.connect('button-release-event', () => { this.motion.press(false); return Clutter.EVENT_PROPAGATE; });
        if (this._draggable) this.setupSway();
    }

    // After a drop the card sways, harder the faster it was moving.
    setupSway() {
        let trail = [], moveId = 0, from = 0;
        let note = () => {
            let t = GLib.get_monotonic_time() / 1e6;
            trail.push([t, global.get_pointer()[0]]);
            while (trail.length > 2 && t - trail[0][0] > 0.12) trail.shift();
        };
        let end = () => {
            if (!moveId) return;
            this.actor.disconnect(moveId);
            moveId = 0;
            let t = GLib.get_monotonic_time() / 1e6, x = global.get_pointer()[0];
            let [t0, x0] = trail.length ? trail[0] : [t, x];
            let vx = t - t0 > 0.01 && t - t0 < 0.3 ? (x - x0) / (t - t0) : 0;
            this.motion.sway(vx || x - from);
            if (this.desk) this.desk.check();
        };
        this._draggable.connect('drag-begin', () => {
            this.motion.reset();
            trail = []; from = global.get_pointer()[0];
            if (!moveId) moveId = this.actor.connect('notify::x', note);
        });
        this._draggable.connect('drag-end', end);
        this._draggable.connect('drag-cancelled', end);
    }

    // A clickable card body or control. A button holds the pointer itself, so it says when it lets go.
    button(params) {
        let b = new St.Button(Object.assign({reactive: true, track_hover: true}, params));
        this.onPressed(b, down => { if (!down) this.motion.press(false); });
        return b;
    }

    // fn(true) when a button goes down, fn(false) when it comes up. St never announces its `pressed`
    // property, but the :active style comes and goes with it.
    onPressed(button, fn) {
        let down = false;
        button.connect('notify::pseudo-class', () => {
            if (button.has_style_pseudo_class('active') === down) return;
            down = !down;
            fn(down);
        });
    }

    label(text, cls, parent) {
        let l = new St.Label({text: text || '', style_class: cls});
        // the theme spaces some headings out; the cards are set in plain sentence case
        if (/title|date|month/.test(cls)) l.style = 'letter-spacing: 0px;';
        if (parent) parent.add_child(l);
        return l;
    }

    // A change on a card may glide, but only where someone sees it: each frame makes the glass blur again.
    glide(key, ms, apply) {
        if (this.seen === true && this.iface.get_boolean('enable-animations')) return this.glides.go(key, ms, apply);
        this.glides.drop(key);
        apply(1);
    }

    fadeIn(actor, ms) {
        this.glide(actor, ms, p => { actor.opacity = Math.round(255 * p); });
    }

    // ---- Ministry of Truth ----
    // Not a background service: this card starts the bar when clicked, and the bar quits when it loses
    // focus. Ollama drops minitrue from RAM a few minutes after the last question.
    buildAI(box) {
        let btn = this.button({x_expand: true, style: 'padding: 0;'});
        let row = new St.BoxLayout({style: 'spacing: 14px;', x_expand: true});
        row.set_width(260);

        // a BinLayout, not St.Bin: Bin reads x_align as St.Align and put the eye in a corner of the tile
        let tile = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: false, y_align: Clutter.ActorAlign.CENTER,
                                  style: 'width: 44px; height: 44px; border-radius: 12px; background-color: rgba(255,255,255,0.10);'});
        let size = 38 * global.ui_scale;
        let area = new St.DrawingArea({width: size, height: size, x_expand: true, y_expand: true,
                                       x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        tile.add_child(area);
        row.add_child(tile);

        let text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this.label('Ministry of Truth', 'lg-widget-title', text).style = 'font-size: 8pt; letter-spacing: 0px;';
        this.label('minitrue', 'lg-widget-value', text).style = 'font-size: 11pt; padding-top: 1px;';
        this.label('Ask something', 'lg-widget-sub', text);
        row.add_child(text);
        btn.set_child(row);
        box.add_child(btn);

        this.busy = false;
        this.eye = new Host.Eye({
            E, area, brain: {lashes: true, blinkChance: 0.69}, pop: {},
            sense: () => ({hovered: btn.hover, busy: this.busy}),
            shown: () => this.seen !== false,
        });
        this.own(() => { this.eye.destroy(); this.eye = null; });
        btn.connect('notify::hover', () => this.eye && this.eye.poke());
        this.onPressed(btn, down => { if (down && this.eye) this.eye.press(); });
        btn.connect('clicked', () => {
            // a short pink pop answers the click; the app then holds the same face while it streams
            if (this.eye) this.eye.click();
            Util.spawn([MINITRUE, '--bar']);
        });
        this.watchAnswer();
    }

    watchAnswer() {
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(MT_STATE), 0o700);
            let monitor = Gio.File.new_for_path(MT_STATE).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            monitor.set_rate_limit(100);
            monitor.connect('changed', () => this.readAnswer());
            this.own(() => monitor.cancel());
        } catch (e) {
            global.logError('glass-widgets: cannot watch ' + MT_STATE + ': ' + e);
        }
        this.readAnswer();
    }

    readAnswer() {
        let busy = false;
        try {
            let d = JSON.parse(readText(MT_STATE) || 'null');
            // the pid check makes a file left behind by a killed bar harmless
            busy = !!(d && d.busy && d.pid && GLib.file_test('/proc/' + d.pid, GLib.FileTest.EXISTS));
        } catch (e) {}
        // a killed app never says it stopped, so look for its pid while it claims to be busy (and only then)
        if (!busy) this.disarm('answer');
        else if (!this.sources.has('answer')) this.arm('answer', 2000, () => { this.readAnswer(); return this.busy; });
        if (busy === this.busy) return;
        this.busy = busy;
        if (this.eye) this.eye.poke();
    }

    // ---- LocalSend ----
    buildLocalSend(box) {
        let btn = this.button({x_expand: true, style: 'padding: 0;'});
        let row = new St.BoxLayout({style: 'spacing: 14px;'});
        row.add_child(new St.Icon({icon_name: 'org.localsend.localsend_app', icon_type: St.IconType.FULLCOLOR,
                                   icon_size: 44, y_align: Clutter.ActorAlign.CENTER}));
        let text = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER, x_expand: true});
        this.label('LocalSend', 'lg-widget-title', text);
        this.label('Drop files to send', 'lg-widget-value', text).style = 'font-size: 11pt; padding-top: 1px;';
        this.label('or click to choose', 'lg-widget-sub', text);
        row.add_child(text);
        btn.set_child(row);
        btn.connect('clicked', () => Util.spawn([LS_HELPER, '--choose']));
        box.add_child(btn);
        // tell the drop helper where this card is, once it has stopped moving
        let write = () => {
            let [x, y] = this.content.get_transformed_position();
            let [w, h] = this.content.get_transformed_size();
            if (w > 1 && h > 1) this.writeRect([Math.round(x), Math.round(y), Math.round(w), Math.round(h)]);
        };
        let soon = () => this.arm('rect', 300, write);
        this.listen(this.actor, 'notify::allocation', soon);
        this.listen(box, 'notify::allocation', soon);
        soon();
    }

    // rects of every LocalSend card, keyed by desklet id; null removes this one
    writeRect(rect) {
        let sig = rect ? rect.join(',') : '';
        if (sig === this._lsRect) return;
        this._lsRect = sig;
        let all = {};
        try { all = JSON.parse(readText(LS_RECTS) || '{}'); } catch (e) {}
        let key = String(this.instance_id);
        if (rect === null || this.kind !== 'localsend') delete all[key];
        else all[key] = {x: rect[0], y: rect[1], w: rect[2], h: rect[3], radius: 18};
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(LS_RECTS), 0o755);
            GLib.file_set_contents(LS_RECTS, JSON.stringify(all));
        } catch (e) {}
    }

    // ---- clock ----
    buildClock(box) {
        let date = this.label('', 'lg-widget-date', box);
        let time = this.label('', 'lg-widget-time', box);
        let wall = new CinnamonDesktop.WallClock();     // ticks on the minute
        let update = () => {
            let now = GLib.DateTime.new_now_local();
            let fmt = wall.get_default_time_format().replace('%l', '%-l').replace(':%S', '');
            put(time, 'text', now.format(fmt).trim());
            put(date, 'text', now.format('%A, %-d %B'));
        };
        this.listen(wall, 'notify::clock', update);
        update();
    }

    // ---- calendar ----
    buildCalendar(box) {
        let head = new St.BoxLayout({style_class: 'lg-widget-head'});
        this.month = this.label('', 'lg-widget-month', head);
        this.month.x_expand = true;
        this.month.clutter_text.ellipsize = 0;   // never "Novemb..."
        this.year = this.label('', 'lg-widget-sub', head);
        box.add_child(head);
        this.grid = new St.BoxLayout({vertical: true, style_class: 'lg-widget-grid'});
        box.add_child(this.grid);
        this.calDay = '';
        let wall = new CinnamonDesktop.WallClock();
        this.listen(wall, 'notify::clock', () => this.drawCalendar());
        this.drawCalendar();
    }

    // Seven equal columns across the card; the label keeps its own width, so today stays a small pill.
    cell(text, cls, row) {
        let l = this.label(text, cls, row);
        l.x_expand = true;
        l.x_align = Clutter.ActorAlign.CENTER;
    }

    drawCalendar() {
        let now = GLib.DateTime.new_now_local();
        if (now.format('%F') === this.calDay) return;
        this.calDay = now.format('%F');
        this.month.text = now.format('%B');
        this.year.text = now.format('%Y');
        this.grid.destroy_all_children();
        let row = new St.BoxLayout();
        for (let i = 0; i < 7; i++) {   // weekday initials, Sunday first
            let d = GLib.DateTime.new_local(2023, 1, 1 + i, 0, 0, 0);
            this.cell(d.format('%a').substring(0, 1), 'lg-widget-cell lg-widget-wd', row);
        }
        this.grid.add_child(row);
        let first = GLib.DateTime.new_local(now.get_year(), now.get_month(), 1, 0, 0, 0);
        let lead = first.get_day_of_week() % 7;       // 1 = Monday ... 7 = Sunday -> 0 = Sunday
        let start = first.add_days(-lead);
        let daysInMonth = first.add_months(1).add_days(-1).get_day_of_month();
        let weeks = Math.ceil((lead + daysInMonth) / 7);
        for (let w = 0; w < weeks; w++) {
            row = new St.BoxLayout();
            for (let i = 0; i < 7; i++) {
                let c = start.add_days(w * 7 + i);
                let cls = 'lg-widget-cell';
                if (c.get_month() !== now.get_month()) cls += ' lg-widget-dim';
                else if (c.get_day_of_month() === now.get_day_of_month()) cls += ' lg-widget-today';
                this.cell(String(c.get_day_of_month()), cls, row);
            }
            this.grid.add_child(row);
        }
    }

    // ---- system ----
    bar(parent, name, css) {
        let line = new St.BoxLayout({vertical: true, style_class: 'lg-widget-line'});
        let top = new St.BoxLayout();
        this.label(name, 'lg-widget-sub', top);
        top.add_child(new St.Widget({x_expand: true}));
        let value = this.label('–', 'lg-widget-value', top);
        line.add_child(top);
        let track = new St.BoxLayout({style_class: 'lg-widget-track', x_expand: true});   // fill grows from the left
        let fill = new St.Widget({style_class: 'lg-widget-fill lg-widget-fill-' + css,
                                  x_align: Clutter.ActorAlign.START, x_expand: false});
        track.add_child(fill);
        line.add_child(track);
        parent.add_child(line);
        fill.set_pivot_point(0, 0.5);
        return {value, fill, track, px: 0};
    }

    setBar(b, fraction, text) {
        put(b.value, 'text', text);
        let w = b.track.width || 230;
        let px = Math.max(4, Math.round(w * Math.max(0, Math.min(1, fraction))));
        if (px === b.px) return;
        let from = b.px * b.fill.scale_x;           // where it looks to be now, also halfway through a glide
        let small = Math.abs(px - b.px) < w * BAR_GLIDE;    // not worth blurring the glass anew for each frame
        b.px = px;
        b.fill.width = px;
        // the new width is laid out once and the glide is a scale from the old one
        let apply = p => { b.fill.scale_x = (from + (px - from) * p) / px; };
        if (from && !small) return this.glide(b.fill, 200, apply);
        this.glides.drop(b.fill);                   // an older glide would go on scaling for the old width
        b.fill.scale_x = 1;
    }

    buildSystem(box) {
        this.label('System', 'lg-widget-title', box);
        this.bCpu = this.bar(box, 'CPU', 'cpu');
        this.bRam = this.bar(box, 'RAM', 'ram');
        this.bGpu = this.bar(box, 'GPU °C', 'gpuc');
        this.bTemp = this.bar(box, 'CPU °C', 'cpuc');
        this.bDisk = this.bar(box, 'Disk', 'disk');
        this.diskTick = 0;
        this.gpuMon = findHwmon('amdgpu');
        this.cpuMon = findHwmon('k10temp');
        // numbers nobody can see are not read; the first look comes once the card is on the stage
        this.onSeen = seen => {
            if (!seen) return this.disarm('stats');
            this.cpuPrev = null;        // an average over the hidden stretch would mislead
            this.updateSystem();
            this.arm('stats', 3000, () => { this.updateSystem(); return true; });
        };
    }

    updateSystem() {
        let stat = readText('/proc/stat');
        if (stat) {
            let v = stat.split('\n')[0].trim().split(/\s+/).slice(1).map(Number);
            let idle = v[3] + v[4], total = v.reduce((a, b) => a + b, 0);
            if (this.cpuPrev && total > this.cpuPrev[1]) {
                let use = 1 - (idle - this.cpuPrev[0]) / (total - this.cpuPrev[1]);
                this.setBar(this.bCpu, use, Math.round(use * 100) + '%');
            }
            this.cpuPrev = [idle, total];
        }
        let mem = readText('/proc/meminfo');
        if (mem) {
            let get = k => Number((mem.match(new RegExp('^' + k + ':\\s+(\\d+)', 'm')) || [0, 0])[1]);
            let total = get('MemTotal'), avail = get('MemAvailable');
            if (total) this.setBar(this.bRam, (total - avail) / total, ((total - avail) / 1048576).toFixed(1) + ' / ' + Math.round(total / 1048576) + ' GB');
        }
        let temp = (mon, b) => {
            let t = mon ? readText(mon + '/temp1_input') : null;
            if (t !== null) { let c = Number(t) / 1000; this.setBar(b, c / 100, Math.round(c) + '°'); }
        };
        temp(this.gpuMon, this.bGpu);
        temp(this.cpuMon, this.bTemp);
        if (this.diskTick++ % 20 === 0) {   // disk space changes slowly: once a minute
            try {
                let info = Gio.File.new_for_path('/').query_filesystem_info('filesystem::size,filesystem::free', null);
                let size = info.get_attribute_uint64('filesystem::size'), free = info.get_attribute_uint64('filesystem::free');
                if (size) this.setBar(this.bDisk, (size - free) / size, Math.round(free / 1e9) + ' GB free');
            } catch (e) {}
        }
    }

    // ---- now playing ----
    buildMusic(box) {
        let row = new St.BoxLayout({style_class: 'lg-widget-musicrow'});
        this.art = new St.Bin({style_class: 'lg-widget-art',
                               child: new St.Icon({icon_name: 'audio-x-generic-symbolic', icon_size: 26, style: 'icon-size: 26px;'})});
        this.artUrl = '';
        row.add_child(this.art);
        let meta = new St.BoxLayout({vertical: true, x_expand: true, y_align: Clutter.ActorAlign.CENTER});
        this.label('Now playing', 'lg-widget-title', meta);
        this.title = this.label('Nothing playing', 'lg-widget-songtitle', meta);
        this.artist = this.label('', 'lg-widget-sub', meta);
        this.title.clutter_text.ellipsize = 3;   // Pango.EllipsizeMode.END
        this.artist.clutter_text.ellipsize = 3;
        row.add_child(meta);
        box.add_child(row);
        let ctl = new St.BoxLayout({style_class: 'lg-widget-controls', x_align: Clutter.ActorAlign.CENTER});
        let mk = (icon, method) => {
            let b = this.button({style_class: 'lg-widget-btn',
                                 child: new St.Icon({icon_name: icon, icon_size: 20, style: 'icon-size: 20px;'})});
            b.connect('clicked', () => this.player && this.callPlayer(method));
            ctl.add_child(b);
            return b;
        };
        mk('media-skip-backward-symbolic', 'Previous');
        this.playBtn = mk('media-playback-start-symbolic', 'PlayPause');
        mk('media-skip-forward-symbolic', 'Next');
        box.add_child(ctl);
        this.player = null;

        // players announce themselves and their changes; nothing is polled
        let stale = true;
        let changed = () => {
            stale = true;
            if (this.seen !== false && !this.sources.has('music'))
                this.arm('music', 100, () => { stale = false; this.updateMusic(); });
        };
        let bus = Gio.DBus.session;
        let ids = [
            bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
                                 '/org/freedesktop/DBus', 'org.mpris.MediaPlayer2',
                                 Gio.DBusSignalFlags.MATCH_ARG0_NAMESPACE, changed),
            bus.signal_subscribe(null, 'org.freedesktop.DBus.Properties', 'PropertiesChanged',
                                 '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player',
                                 Gio.DBusSignalFlags.NONE, changed),
        ];
        this.own(() => ids.forEach(id => bus.signal_unsubscribe(id)));
        this.onSeen = seen => { if (seen && stale) changed(); };
        changed();
    }

    // cb gets the reply, or null; it is not called once the card has been rebuilt
    dbus(dest, path, iface, method, params, cb) {
        let built = this.built;
        Gio.DBus.session.call(dest, path, iface, method, params, null, Gio.DBusCallFlags.NONE, 800, null, (conn, res) => {
            let reply = null;
            try { reply = conn.call_finish(res).deep_unpack(); } catch (e) {}
            if (built === this.built && cb) cb(reply);
        });
    }

    callPlayer(method) {
        this.dbus(this.player, '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', method, null, null);
    }

    // A slow player may answer after a newer round has started: only the newest one is shown.
    updateMusic() {
        let round = ++this.musicRound;
        this.dbus('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames', null, r => {
            if (round !== this.musicRound) return;
            let names = r ? r[0].filter(n => n.startsWith('org.mpris.MediaPlayer2.')) : [];
            if (!names.length) { this.showTrack(null); return; }
            let results = [], left = names.length;
            for (let n of names) {
                this.dbus(n, '/org/mpris/MediaPlayer2', 'org.freedesktop.DBus.Properties', 'GetAll',
                          new GLib.Variant('(s)', ['org.mpris.MediaPlayer2.Player']), props => {
                    if (props) results.push([n, props[0]]);
                    if (--left === 0 && round === this.musicRound) this.pickTrack(results);
                });
            }
        });
    }

    pickTrack(results) {
        let unpack = v => (v && v.deep_unpack) ? v.deep_unpack() : v;
        let best = null;
        // a playing player wins; among equals, the one already shown stays
        let rank = i => (i.status === 'Playing' ? 2 : 0) + (i.name === this.player ? 1 : 0);
        for (let [name, p] of results) {
            let status = unpack(p.PlaybackStatus);
            if (status === 'Stopped' || !p.Metadata) continue;
            let md = unpack(p.Metadata);
            let item = {name, status,
                        title: unpack(md['xesam:title']) || '',
                        artist: (unpack(md['xesam:artist']) || []).map(unpack).join(', '),
                        art: unpack(md['mpris:artUrl']) || ''};
            if (!best || rank(item) > rank(best)) best = item;
        }
        this.showTrack(best);
    }

    showTrack(t) {
        this.player = t ? t.name : null;
        put(this.title, 'text', t && t.title ? t.title : 'Nothing playing');
        put(this.artist, 'text', t ? t.artist : '');
        let icon = t && t.status === 'Playing' ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        if (this.playBtn.child.icon_name !== icon) {
            this.playBtn.child.icon_name = icon;
            this.fadeIn(this.playBtn.child, 160);
        }
        let art = t && t.art && t.art.startsWith('file://') ? t.art.replace(/"/g, '') : '';
        if (art === this.artUrl) return;
        this.artUrl = art;
        this.art.style = art ? 'background-image: url("' + art + '"); background-size: cover;' : null;
        this.art.child.visible = !art;
        this.fadeIn(this.art, 240);
    }
}

function main(metadata, deskletId) {
    return new GlassWidgets(metadata, deskletId);
}
