// Mac Dock FX (Liquid Glass): how the desktop moves. The dock swell, press and launch hop, the floating
// top bar, menus that open out of their button, macOS-style banners, and the sway of the glass.
// One frame-clock ticker drives all of it and stops when nothing moves. disable() undoes everything.
//
//   spring.js, maths.js, ticker.js   the motion core (tested headless)
//   sway.js                          shader sway of the glass (needs the patched Blur Cinnamon)
//   dock.js, topbar.js, menus.js     the three surfaces
const AppletManager = imports.ui.appletManager;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const GObject = imports.gi.GObject;
const Gio = imports.gi.Gio;
const St = imports.gi.St;
const Main = imports.ui.main;
const Tooltips = imports.ui.tooltips;
const MessageTray = imports.ui.messageTray;
const ModalDialog = imports.ui.modalDialog;
const OsdWindow = imports.ui.osdWindow;
const { Ticker } = require('./ticker');
const { Sway } = require('./sway');
const { Spring, tween } = require('./spring');
const { Dock } = require('./dock');
const { TopBar } = require('./topbar');
const { Menus } = require('./menus');

const DOCK_CONFIG = '/cinnamon/spices/centered-cinnamon-dock@mostlynick3/centered-cinnamon-dock@mostlynick3.json';

let ticker = null, sway = null, dock = null, topBar = null, menus = null;
let originalTooltipShow = null;
let originalDialogOpen = null;
let dialogHovers = new Map();   // open dialog -> undo
let hoveredCard = null, dropCardHover = null;   // the banner that answers the pointer
let glassSignalId = 0;          // "the pointer entered one of our own windows"
let originalOsdShow = null;
let droppable = new Map();   // desklet -> [draggable, signal id]
let deskletIds = 0;
let logCount = 0;
let DEBUG = false;
let frameSig = 0, frameLogId = 0, frameTimes = [];   // debug only: frame pacing stats
let beforeSig = 0, paintStart = 0, paintTimes = [];
let layoutMark = 0, layoutTimes = [];   // debug: resize applied -> paint start
let menuApplet = null;       // the main menu applet we sped up
let menuOpenId = 0;
let trayPatched = null;      // Main.messageTray we gave macOS-style banner animations
let origEndSessionCaps = null;   // EndSessionDialog.prototype._getCapabilities before StandBy was added

function init(metadata) {}

// The dock extension's own settings say whether the top bar floats and how far from the edge
function dockSettings() {
    try {
        const file = Gio.File.new_for_path(GLib.get_user_config_dir() + DOCK_CONFIG);
        const [, bytes] = file.load_contents(null);
        const panels = JSON.parse(new TextDecoder().decode(bytes))['panel-settings'].value;
        return { top: panels.monitor0_top || {}, bottom: panels.monitor0_bottom || {} };
    } catch (e) {
        return { top: {}, bottom: {} };
    }
}

function enable() {
    DEBUG = GLib.file_test(GLib.get_user_cache_dir() + '/mac-dock-fx-debug', GLib.FileTest.EXISTS);
    const settings = dockSettings();
    ticker = new Ticker();
    global.lgBusy = () => !!(ticker && ticker.busy);   // Blur Cinnamon postpones its gc() while true
    sway = new Sway(ticker, undefined, motionOn);
    dock = new Dock(ticker, sway);
    topBar = new TopBar(ticker, sway, { gap: settings.top.lgGap ?? 6, floating: settings.top.lgFloating !== false });

    // where the dock rests, whether or not it is on screen right now
    const dockRest = () => {
        const panel = dock.applet && dock.applet.panel;
        if (!panel) return null;
        const monitor = Main.layoutManager.primaryMonitor;
        return monitor.y + monitor.height - panel.actor.height + (settings.bottom.heightOffset ?? -10);
    };
    const dockTop = source => dock.applet && dock.applet.panel.actor.contains(source) ? dockRest() : null;
    menus = new Menus(ticker, sway, { topBar, dockTop, dockRest });

    patchTooltips();
    patchNotifications();
    patchEndSessionDialog();
    patchDialogs();
    patchOsd(() => dockOnScreen() ? dockRest() : null);
    watchGlassWindows();
    if (DEBUG) startFrameStats();
    topBar.onChildrenChanged = patchMenuApplet;
    dock.onAttached = patchMenuApplet;
    topBar.enable();
    dock.enable();
    menus.enable();
    watchDesklets();
    patchMenuApplet();
}

function disable() {
    unwatchDesklets();
    menus.disable();
    dock.disable();
    topBar.disable();
    unpatchTooltips();
    unpatchDialogs();
    unpatchOsd();
    if (glassSignalId) Gio.DBus.session.signal_unsubscribe(glassSignalId);
    glassSignalId = 0;
    unpatchMenuApplet();
    unpatchNotifications();
    unpatchEndSessionDialog();
    stopFrameStats();
    sway.disable();
    ticker.stop();
    delete global.lgBusy;
    ticker = sway = dock = topBar = menus = null;
}

// The dock is really there to be seen (not slid away, not under a fullscreen window)
function dockOnScreen() {
    const panel = dock && dock.applet && dock.applet.panel;
    const monitor = Main.layoutManager.primaryMonitor;
    return !!panel && panel.actor.visible && panel.actor.y < monitor.y + monitor.height - panel.actor.height / 2 &&
        !global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex);
}

