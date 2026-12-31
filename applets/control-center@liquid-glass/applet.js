// Control Center (liquid-glass-project): a macOS-style panel of real quick controls.
//
// Every tile does what it says:
//   Wi-Fi           nmcli radio wifi on|off
//   Do Not Disturb  org.cinnamon.desktop.notifications display-notifications (inverted)
//   Night Light     org.cinnamon.settings-daemon.plugins.color night-light-enabled
//   Gaming Mode     ~/.local/bin/glass-profile gaming|daily
//   Microphone      wpctl set-mute @DEFAULT_AUDIO_SOURCE@ toggle
//   Appearance      ~/.local/bin/glass-appearance toggle (light / dark glass)
//   Screenshot      gnome-screenshot -i
//   Display, Settings   cinnamon-settings [display]
//   Wallpaper       the picker of glass-wallpaper@liquid-glass (Backgrounds settings without it)
//   StandBy         ~/.local/bin/glass-standby (full-screen clock)
//   Liquid Glass    ~/.local/bin/glass-control (the sliders of the glass)
//   Sleep           systemctl suspend (real sleep; a key press wakes the PC to the lock screen)
//   Sound           wpctl (PipeWire) volume + mute of the default output
// Uses only short-lived subprocesses and Gio.Settings (no long-lived service clients).
// Colours come from the Cinnamon theme (.lg-cc-* classes in LiquidGlass-Dark / LiquidGlass-Light),
// so the panel follows light and dark mode.
const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Util = imports.misc.util;

const GLASS_PROFILE = GLib.get_home_dir() + '/.local/bin/glass-profile';
const GAMING_STATE = GLib.get_user_state_dir() + '/glass-profile/saved';
const GLASS_APPEARANCE = GLib.get_home_dir() + '/.local/bin/glass-appearance';
const GLASS_CONTROL = GLib.get_home_dir() + '/.local/bin/glass-control';
const GLASS_STANDBY = GLib.get_home_dir() + '/.local/bin/glass-standby';

function run(argv, cb) {
    try {
        Util.spawnCommandLineAsyncIO(null, (out, err, code) => { if (cb) cb(out || '', code); }, {argv: argv});
    } catch (e) {
        if (cb) cb('', -1);
    }
}

// The round icon under a finger: it dips while the button is held and springs back a little past its size,
// so a click is answered before nmcli or wpctl have said anything.
var PRESS_SCALE = 0.86;

// One spring per pressed actor, all on one frame clock that runs only while one of them moves. Time is
// summed from delivered frames, at most 1/30 s each: a late frame slows the spring and never skips it.
// env: frames(on), now() in seconds, animate() is false when animations are switched off.
var PressSprings = class {
    constructor(env) {
        this.env = env;
        this.moving = new Map();        // actor -> {x, v, target}
        this.running = false; this.t = 0;
    }

    aim(actor, down) {
        let target = down ? PRESS_SCALE : 1;
        if (!this.env.animate()) { this.moving.delete(actor); actor.set_scale(1, 1); this._rest(); return; }
        let s = this.moving.get(actor);
        if (!s) {
            if (!down && actor.scale_x === 1) return;
            s = {x: actor.scale_x, v: 0};
            this.moving.set(actor, s);
        }
        s.target = target;              // retargeting keeps the velocity
        if (this.running) return;
        this.running = true;
        this.t = this.env.now();
        this.env.frames(true);
    }

    frame() {
        let t = this.env.now(), dt = Math.max(0, Math.min(1 / 30, t - this.t));
        this.t = t;
        for (let [actor, s] of this.moving) {
            for (let n = 4; n > 0; n--) {
                s.v += (-420 * (s.x - s.target) - 26 * s.v) * dt / 4;
                s.x += s.v * dt / 4;
            }
            let still = Math.abs(s.x - s.target) < 0.002 && Math.abs(s.v) < 0.05;
            if (still) { s.x = s.target; this.moving.delete(actor); }
            actor.set_scale(s.x, s.x);
        }
        this._rest();
    }

    stop() {
        this.moving.clear();
        this._rest();
    }

    _rest() {
        if (this.moving.size || !this.running) return;
        this.running = false;
        this.env.frames(false);
    }
};

