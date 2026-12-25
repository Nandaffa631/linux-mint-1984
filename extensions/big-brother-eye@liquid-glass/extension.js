// Big Brother Eye (liquid-glass-project)
//
// A living eye in place of the menu button's icon. This file only hosts it: it finds the menu applet,
// puts a drawing area where the icon was, and tells the eye what the shell knows (menu open, hover,
// press, a game running, can it be seen). glassEye.js draws it and decides what it does; eyeHost.js
// runs it, and only while something moves. Disable puts the applet's icon and tooltip back.

const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Clutter = imports.gi.Clutter;
const Main = imports.ui.main;
const AppletManager = imports.ui.appletManager;
const Tooltips = imports.ui.tooltips;

const E = require('./glassEye');
const Host = require('./eyeHost');

const MENU_UUID = 'menu@cinnamon.org';
const TOOLTIP = 'BIG BROTHER IS WATCHING YOU';
const ICON_OF_BAR = 0.72;               // 20 px on a 28 px bar, 24 px on a 34 px bar
const TIP_GAP = 4;                      // px between a floating bar and our tooltip
const RETRY_S = [0.1, 0.5, 1, 2, 4, 8]; // waiting for the menu applet to (re)appear; then signals only
// GameMode's profile switch leaves this file behind while a game runs (scripts/glass-profile).
const GAMING_STATE = GLib.get_user_state_dir() + '/glass-profile/saved';

let watcher = null;

class BigBrother {
    constructor() {
        this.applet = null; this.box = null; this.area = null; this.eye = null;
        this.signals = []; this.hooked = [];
        this.retryId = 0; this.tries = 0; this.sizeId = 0;
        this.menuOpen = false; this.gaming = false; this.tip = null; this.tipTimer = 0;

        this.watchGame();

        // anything that can bring the applet, take it away or move it
        for (let key of ['enabled-applets', 'panels-enabled', 'panels-height'])
            this.on(this.signals, global.settings, 'changed::' + key, () => this.retry(true));
        this.on(this.signals, Main.layoutManager, 'monitors-changed', () => this.retry(true));
        this.on(this.signals, global.display, 'in-fullscreen-changed', () => { if (this.eye) this.eye.look(); });

        this.retry(true);
    }

    on(list, object, signal, fn) { list.push([object, object.connect(signal, fn)]); }

    drop(list) {
        for (let [object, id] of list) { try { object.disconnect(id); } catch (e) {} }
        list.length = 0;
    }

    watchGame() {
        let file = Gio.File.new_for_path(GAMING_STATE);
        try {
            GLib.mkdir_with_parents(GLib.path_get_dirname(GAMING_STATE), 0o700);
            this.gameMonitor = file.monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this.gameMonitor.connect('changed', () => {
                this.gaming = file.query_exists(null);
                if (this.eye) this.eye.poke();
            });
        } catch (e) {
            global.logError('big-brother-eye: cannot watch ' + GAMING_STATE + ': ' + e);
        }
        this.gaming = file.query_exists(null);
    }

    // ---- finding the applet ----

    findApplet() {
        let list = (AppletManager.getRunningInstancesForUuid(MENU_UUID) || [])
            .filter(a => a && a._applet_icon_box && a.panel && a.actor.get_stage());
        return list.find(a => a.panel.panelPosition === 0) || list[0] || null;
    }