// The volume and brightness OSD sits bottom centre, over the dock, and its glass would be under the
// dock's icons. While the dock is there the OSD rests 12 px above it. A margin, not a translation:
// it is part of the allocation, so Blur Cinnamon's glass goes with it.
const OSD_GAP = 12;
function patchOsd(dockTopNow) {
    originalOsdShow = OsdWindow.OsdWindow.prototype.show;
    const original = originalOsdShow;
    OsdWindow.OsdWindow.prototype.show = function (...args) {
        try {
            let raise = 0;
            const top = this._monitorIndex === Main.layoutManager.primaryIndex ? dockTopNow() : null;
            if (top !== null) {
                const work = global.workspace_manager.get_active_workspace().get_work_area_for_monitor(this._monitorIndex);
                const own = this._hbox.get_theme_node().get_margin(St.Side.BOTTOM);
                raise = Math.max(0, work.y + work.height - own - (top - OSD_GAP));
            }
            if (this.margin_bottom !== raise) this.margin_bottom = raise;
        } catch (e) {
            global.logError('mac-dock-fx: OSD place: ' + e);
        }
        return original.apply(this, args);
    };
}

function unpatchOsd() {
    if (!originalOsdShow) return;
    OsdWindow.OsdWindow.prototype.show = originalOsdShow;
    originalOsdShow = null;
    for (const osd of Main.osdWindowManager?._osdWindows || []) osd.margin_bottom = 0;
}

// Our own windows that are glass (the Ministry of Truth) get their pointer events from X, not from
// the shell, so the app says when the pointer comes in and the glass under it answers.
function watchGlassWindows() {
    glassSignalId = Gio.DBus.session.signal_subscribe(null, 'org.liquidglass.Glass', 'PointerEntered',
        '/org/liquidglass/Glass', null, Gio.DBusSignalFlags.NONE, () => {
            try { touchWindowUnderPointer(); } catch (e) { global.logError('mac-dock-fx: window glass: ' + e); }
        });
}

function touchWindowUnderPointer() {
    const [x, y] = global.get_pointer();
    for (const actor of global.get_window_actors().reverse()) {   // topmost first
        const rect = actor.meta_window.get_frame_rect();
        if (x < rect.x || x >= rect.x + rect.width || y < rect.y || y >= rect.y + rect.height) continue;
        if (!actor._lgViewport) return;                          // something else is on top
        // GTK reports one visit twice when the pointer lands on a field (the window, then the
        // field): one ripple per visit
        const now = GLib.get_monotonic_time() / 1e6, before = actor._lgEntered || 0;
        actor._lgEntered = now;
        if (now - before < 0.8) return;
        // pushed inwards from the nearest edge, which is where it came in
        const edges = [[x - rect.x, 1, 0], [rect.x + rect.width - x, -1, 0],
                       [y - rect.y, 0, 1], [rect.y + rect.height - y, 0, -1]];
        const [, dx, dy] = edges.sort((a, b) => a[0] - b[0])[0];
        sway.kick(actor, { x, y, amplitude: 4, bendX: 50 * dx, bendY: 50 * dy });
        return;
    }
}

// Dialogs (power, confirm, run, password) ripple once as they open, and answer the pointer
function patchDialogs() {
    originalDialogOpen = ModalDialog.ModalDialog.prototype.open;
    const original = originalDialogOpen;
    ModalDialog.ModalDialog.prototype.open = function (...args) {
        const opened = original.apply(this, args);
        if (opened && sway) {
            sway.kick(this, { amplitude: 7, bendY: 120 });
            try { hoverDialog(this); } catch (e) { global.logError('mac-dock-fx: dialog hover: ' + e); }
        }
        return opened;
    };
}

function hoverDialog(dialog) {
    const card = dialog.dialogLayout?._dialog;
    if (!card || dialogHovers.has(dialog)) return;
    const reactive = card.reactive;
    card.reactive = true;       // or the gaps between its buttons would not count as the card
    const stop = sway.hover(card);
    const ids = [];
    const undo = alive => {
        dialogHovers.delete(dialog);
        if (!alive) return;
        for (const id of ids) dialog.disconnect(id);
        stop();
        card.reactive = reactive;
    };
    ids.push(dialog.connect('closed', () => undo(true)), dialog.connect('destroy', () => undo(false)));
    dialogHovers.set(dialog, undo);
}

function unpatchDialogs() {
    if (originalDialogOpen) ModalDialog.ModalDialog.prototype.open = originalDialogOpen;
    originalDialogOpen = null;
    for (const undo of [...dialogHovers.values()]) undo(true);
}

// A desklet dropped after a drag lands with a sway. Desklets load after extensions.
function watchDesklets() {
    const DeskletManager = imports.ui.deskletManager;
    const attach = () => {
        for (const { desklet } of DeskletManager.definitions || []) {
            if (!desklet || droppable.has(desklet) || !desklet._draggable) continue;
            const id = desklet._draggable.connect('drag-end',
                () => sway.kick(desklet.actor, { amplitude: 5, bendY: 110 }));
            const gone = desklet.actor.connect('destroy', () => droppable.delete(desklet));
            droppable.set(desklet, [desklet._draggable, id, gone]);
        }
    };
    // a drag starts with a press on the desklet, so looking then is early enough
    deskletIds = global.stage.connect('captured-event', (stage, event) => {
        if (event.type() === Clutter.EventType.BUTTON_PRESS) attach();
        return Clutter.EVENT_PROPAGATE;
    });
    attach();
}