class Tile {
    // A toggle (or action) tile: round icon bubble + title + subtitle.
    constructor(iconName, title, onClick, wide = true) {
        this.active = false;
        // wide tiles start at the left so their icons line up in columns; small ones are centred
        this.actor = new St.Button({style_class: 'lg-cc-tile ' + (wide ? 'lg-cc-wide' : 'lg-cc-small'),
                                    reactive: true, can_focus: true, track_hover: true, x_expand: true,
                                    x_align: wide ? St.Align.START : St.Align.MIDDLE});
        let box = new St.BoxLayout({vertical: !wide, style: 'spacing: ' + (wide ? 10 : 6) + 'px;'});
        // fixed 30x30 and never filled, so the bubble is always a circle. St.Bin's own x_align places
        // the icon inside it; the bubble's place in the tile is the actor's alignment (set_x_align).
        this.bubble = new St.Bin({style_class: 'lg-cc-bubble', x_expand: false, y_expand: false,
                                  x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE});
        this.bubble.set_x_align(Clutter.ActorAlign.CENTER);
        this.bubble.set_y_align(Clutter.ActorAlign.CENTER);
        this.bubble.set_size(30, 30);
        this.icon = new St.Icon({icon_name: iconName, icon_size: 16});
        this.bubble.set_child(this.icon);
        let labels = new St.BoxLayout({vertical: true, y_align: Clutter.ActorAlign.CENTER});
        this.title = new St.Label({text: title, style_class: 'lg-cc-title'});
        this.sub = new St.Label({text: '', style_class: 'lg-cc-sub'});
        labels.add_child(this.title);
        if (wide) labels.add_child(this.sub);
        if (!wide) this.title.x_align = Clutter.ActorAlign.CENTER;
        box.add_child(this.bubble);
        box.add_child(labels);
        this.actor.set_child(box);
        this.wide = wide;
        this.actor.connect('clicked', () => onClick(this));
    }

    set(active, subtitle, iconName) {
        this.active = !!active;
        if (subtitle !== undefined) this.sub.text = subtitle;
        if (iconName) this.icon.icon_name = iconName;
        if (this.active) this.bubble.add_style_class_name('lg-cc-on');
        else this.bubble.remove_style_class_name('lg-cc-on');
    }
}