    // Look again soon (and a few times more if the applet is not there yet).
    retry(fresh) {
        if (fresh) this.tries = 0;
        if (this.retryId || this.tries >= RETRY_S.length) return;
        this.retryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RETRY_S[this.tries++] * 1000, () => {
            this.retryId = 0;
            try {
                if (!this.refresh()) this.retry(false);
            } catch (e) {
                global.logError('big-brother-eye: ' + e + '\n' + (e.stack || ''));
                this.unhook();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // Make the screen match the settings. False while there is no menu applet to sit on.
    refresh() {
        let found = this.findApplet();
        if (found !== this.applet) {
            this.unhook();
            if (found) this.hook(found);
        }
        if (this.applet) {
            this.fit();
            this.eye.look();
        }
        return !!this.applet;
    }

    hook(applet) {
        this.applet = applet;
        this.box = applet._applet_icon_box;
        this.savedTooltip = applet._applet_tooltip_text;
        applet.set_applet_tooltip(TOOLTIP);
        this.holdTooltip(applet);
        this.patchTooltip();

        this.area = new St.DrawingArea({ style_class: 'applet-icon' });
        this.box.set_child(this.area);
        this.fit();

        this.eye = new Host.Eye({
            E, area: this.area, brain: {},
            sense: () => ({ hovered: applet.actor.hover, menuOpen: this.menuOpen, gaming: this.gaming }),
            shown: () => this.shown(),
        });

        let h = this.hooked;
        this.menuOpen = !!(applet.menu && applet.menu.isOpen);
        if (applet.menu) {
            this.on(h, applet.menu, 'open-state-changed', (menu, open) => {
                this.menuOpen = open;
                this.eye.poke();                    // the glare starts in the frame of the click
            });
        }
        // captured: the eye answers the press before the applet opens its menu on it
        this.on(h, applet.actor, 'captured-event', (actor, event) => {
            if (event.type() === Clutter.EventType.BUTTON_PRESS && event.get_button() === 1) this.eye.press();
            return Clutter.EVENT_PROPAGATE;
        });
        this.on(h, applet.actor, 'notify::hover', () => this.eye.poke());
        // the applet puts its own icon back whenever it restyles
        this.on(h, this.box, 'notify::child', () => {
            if (this.box.get_child() !== this.area) this.box.set_child(this.area);
        });
        this.on(h, applet.panel.actor, 'notify::y', () => this.eye.look());       // autohide
        this.on(h, applet.panel.actor, 'notify::height', () => this.refit());
        this.on(h, applet.panel, 'size-changed', () => this.refit());
        // a reload takes the old applet off the panel without destroying it
        this.on(h, applet.actor, 'parent-set', () => { if (!applet.actor.get_parent()) this.lost(); });
        this.on(h, applet.actor, 'destroy', () => this.lost());
        this.on(h, this.area, 'destroy', () => this.lost());
    }

    // The applet or our area is gone: forget them and look for the new one.
    lost() {
        this.unhook();
        this.retry(true);
    }

    unhook() {
        if (!this.applet) return;
        let { applet, box, area, eye } = this;
        this.applet = this.box = this.area = this.eye = null;
        this.drop(this.hooked);
        if (this.sizeId) { GLib.source_remove(this.sizeId); this.sizeId = 0; }
        if (eye) eye.destroy();
        this.unpatchTooltip();
        this.releaseTooltip(applet);
        // each step on its own: during a reload some of these are already gone
        try { if (box.get_child() === area) box.set_child(applet._applet_icon || null); } catch (e) {}
        try { applet.set_applet_tooltip(this.savedTooltip || ''); } catch (e) {}
        try { area.destroy(); } catch (e) {}
    }

    // ---- size and visibility ----

    fit() {
        let panel = this.applet.panel.actor;
        let bar = Math.min(panel.height, panel.width);     // thickness, whichever way the panel runs
        let size = Math.max(16, Math.round(bar * ICON_OF_BAR));
        if (size !== this.size || this.area.width !== size) {
            this.size = size;
            this.area.set_size(size, size);
        }
    }

    // out of the allocation that reports the new height
    refit() {
        if (this.sizeId) return;
        this.sizeId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this.sizeId = 0;
            if (this.applet) { this.fit(); this.eye.look(); }
            return GLib.SOURCE_REMOVE;
        });
    }

    shown() {
        let panel = this.applet && this.applet.panel;
        return !!panel && !panel._hidden && !global.display.get_monitor_in_fullscreen(panel.monitorIndex);
    }

    // ---- tooltip ----
    // The applet may set its own text while we are on it: keep it for later and leave ours showing.
    holdTooltip(applet) {
        this.ownSetter = Object.prototype.hasOwnProperty.call(applet, 'set_applet_tooltip')
            ? applet.set_applet_tooltip : null;
        applet.set_applet_tooltip = text => { this.savedTooltip = text; };
    }

    releaseTooltip(applet) {
        if (this.ownSetter) applet.set_applet_tooltip = this.ownSetter;
        else delete applet.set_applet_tooltip;
    }

    // A floating bar ends lower than its height says, so Cinnamon's label would overlap it.
    clearBar(label) {
        let panel = this.applet && this.applet.panel;
        if (!panel || panel.panelPosition !== 0) return;
        let bar = panel.actor;
        let bottom = Math.ceil(bar.get_transformed_position()[1] + bar.get_transformed_size()[1]);
        if (label.y < bottom + TIP_GAP) label.set_position(label.x, bottom + TIP_GAP);
    }

    // The applet tooltip is a plain #Tooltip label. Patch just this instance so the glass capsule
    // grows/fades in instead of popping, and fades away when the pointer leaves. Other tooltips
    // (window list, other applets) are left untouched.
    patchTooltip() {
        let t = this.applet._applet_tooltip;
        if (!t || !t._tooltip) return;
        let self = this;
        this.tip = t;
        t.show = function() {
            // Call the prototype, not a cached copy: BlurCinnamon may patch it after we load, and
            // its backdrop blur must still run underneath our pop-in animation.
            let r = Tooltips.PanelItemTooltip.prototype.show.apply(this, arguments);
            let a = this._tooltip;
            if (!a || a.is_finalized()) return r;
            self.clearBar(a);                   // the glass behind follows the label
            let token = (this._lgToken || 0) + 1;
            this._lgToken = token;
            a.remove_all_transitions();
            a.set_pivot_point(0.5, 0.0);
            // With the BlurCinnamon tooltip blur on, the glass backdrop is a separate actor; fade it
            // too. The label is held transparent for a few frames because BlurCinnamon restores its
            // opacity once on the first redraw, which would cut a fade started immediately.
            let glass = (a.get_style() || '').indexOf('background-gradient') !== -1;
            if (glass) {
                blurActors().forEach(b => {
                    b.remove_all_transitions();
                    b.set_opacity(0);
                    b.ease({ opacity: 255, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
                });
                a.set_opacity(0);
                a.set_scale(1, 1);
                a.set_translation(0, 0, 0);
                let held = 0;
                self.stopTipTimer();
                self.tipTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                    if (self.tip === this && this._lgToken === token && !a.is_finalized()) {
                        if (held < 2) { a.set_opacity(0); held++; return GLib.SOURCE_CONTINUE; }
                        a.ease({ opacity: 255, duration: 170, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
                    }
                    self.tipTimer = 0;
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                a.set_opacity(0);
                a.set_scale(0.92, 0.92);
                a.set_translation(0, -6, 0);
                a.ease({ opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0,
                         duration: 200, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            }
            return r;
        };
        t.hide = function() {
            let a = this._tooltip;
            if (!a || a.is_finalized() || !a.visible) return Tooltips.Tooltip.prototype.hide.apply(this, arguments);
            this._lgToken = (this._lgToken || 0) + 1;
            blurActors().forEach(b => {
                if (!b.visible) return;
                b.remove_all_transitions();
                b.ease({ opacity: 0, duration: 130, mode: Clutter.AnimationMode.EASE_IN_QUAD });
            });
            a.remove_all_transitions();
            a.ease({ opacity: 0, duration: 130, mode: Clutter.AnimationMode.EASE_IN_QUAD,
                     onComplete: () => {
                         Tooltips.Tooltip.prototype.hide.call(this);
                         // The backdrop actor is shared by every tooltip; leave it ready for the next one.
                         blurActors().forEach(b => { b.remove_all_transitions(); b.set_opacity(255); });
                     } });
        };
    }

    stopTipTimer() {
        if (this.tipTimer) { GLib.source_remove(this.tipTimer); this.tipTimer = 0; }
    }

    unpatchTooltip() {
        this.stopTipTimer();
        let t = this.tip;
        if (!t) return;
        this.tip = null;
        try {
            let a = t._tooltip;
            if (a && !a.is_finalized()) {
                a.remove_all_transitions();
                a.set_opacity(255);
                a.set_scale(1, 1);
                a.set_translation(0, 0, 0);
            }
            blurActors().forEach(b => { b.remove_all_transitions(); b.set_opacity(255); });
        } catch (e) {}
        // Drop our instance overrides so the tooltip falls back to whatever the prototype chain
        // currently has (BlurCinnamon's or the stock Cinnamon methods).
        delete t.show;
        delete t.hide;
    }

    destroy() {
        if (this.retryId) { GLib.source_remove(this.retryId); this.retryId = 0; }
        this.drop(this.signals);
        if (this.gameMonitor) { this.gameMonitor.cancel(); this.gameMonitor = null; }
        this.unhook();
    }
}

// The BlurCinnamon backdrop actors live in the overlay group and carry this tag.
function blurActors() {
    return global.overlay_group.get_children().filter(c => c && c._blurCinnamonName === 'Tooltips');
}

function init() {}

function enable() {
    watcher = new BigBrother();
    // hooks for scripts/checks/test-eye.sh
    global.__lgEyeProbe = () => watcher && watcher.eye ? watcher.eye.probe() : 'no eye';
    global.__lgEyeGaming = on => {
        if (!watcher) return 'off';
        watcher.gaming = !!on;
        if (watcher.eye) watcher.eye.poke();
        return on ? 'gaming' : 'daily';
    };
}

function disable() {
    delete global.__lgEyeProbe;
    delete global.__lgEyeGaming;
    if (watcher) { watcher.destroy(); watcher = null; }
}