function unwatchDesklets() {
    if (deskletIds) global.stage.disconnect(deskletIds);
    deskletIds = 0;
    for (const [desklet, [draggable, id, gone]] of droppable) {
        draggable.disconnect(id);
        desklet.actor.disconnect(gone);
    }
    droppable.clear();
}

// ---- power dialog: a StandBy button, and "Suspend" called "Sleep" ----
// The Shut Down dialog (Super menu -> power, or the power key) offers Cancel / Suspend / Restart /
// Shut Down. Add "StandBy" (the full-screen clock; leaving it goes to the lock screen) next to
// Suspend, and show Suspend as "Sleep", which is what it is (suspend to RAM, like Windows sleep).
const DIALOG_MODE_SHUTDOWN = 1;   // endSessionDialog.js DialogMode.SHUTDOWN (not exported: a module const)
function patchEndSessionDialog() {
    let mod = imports.ui.endSessionDialog;
    let proto = mod.EndSessionDialog.prototype;
    if (origEndSessionCaps) return;
    origEndSessionCaps = proto._getCapabilities;
    let original = origEndSessionCaps;
    let standby = GLib.get_home_dir() + '/.local/bin/glass-standby';
    let suspendLabel = imports.gettext.domain('cinnamon').gettext('Suspend');
    proto._getCapabilities = function(result, error) {
        original.call(this, result, error);
        try {
            if (error || this._mode !== DIALOG_MODE_SHUTDOWN) return;
            let buttons = this.buttonLayout.get_children();
            let sleepBtn = buttons.find(b => b.label === suspendLabel || b.label === 'Suspend');
            if (sleepBtn) sleepBtn.label = 'Sleep';
            if (!GLib.file_test(standby, GLib.FileTest.IS_EXECUTABLE)) return;
            let btn = this.addButton({
                label: 'StandBy',
                action: () => {
                    this._dialogProxy.CancelRemote();   // close the dialog the normal way
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                        imports.misc.util.spawn([standby, '--idle']);   // --idle: leaving shows the lock screen
                        return GLib.SOURCE_REMOVE;
                    });
                },
            });
            let at = sleepBtn ? buttons.indexOf(sleepBtn) : 1;
            this.buttonLayout.set_child_at_index(btn, Math.max(0, at));
        } catch (e) {
            global.logError('mac-dock-fx: power dialog StandBy button: ' + e);
        }
    };
}

function unpatchEndSessionDialog() {
    if (!origEndSessionCaps) return;
    imports.ui.endSessionDialog.EndSessionDialog.prototype._getCapabilities = origEndSessionCaps;
    origEndSessionCaps = null;
}

// ---- notification banners like macOS ----
// Cinnamon fades a banner in and slides it up when it goes. Here: it comes in from the right with a soft
// spring, and slides out to the right when it goes. Both run on the shared ticker, not on Clutter's wall
// clock: a late frame delays them and never skips the start, and remove_all_transitions() from Cinnamon
// or Blur cannot swallow the completion the tray's state waits for. Blur Cinnamon hooks the prototype's
// _hideNotification, so hiding still goes through the prototype chain and only the animation is replaced.
// Its glass follows the bin's translation, scale and opacity.
const BANNER_FROM_X = 36, BANNER_FROM_SCALE = 0.96;
const BANNER_FADE_IN = 0.14, BANNER_LEAVE = 0.18;   // seconds
let bannerJob = null;          // the banner's animation, in or out: never both

// the main switch of the Effects page and the one for windows, together as in Cinnamon's windowManager.js
function motionOn() {
    return Main.animations_enabled && global.settings.get_boolean('desktop-effects');
}

function dropBannerJob() {
    if (bannerJob) bannerJob.cancel();
    bannerJob = null;
}

// fresh: not on screen yet. Otherwise it goes on from wherever it is, also back from half way out.
function arriveBanner(tray, fresh) {
    const bin = tray._notificationBin, notification = tray._notification;
    // an update must not start the entrance again
    if (bannerJob && bannerJob.arriving === notification) return;
    dropBannerJob();
    const x = fresh ? BANNER_FROM_X : bin.translation_x;
    const scale = fresh ? BANNER_FROM_SCALE : bin.scale_x;
    const opacity = fresh ? 0 : bin.opacity;
    const place = (p, fade) => {
        const s = 1 + (scale - 1) * (1 - p);
        bin.translation_x = x * (1 - p);
        bin.set_scale(s, s);
        bin.opacity = Math.round(opacity + (255 - opacity) * fade);
    };
    const arrived = () => {
        bannerJob = null;
        place(1, 1);
        // Chrome took the pointer region while the bin was off its place, and a translation or scale does
        // not make it look again. Cinnamon's own tray asks for a new one with this call.
        try {
            Main.layoutManager._chrome.modifyActorParams(bin, {});
        } catch (err) {
            global.logError('mac-dock-fx: banner input region: ' + err);
        }
        if (tray._notification && tray._notificationState === MessageTray.State.SHOWING)
            tray._showNotificationCompleted();
    };
    if (!motionOn()) return arrived();
    place(0, 0);
    const spring = new Spring('toast', x === 0 && scale === 1 ? 1 : 0, 0.002);
    spring.to(1);
    let time = 0;
    const job = {
        arriving: notification,
        cancel() { ticker.remove(job); },
        finish() { ticker.remove(job); arrived(); },
    };
    bannerJob = job;
    ticker.add(job, dt => {
        time += dt;
        const moving = spring.step(dt);
        if (!moving && time >= BANNER_FADE_IN) {
            job.finish();
            return false;
        }
        place(spring.x, 1 - Math.pow(1 - Math.min(1, time / BANNER_FADE_IN), 3));
        return true;
    });
}