class ControlCenterApplet extends Applet.IconApplet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        // two-toggle glyph like the macOS Control Center (own drawing, ships with the applet)
        let glyph = metadata.path + '/control-center-symbolic.svg';
        if (GLib.file_test(glyph, GLib.FileTest.EXISTS)) this.set_applet_icon_symbolic_path(glyph);
        else this.set_applet_icon_symbolic_name('preferences-system-symbolic');
        this.set_applet_tooltip('Control Center');

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this.notif = new Gio.Settings({schema_id: 'org.cinnamon.desktop.notifications'});
        this.color = new Gio.Settings({schema_id: 'org.cinnamon.settings-daemon.plugins.color'});
        this.theme = new Gio.Settings({schema_id: 'org.cinnamon.theme'});
        this._sigs = [
            [this.theme, this.theme.connect('changed::name', () => this._refreshAppearance())],
            [this.notif, this.notif.connect('changed::display-notifications', () => this._refreshSettings())],
            [this.color, this.color.connect('changed::night-light-enabled', () => this._refreshSettings())],
        ];
        this._volTimer = 0;
        this._pendingVol = null;
        this._closedId = 0;

        this.iface = new Gio.Settings({schema_id: 'org.cinnamon.desktop.interface'});
        this.timeline = new Clutter.Timeline({duration: 1000});
        this.timeline.set_repeat_count(-1);
        this._frameId = this.timeline.connect('new-frame', () => this.press.frame());
        this.press = new PressSprings({
            frames: on => { if (on) this.timeline.start(); else this.timeline.stop(); },
            now: () => GLib.get_monotonic_time() / 1e6,
            animate: () => this.iface.get_boolean('enable-animations'),
        });

        this._build();
        this.menu.connect('open-state-changed', (m, open) => {
            if (!open) return;
            this._dropPending();        // reopened before it had closed: a Sleep must not wait for later
            this._refreshAll();
        });
    }

    _build() {
        let root = new St.BoxLayout({vertical: true, style: 'padding: 6px 4px; spacing: 10px;'});

        // toggles: 2 x 2
        this.wifi = new Tile('network-wireless-symbolic', 'Wi-Fi', t => {
            run(['nmcli', 'radio', 'wifi', t.active ? 'off' : 'on'], () => this._refreshWifi());
            t.set(!t.active, t.active ? 'Turning off…' : 'Turning on…');
        });
        this.dnd = new Tile('notifications-disabled-symbolic', 'Do Not Disturb', t => {
            this.notif.set_boolean('display-notifications', t.active); // active (DND on) -> show again
        });
        this.night = new Tile('night-light-symbolic', 'Night Light', t => {
            this.color.set_boolean('night-light-enabled', !t.active);
        });
        this.gaming = new Tile('input-gaming-symbolic', 'Gaming Mode', t => {
            run([GLASS_PROFILE, t.active ? 'daily' : 'gaming'], () => this._refreshGaming());
            t.set(!t.active, '…');
        });
        this.mic = new Tile('audio-input-microphone-symbolic', 'Microphone', t => {
            run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SOURCE@', 'toggle'], () => this._refreshMic());
        });
        this.look = new Tile('weather-clear-night-symbolic', 'Appearance', t => {
            // the menu must be gone before the theme reloads
            this._closeThen(() => run([GLASS_APPEARANCE, 'toggle']));
        });
        let standby = new Tile('preferences-system-time-symbolic', 'StandBy', () => {
            this._closeThen(() => Util.spawn([GLASS_STANDBY]));
        });
        standby.set(false, 'Clock');
        let sleep = new Tile('system-suspend-symbolic', 'Sleep', () => {
            this._closeThen(() => Util.spawn(['systemctl', 'suspend']));
        });
        sleep.set(false, 'Sleep now');
        let glass = new Tile('glass-control-symbolic', 'Liquid Glass', () => {
            this.menu.close(); Util.spawn([GLASS_CONTROL]);
        });
        glass.set(false, 'Shape, light and colours');
        for (let tiles of [[this.wifi, this.dnd], [this.night, this.gaming], [this.mic, this.look], [standby, sleep], [glass]]) {
            let row = new St.BoxLayout({style: 'spacing: 10px;'});
            for (let t of tiles) row.add_child(t.actor);
            root.add_child(row);
        }

        // actions
        let shot = new Tile('camera-photo-symbolic', 'Screenshot', () => {
            this._closeThen(() => Util.spawn(['gnome-screenshot', '-i']));
        }, false);
        let settings = new Tile('preferences-system-symbolic', 'Settings', () => {
            this.menu.close(); Util.spawn(['cinnamon-settings']);
        }, false);
        let display = new Tile('preferences-desktop-display-symbolic', 'Display', () => {
            this.menu.close(); Util.spawn(['cinnamon-settings', 'display']);
        }, false);
        let wallpaper = new Tile('preferences-desktop-wallpaper-symbolic', 'Wallpaper', () => {
            this._closeThen(() => this._pickWallpaper());
        }, false);
        let row3 = new St.BoxLayout({style: 'spacing: 10px;'});
        for (let t of [shot, display, wallpaper, settings]) row3.add_child(t.actor);
        root.add_child(row3);

        // sound card
        let card = new St.BoxLayout({vertical: true, style_class: 'lg-cc-card'});
        let head = new St.BoxLayout({style: 'spacing: 8px;'});
        head.add_child(new St.Label({text: 'Sound', x_expand: true, style_class: 'lg-cc-title'}));
        this.volLabel = new St.Label({text: '', style_class: 'lg-cc-sub'});
        head.add_child(this.volLabel);
        card.add_child(head);
        let sliderRow = new St.BoxLayout({style: 'spacing: 4px;'});
        this.muteBtn = new St.Button({style_class: 'lg-cc-mute', y_align: Clutter.ActorAlign.CENTER});
        this.muteIcon = new St.Icon({icon_name: 'audio-volume-high-symbolic', icon_size: 16});
        this.muteBtn.set_child(this.muteIcon);
        this.muteBtn.connect('clicked', () => run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SINK@', 'toggle'], () => this._refreshVolume()));
        sliderRow.add_child(this.muteBtn);
        this.slider = new PopupMenu.PopupSliderMenuItem(0.5);
        this.slider.actor.x_expand = true;
        this.slider.connect('value-changed', (item, v) => this._setVolume(v));
        sliderRow.add_child(this.slider.actor);
        card.add_child(sliderRow);
        root.add_child(card);

        for (let t of [this.wifi, this.dnd, this.night, this.gaming, this.mic, this.look, standby, sleep, glass,
                       shot, settings, display, wallpaper]) this._answers(t.actor, t.bubble);
        this._answers(this.muteBtn, this.muteIcon);

        this.menu.addActor(root);
    }

    // St never announces its `pressed` property, but the :active style comes and goes with it.
    _answers(button, icon) {
        let down = false;
        icon.set_pivot_point(0.5, 0.5);
        button.connect('notify::pseudo-class', () => {
            if (button.has_style_pseudo_class('active') === down) return;
            down = !down;
            this.press.aim(icon, down);
        });
    }

    // Run fn once the menu has finished closing: a signal, not a guessed delay.
    _closeThen(fn) {
        this._dropPending();
        this._closedId = this.menu.connect('menu-animated-closed', () => {
            this.menu.disconnect(this._closedId);
            this._closedId = 0;
            fn();
        });
        this.menu.close(true);
    }

    _dropPending() {
        if (this._closedId) this.menu.disconnect(this._closedId);
        this._closedId = 0;
    }

    _pickWallpaper() {
        // the extension lives in this same process, but D-Bus keeps the two independent of each other
        Gio.DBus.session.call('org.Cinnamon', '/org/liquidglass/Wallpaper', 'org.liquidglass.Wallpaper', 'Pick',
            null, null, Gio.DBusCallFlags.NO_AUTO_START, 3000, null, (bus, res) => {
                try {
                    bus.call_finish(res);
                } catch (e) {
                    Util.spawn(['cinnamon-settings', 'backgrounds']);
                }
            });
    }

    _setVolume(v) {
        this._pendingVol = Math.max(0, Math.min(1, v));
        this.volLabel.text = Math.round(this._pendingVol * 100) + '%';
        if (this._volTimer) return;
        // at most ~16 volume commands per second while dragging
        this._volTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._volTimer = 0;
            if (this._pendingVol !== null) {
                run(['wpctl', 'set-volume', '@DEFAULT_AUDIO_SINK@', this._pendingVol.toFixed(2)]);
                this._pendingVol = null;
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _refreshAll() {
        this._refreshWifi();
        this._refreshSettings();
        this._refreshGaming();
        this._refreshVolume();
        this._refreshMic();
        this._refreshAppearance();
    }

    _refreshMic() {
        run(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SOURCE@'], (out) => {
            if (!/Volume:/.test(out)) { this.mic.set(false, 'No microphone', 'microphone-disabled-symbolic'); return; }
            let muted = out.includes('MUTED');
            this.mic.set(!muted, muted ? 'Muted' : 'On',
                         muted ? 'microphone-sensitivity-muted-symbolic' : 'audio-input-microphone-symbolic');
        });
    }

    _refreshAppearance() {
        let light = /Light/.test(this.theme.get_string('name'));
        this.look.set(!light, light ? 'Light' : 'Dark', light ? 'weather-clear-symbolic' : 'weather-clear-night-symbolic');
    }

    _refreshWifi() {
        run(['nmcli', '-t', '-f', 'WIFI', 'radio'], (out) => {
            let on = out.trim() === 'enabled';
            if (!on) { this.wifi.set(false, 'Off'); return; }
            run(['nmcli', '-t', '-f', 'ACTIVE,SSID', 'device', 'wifi', 'list', '--rescan', 'no'], (list) => {
                let line = list.split('\n').find(l => l.startsWith('yes:'));
                this.wifi.set(true, line ? line.slice(4).replace(/\\:/g, ':') : 'On, not connected');
            });
        });
    }

    _refreshSettings() {
        let dndOn = !this.notif.get_boolean('display-notifications');
        this.dnd.set(dndOn, dndOn ? 'On' : 'Off');
        let nightOn = this.color.get_boolean('night-light-enabled');
        this.night.set(nightOn, nightOn ? 'On' : 'Off');
    }

    _refreshGaming() {
        let on = GLib.file_test(GAMING_STATE, GLib.FileTest.EXISTS);
        this.gaming.set(on, on ? 'On (effects off)' : 'Off');
    }

    _refreshVolume() {
        run(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SINK@'], (out) => {
            let m = out.match(/Volume:\s*([0-9.]+)/);
            if (!m) { this.volLabel.text = 'no output device'; return; }
            let v = Math.min(1, parseFloat(m[1]));
            let muted = out.includes('MUTED');
            this.slider.setValue(v);
            this.volLabel.text = muted ? 'Muted' : Math.round(v * 100) + '%';
            this.muteIcon.icon_name = muted ? 'audio-volume-muted-symbolic' : 'audio-volume-high-symbolic';
        });
    }

    on_applet_clicked() {
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        if (this._volTimer) { GLib.source_remove(this._volTimer); this._volTimer = 0; }
        if (this._closedId) { this.menu.disconnect(this._closedId); this._closedId = 0; }
        for (let [obj, id] of this._sigs) { try { obj.disconnect(id); } catch (e) {} }
        this._sigs = [];
        this.press.stop();
        this.timeline.disconnect(this._frameId);
        this.menu.destroy();
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new ControlCenterApplet(metadata, orientation, panelHeight, instanceId);
}