// done: what Cinnamon's own ease did when the banner was gone
function leaveBanner(tray, done) {
    dropBannerJob();
    const bin = tray._notificationBin;
    const x = bin.translation_x, scale = bin.scale_x, opacity = bin.opacity;
    const away = Math.round(bin.width * 0.5) + 48;
    const place = p => {
        const quick = p * p * p, s = scale + (0.96 - scale) * quick;
        bin.translation_x = x + (away - x) * quick;
        bin.set_scale(s, s);
        bin.opacity = Math.round(opacity * (1 - p * p));
    };
    const gone = () => {
        bannerJob = null;                // first: done() may show the next banner at once
        bin.translation_x = 0;
        bin.set_scale(1, 1);
        if (done) done();
    };
    bin.set_pivot_point(1.0, 0.0);
    if (!motionOn()) {
        bin.opacity = 0;
        return gone();
    }
    bannerJob = tween(ticker, BANNER_LEAVE, place, gone);
}

function patchNotifications() {
    let tray = Main.messageTray;
    if (!tray || trayPatched) return;
    tray._updateShowingNotification = function() {
        let bin = this._notificationBin;
        bin.remove_all_transitions();
        this._notificationState = MessageTray.State.SHOWING;
        // Cinnamon sets a new banner to 0; anything above that is already on screen
        let fresh = bin.opacity === 0 && !(bannerJob && bannerJob.arriving === this._notification);
        bin.set_pivot_point(1.0, 0.0);
        const card = this._notification && this._notification.actor;
        hoverCard(card);
        // next frame: by then Blur Cinnamon has put its glass behind the card
        if (fresh && sway && card) Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
            if (sway && bin.child === card) sway.kick(card, { amplitude: 5, bendY: 90 });
            return false;
        });
        arriveBanner(this, fresh);
    };
    tray._hideNotification = function() {
        hoverCard(null);
        let bin = this._notificationBin;
        let leaving = null;
        bin.ease = function(params) { leaving = params; };   // caught here, animated below
        try {
            Object.getPrototypeOf(this)._hideNotification.call(this);
        } finally {
            delete bin.ease;
            if (leaving) leaveBanner(this, leaving.onComplete);
        }
    };
    trayPatched = tray;
}

// the banner on screen answers the pointer
function hoverCard(card) {
    if (card === hoveredCard) return;
    if (dropCardHover) dropCardHover();
    hoveredCard = card || null;
    dropCardHover = card && sway ? sway.hover(card) : null;
}

function unpatchNotifications() {
    hoverCard(null);
    if (!trayPatched) return;
    const tray = trayPatched;
    trayPatched = null;
    try { delete tray._updateShowingNotification; delete tray._hideNotification; } catch (e) {}
    // end what is under way, so the tray's state moves on: a banner that was leaving is gone, and the
    // next one is Cinnamon's own again
    try { if (bannerJob) bannerJob.finish(); } catch (e) { global.logError('mac-dock-fx: banner: ' + e); }
    bannerJob = null;
    try { tray._notificationBin.translation_x = 0; tray._notificationBin.set_scale(1, 1); } catch (e) {}
}

// ---- main menu opens smoothly ----
// Measured: opening the main menu froze one frame for ~240 ms. Right after opening, Cinnamon's menu
// re-shows all its app buttons from an idle callback, i.e. in the middle of the open animation.
// (Keeping them shown made it worse, ~600 ms, because then every open lays them all out first.)
// menus.js holds back the idle work of a menu marked _lgDeferIdle until its open animation has landed.
function patchMenuApplet() {
    let inst = null;
    try { inst = AppletManager.getRunningInstancesForUuid('menu@cinnamon.org')[0] || null; } catch (e) {}
    if (!inst || inst === menuApplet || !inst.menu) return;
    unpatchMenuApplet();
    inst.menu._lgDeferIdle = true;
    // Cinnamon shares the width between categories and apps, and long app descriptions squeeze the
    // categories into "All Applicatio...": give them their natural width, the apps take the rest.
    menuOpenId = inst.menu.connect('open-state-changed', (menu, open) => {
        const list = inst.categoriesBox, column = inst.categoriesScrollView;
        if (open && list && column) column.min_width = Math.ceil(list.get_preferred_width(-1)[1]);
    });
    // Resizing the menu by dragging its edge re-lays out the whole app list on every pointer event; a
    // gaming mouse sends 500-1000 of them per second. Apply at most one new size per frame (the last one).
    if (typeof inst._onBoxResized === 'function') {
        let origResized = inst._onBoxResized;
        let pending = null;
        let parked = null;   // app buttons hidden for the duration of a resize drag
        let pausedBlur = null; // Blur Cinnamon backdrop actors paused for the duration of a resize drag
        let blockedIds = [];   // Blur Cinnamon's per-menu handlers blocked during the drag
        const KEEP = 12;     // visible app buttons kept while resizing (about one screenful)
        inst._onBoxResized = function(w, h) {
            if (DEBUG) global.log(`mdfx resize request ${Math.round(w)}x${Math.round(h)} pending=${!!pending}`);
            let r = inst._resizer;
            // Every size step re-lays out every app button (hundreds), ~300 ms each. While dragging, park
            // the ones past the first KEEP visible; they come back exactly as they were when the drag ends.
            if (r && r.resizingInProgress && !parked) {
                parked = [];
                let kept = 0;
                for (let b of (inst._applicationsButtons || [])) {
                    if (!b.actor.visible) continue;
                    if (kept < KEEP) { kept++; continue; }
                    b.actor.hide(); parked.push(b.actor);
                }
                // Blur Cinnamon re-sizes/re-clips its backdrop on every size step (~10 ms per frame, measured):
                // pause it while dragging (the menu shows its plain tinted glass), bring it back on release.
                pausedBlur = blurBackdropsFor(inst.menu.actor);
                pausedBlur.forEach(a => a.hide());
                // Blur also re-clips on every 'notify::allocation' and walks the whole menu tree for accent
                // colours on every 'queue-relayout' of the menu. Hold both until the drag ends.
                blockedIds = [];
                try {
                    let sm = inst.menu.blurCinnamonSignalManager;
                    for (let [sig, obj, cb, id] of (sm && sm._storage) || []) {
                        if (obj === inst.menu.actor && (sig === 'notify::allocation' || sig === 'queue-relayout')) {
                            GObject.signal_handler_block(obj, id); blockedIds.push(id);
                        }
                    }
                } catch (e) {}
                if (DEBUG) global.log(`mdfx resize: paused ${pausedBlur.length} blur actor(s), blocked ${blockedIds.length} Blur handler(s)`);
            } else if (r && !r.resizingInProgress && parked) {
                let list = parked; parked = null;
                let blur = pausedBlur || []; pausedBlur = null;
                let ids = blockedIds; blockedIds = [];
                for (let id of ids) { try { GObject.signal_handler_unblock(inst.menu.actor, id); } catch (e) {} }
                GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                    list.forEach(a => { try { a.show(); } catch (e) {} });
                    blur.forEach(a => { try { a.show(); } catch (e) {} });
                    try { inst.menu.actor.notify('allocation'); } catch (e) {}   // let Blur re-clip to the final size
                    return GLib.SOURCE_REMOVE;
                });
            }
            let first = !pending;
            pending = [w, h];
            if (first) {
                Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
                    let [pw, ph] = pending; pending = null;
                    if (DEBUG) layoutMark = GLib.get_monotonic_time();
                    try { origResized.call(inst, pw, ph); } catch (e) { global.logError('mdfx resize apply failed: ' + e); }
                    if (DEBUG) global.log(`mdfx resize applied ${Math.round(pw)}x${Math.round(ph)}`);
                    return false;
                });
                global.stage.queue_redraw();   // make sure that next frame actually comes
            }
        };
    }
    menuApplet = inst;
}

// Blur Cinnamon's backdrop for an open popup lives in global.overlay_group, clipped to the menu's rect
// (viewports also carry _blurCinnamonVisibleRect). Find the visible ones that sit on this menu.
function blurBackdropsFor(menuActor) {
    let out = [];
    try {
        let [mx, my] = menuActor.get_transformed_position();
        let [mw, mh] = menuActor.get_transformed_size();
        for (let c of global.overlay_group.get_children()) {
            if (!c.visible) continue;
            let r = c._blurCinnamonVisibleRect || (c.has_clip ? c.get_clip() : null);
            if (!r) continue;
            let [x, y, w, h] = r;
            if (w < 10 || h < 10) continue;
            if (Math.abs(x - mx) < 90 && Math.abs(y - my) < 90 && Math.abs(w - mw) < 180 && Math.abs(h - mh) < 180) out.push(c);
        }
    } catch (e) {}
    return out;
}

function unpatchMenuApplet() {
    if (menuApplet && menuOpenId) {
        try {
            menuApplet.menu.disconnect(menuOpenId);
            menuApplet.categoriesScrollView.min_width_set = false;
        } catch (e) {}
    }
    menuOpenId = 0;
    if (menuApplet && menuApplet.menu) { try { delete menuApplet.menu._lgDeferIdle; } catch (e) {} }
    if (menuApplet) { try { delete menuApplet._onBoxResized; } catch (e) {} }
    menuApplet = null;
}

// ---- debug: frame pacing (only with ~/.cache/mac-dock-fx-debug) ----
function startFrameStats() {
    let last = 0;
    beforeSig = global.stage.connect('before-paint', () => { paintStart = GLib.get_monotonic_time(); if (layoutMark) { layoutTimes.push((paintStart - layoutMark) / 1000); layoutMark = 0; } });
    frameSig = global.stage.connect('after-paint', () => {
        let now = GLib.get_monotonic_time();
        if (paintStart) paintTimes.push((now - paintStart) / 1000);
        if (last) frameTimes.push((now - last) / 1000);
        last = now;
    });
    frameLogId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
        let t = frameTimes.filter(v => v < 1000);   // ignore idle gaps (nothing to draw)
        frameTimes = [];
        let pt = paintTimes.slice().sort((a, b) => a - b); paintTimes = [];
        if (pt.length > 5) global.log(`mdfx paint n=${pt.length} p50=${pt[Math.floor(pt.length / 2)].toFixed(1)}ms p95=${pt[Math.floor(pt.length * 0.95)].toFixed(1)}ms`);
        let lt = layoutTimes.slice().sort((a, b) => a - b); layoutTimes = [];
        if (lt.length > 5) global.log(`mdfx layout n=${lt.length} p50=${lt[Math.floor(lt.length / 2)].toFixed(1)}ms p95=${lt[Math.floor(lt.length * 0.95)].toFixed(1)}ms`);
        if (t.length < 3) return GLib.SOURCE_CONTINUE;
        t.sort((a, b) => a - b);
        let q = f => t[Math.min(t.length - 1, Math.floor(t.length * f))].toFixed(1);
        global.log(`mdfx frames n=${t.length} p50=${q(0.5)}ms p95=${q(0.95)}ms max=${t[t.length - 1].toFixed(1)}ms >25ms=${t.filter(v => v > 25).length} >50ms=${t.filter(v => v > 50).length}`);
        return GLib.SOURCE_CONTINUE;
    });
}

function stopFrameStats() {
    if (frameSig) { try { global.stage.disconnect(frameSig); } catch (e) {} frameSig = 0; }
    if (beforeSig) { try { global.stage.disconnect(beforeSig); } catch (e) {} beforeSig = 0; }
    if (frameLogId) { GLib.source_remove(frameLogId); frameLogId = 0; }
    frameTimes = [];
}

// ---- panel tooltips ----
// Cinnamon puts a dock item's tooltip right above the panel, where the magnified icon now is.
// Like macOS, show the name centred above the (possibly magnified) icon instead. For the floating top
// bar Cinnamon assumes a panel that starts at the screen edge: move those below the bar.
// The first tooltip fades and grows in; going straight on to a neighbour shows its name at once.
// Between two dock icons the old name stays a moment, or it would blink on the way across.
const TOOLTIP_GAP = 6;
const TIP_SECONDS = 0.14, TIP_FROM = 0.94;
const TIP_WARM = 0.15;          // seconds after one tooltip left in which its neighbour is instant
let tipJob = null;              // the tooltip that is growing in
const TIP_HOLD = 0.08;          // seconds a dock name stays while the pointer is between two icons
let tipHeld = null;             // {tooltip, job, gone, empty}: the name that is being kept up
let tipDropping = false;        // its put-off hide is running: nothing holds that one again
let tipHiddenAt = -Infinity;
let dropNeighbours = null;      // stops listening for the pointer reaching a neighbour
let tipHideBefore = null;       // PanelItemTooltip's own hide, if it had one
let tipTextBefore = null;       // and its own set_text
let tipFollow = null;           // {tooltip, stop}: the dock name that stays on its moving icon

function seconds() {
    return GLib.get_monotonic_time() / 1e6;
}

function placeTooltip(tooltip) {
    let actor = tooltip._panelItem && tooltip._panelItem.actor;
    if (!actor) return;
    if (topBar && topBar.floating && topBar.contains(actor)) {
        tooltip._tooltip.set_position(tooltip._tooltip.x, topBar.restBottom() + TOOLTIP_GAP);
        return;
    }
    if (!actor._delegate || !actor._delegate.groupState) return;
    if (tooltip.orientation !== St.Side.BOTTOM) return;
    let [, , tw, th] = tooltip._tooltip.get_preferred_size();
    const lowest = tooltip._tooltip.y;
    const spot = () => overIcon(actor, tw, th, lowest);
    const [x, y] = spot();
    stopFollowing();
    tooltip._tooltip.set_position(x, y);
    followIcon(tooltip, actor, spot, x, y);
}

// centred 8 px above the icon as it looks now (transformed positions include the magnification), and
// never lower than Cinnamon put it
function overIcon(actor, tw, th, lowest) {
    let [ix, iy] = actor.get_transformed_position();
    let [iw] = actor.get_transformed_size();
    const box = actor._delegate.iconBox;
    const top = box ? box.get_transformed_position()[1] : iy;
    return [Math.max(0, Math.round(ix + iw / 2 - tw / 2)), Math.min(lowest, Math.round(top - th - 8))];
}

// The dock's wave is often still moving when a name comes up, so the name rides on its icon. By a
// translation: nothing is laid out again, and Blur's glass follows it. Nothing ticks for this.
function followIcon(tooltip, actor, spot, x, y) {
    const label = tooltip._tooltip;
    const ride = () => {
        const [nx, ny] = spot();
        label.translation_x = nx - x;
        label.translation_y = ny - y;
    };
    // the dock writes the scale, then the shift: the later one sees both, and either can stay unchanged
    const moves = ['notify::scale-y', 'notify::translation-x'].map(name => actor.connect(name, ride));
    let itemGone = 0, labelGone = 0;
    const stop = labelDies => {
        tipFollow = null;
        for (const id of [...moves, itemGone]) actor.disconnect(id);
        label.disconnect(labelGone);
        if (labelDies === true || label.is_finalized()) return;
        label.translation_x = 0;
        label.translation_y = 0;
    };
    itemGone = actor.connect('destroy', () => stop());
    labelGone = label.connect('destroy', () => stop(true));
    tipFollow = { tooltip, stop };
}

function stopFollowing() {
    if (tipFollow) tipFollow.stop();
}

// Blur Cinnamon's glass follows the label's opacity and scale
function growTooltip(tooltip) {
    endTooltipGrowth();
    if (!ticker || !motionOn()) return;
    const label = tooltip._tooltip;
    const side = tooltip.orientation;
    // out of the side that faces its panel
    label.set_pivot_point(side === St.Side.LEFT ? 0 : side === St.Side.RIGHT ? 1 : 0.5,
                          side === St.Side.TOP ? 0 : side === St.Side.BOTTOM ? 1 : 0.5);
    const place = p => {
        const out = 1 - Math.pow(1 - p, 3), s = TIP_FROM + (1 - TIP_FROM) * out;
        label.opacity = Math.round(255 * out);
        label.set_scale(s, s);
    };
    place(0);
    let gone = 0;
    const job = tween(ticker, TIP_SECONDS, place, () => {
        label.disconnect(gone);
        tipJob = null;
    });
    // its owner can go away with the tooltip up
    gone = label.connect('destroy', () => {
        job.cancel();
        tipJob = null;
    });
    tipJob = job;
}

function endTooltipGrowth() {
    if (tipJob) tipJob.finish();
}

// the panel tooltip that belongs to this actor: dock item, applet or launcher
function tooltipOf(actor) {
    const owner = actor._delegate;
    if (!owner) return null;
    return [owner.groupState && owner.groupState.tooltip, owner._applet_tooltip, owner._tooltip]
        .find(t => t && t.item === actor && t._panelItem) || null;
}

// The dock icon under the pointer, asked the way events are: an icon that is being restyled reports a
// wrong size for a frame
function iconUnderPointer(row) {
    const [px, py] = global.get_pointer();
    for (let a = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, px, py); a; a = a.get_parent()) {
        if (a.get_parent() === row) return a;
    }
    return null;
}

// whether the pointer is in the dock's row, but on no icon
function betweenIcons(tooltip) {
    const item = tooltip.item;
    if (tooltip.orientation !== St.Side.BOTTOM || !item || !item._delegate || !item._delegate.groupState) return false;
    const row = item.get_parent();
    if (!row || !row.get_parent() || iconUnderPointer(row)) return false;
    const [px, py] = global.get_pointer();
    const [x, y] = row.get_parent().get_transformed_position();
    const [w, h] = row.get_parent().get_transformed_size();
    return px >= x && px < x + w && py >= y && py < y + h;
}

// true: the name stays up for now. The frame clock looks where the pointer goes: between the icons
// no event says when it has left the row.
function holdTooltip(tooltip) {
    if (tipDropping) return false;
    if (tipHeld && tipHeld.tooltip === tooltip) {
        // the window list's second hide can find the pointer on a neighbour, not yet entered
        const icon = iconUnderPointer(tooltip.item.get_parent());
        if (icon ? icon !== tooltip.item : betweenIcons(tooltip)) return true;
        dropHeldTooltip();   // a press, or out of the row: hide it now
        return false;
    }
    // Cinnamon also hides names that were never up, after every relayout: those leave the kept one alone
    if (!ticker || tooltip._tooltip.is_finalized() || !tooltip._tooltip.visible || !betweenIcons(tooltip))
        return false;
    dropHeldTooltip();
    const held = tipHeld = { tooltip, job: null, gone: 0, empty: false };
    // its icon can go away meanwhile, and takes the label with it
    held.gone = tooltip._tooltip.connect('destroy', () => releaseHeldTooltip());
    held.job = tween(ticker, TIP_HOLD, () => {
        // Over an icon, wait for its enter-event: the pointer is read ahead of the events, and an icon
        // that slid under a resting pointer gets none. Its name would then stay up for good, because
        // without an enter-event no leave-event follows.
        if (tipHeld !== held || iconUnderPointer(tooltip.item.get_parent()) || betweenIcons(tooltip)) return;
        dropHeldTooltip();
    }, () => { if (tipHeld === held) dropHeldTooltip(); });
    watchNeighbours(tooltip);
    return true;
}

// stops keeping it, and leaves it on screen
function releaseHeldTooltip() {
    const held = tipHeld;
    if (!held) return null;
    tipHeld = null;
    held.job.cancel();
    held.tooltip._tooltip.disconnect(held.gone);
    return held;
}

// the hide that was put off, with the emptying the window list wanted meanwhile
function dropHeldTooltip() {
    const held = releaseHeldTooltip();
    if (!held || held.tooltip._tooltip.is_finalized()) return;
    tipDropping = true;
    try {
        held.tooltip.hide();
    } finally {
        tipDropping = false;
    }
    if (held.empty) held.tooltip.set_text('');
}

// Cinnamon waits 300 ms before every tooltip. Coming straight from one that was up, the neighbour's
// must not wait, and only its own enter-event says which neighbour the pointer reached.
function watchNeighbours(tooltip) {
    stopWatchingNeighbours();
    const item = tooltip.item;
    const parent = item && item.get_parent();
    if (!parent) return;
    const watched = new Map();   // actor -> [enter id, destroy id]
    // back on its own icon while the name is kept: it just stays
    if (tipHeld && tipHeld.tooltip === tooltip) {
        watched.set(item, [item.connect('enter-event', () => {
            if (tipHeld && tipHeld.tooltip === tooltip) releaseHeldTooltip();
            return Clutter.EVENT_PROPAGATE;
        }), item.connect('destroy', () => watched.delete(item))]);
    }
    dropNeighbours = () => {
        for (const [actor, ids] of watched) ids.forEach(id => actor.disconnect(id));
        watched.clear();
    };
    for (const actor of parent.get_children()) {
        const next = actor !== item && tooltipOf(actor);
        if (!next) continue;
        // connected after Cinnamon's own handler, which has just started the wait
        watched.set(actor, [actor.connect('enter-event', () => {
            const straight = !!tipHeld || seconds() - tipHiddenAt <= TIP_WARM;
            dropHeldTooltip();
            stopWatchingNeighbours();
            if (straight) showTooltipNow(next);
            return Clutter.EVENT_PROPAGATE;
        }), actor.connect('destroy', () => watched.delete(actor))]);
    }
}

function stopWatchingNeighbours() {
    if (dropNeighbours) dropNeighbours();
    dropNeighbours = null;
}

function showTooltipNow(tooltip) {
    try {
        if (tooltip.preventShow) return;
        // A dock item's tooltip is empty until the window list names it, after its own wait, and an
        // empty one refuses to show. An app with windows gets their preview instead of a name.
        const group = tooltip.item._delegate && tooltip.item._delegate.groupState;
        if (group) {
            if (group.metaWindows.length > 0) return;
            tooltip.set_text(group.appName);
        }
        if (tooltip._showTimer) GLib.source_remove(tooltip._showTimer);
        tooltip._showTimer = null;
        const [x, y] = global.get_pointer();
        tooltip.mousePosition = [x, y];
        tooltip.show();
    } catch (e) {
        global.logError('mac-dock-fx: next tooltip: ' + e);
    }
}

function patchTooltips() {
    if (originalTooltipShow) return;
    const proto = Tooltips.PanelItemTooltip.prototype;
    originalTooltipShow = proto.show;
    let orig = originalTooltipShow;
    proto.show = function() {
        // one name at a time; its own again simply carries on
        if (tipHeld && tipHeld.tooltip !== this) dropHeldTooltip();
        else releaseHeldTooltip();
        const wasUp = this._tooltip.visible;
        orig.call(this);
        try {
            if (!this._tooltip.visible) return;
            placeTooltip(this);
            stopWatchingNeighbours();
            // one with its own show (the eye) animates itself, and growing it too would cut off its fade-out
            const own = Object.prototype.hasOwnProperty.call(this, 'show');
            if (!own && !wasUp && seconds() - tipHiddenAt > TIP_WARM) growTooltip(this);
        } catch (e) {
            // once: this runs on every hover, and a silent catch hid a missing import here before
            if (!proto._lgLogged) {
                proto._lgLogged = true;
                global.logError('mac-dock-fx: dock tooltip: ' + e);
            }
        }
    };
    tipHideBefore = Object.prototype.hasOwnProperty.call(proto, 'hide') ? proto.hide : null;
    const before = tipHideBefore;
    proto.hide = function() {
        try {
            if (holdTooltip(this)) return;
            if (tipFollow && tipFollow.tooltip === this) stopFollowing();
            // Cinnamon also hides tooltips that were never up (on every change of key focus)
            if (!this._tooltip.is_finalized() && this._tooltip.visible) {
                endTooltipGrowth();
                tipHiddenAt = seconds();
                watchNeighbours(this);
            }
        } catch (e) {
            global.logError('mac-dock-fx: tooltip hide: ' + e);
        }
        // looked up each time: Blur Cinnamon hooks Tooltip's hide, before or after us
        return (before || Tooltips.Tooltip.prototype.hide).call(this);
    };
    // the window list empties a name 50 ms after the pointer left: not while it is being kept up
    tipTextBefore = Object.prototype.hasOwnProperty.call(proto, 'set_text') ? proto.set_text : null;
    const textBefore = tipTextBefore;
    proto.set_text = function(text) {
        if (tipHeld && tipHeld.tooltip === this) {
            tipHeld.empty = !text;
            if (!text) return;
        }
        return (textBefore || Tooltips.Tooltip.prototype.set_text).call(this, text);
    };
}

function unpatchTooltips() {
    if (!originalTooltipShow) return;
    const proto = Tooltips.PanelItemTooltip.prototype;
    endTooltipGrowth();
    dropHeldTooltip();
    stopWatchingNeighbours();
    stopFollowing();
    proto.show = originalTooltipShow;
    if (tipTextBefore) proto.set_text = tipTextBefore;
    else delete proto.set_text;
    if (tipHideBefore) proto.hide = tipHideBefore;
    else delete proto.hide;
    originalTooltipShow = tipHideBefore = tipTextBefore = null;
    tipHiddenAt = -Infinity;
}
