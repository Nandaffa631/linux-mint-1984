// Menus: they open out of their button on a spring (.92 to 1), their first rows arrive one after
// another, one highlight glides between rows, and a click ripples the glass. Also keeps menus clear
// of the floating bar and dock. Only transforms and opacity: nothing here delays typing or actions.
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const St = imports.gi.St;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const PopupMenu = imports.ui.popupMenu;
const { Spring, Stretch, tween } = require('./spring');

const OPEN_SCALE = 0.92;
const ROWS = 8, STAGGER = 0.025, RISE = 9;     // staggered arrival
const MENU_GAP = 6;                            // between a menu and the bar or dock it opens from
const PREVIEW = 'AppThumbnailHoverMenu';       // the window previews of the dock icons
const PREVIEW_SCALE = 0.96, PREVIEW_SECONDS = 0.14;
const PREVIEW_NEXT_MS = 150;                   // a preview this soon after another one is just there
const CLOSE_SCALE = 0.96, CLOSE_SECONDS = 0.15;   // as long as Cinnamon's own fade out
// Measured: the main menu re-shows all its app buttons from an idle callback right after opening,
// which froze the open animation for ~240 ms. For that menu the idle work waits until it has landed.
const DEFER_MS = 320;

var Menus = class {
    // anchors: { topBar, dockTop(sourceActor) }
    constructor(ticker, sway, anchors) {
        this._ticker = ticker;
        this._sway = sway;
        this._anchors = anchors;
        this._patched = [];          // [prototype, name, original]
        this._springs = new Map();   // menu actor -> job
        this._rows = new Map();      // menu actor -> job
        this._pill = null;
        this._pillJob = {};
        this._pillY = new Stretch();
        this._pillAlpha = new Spring('hover', 0, 0.004);
        this._active = null;         // the highlighted row
        this._leaveId = 0;
        this._hovers = new Map();    // menu actor -> stop listening
        this._glided = new Map();    // menu actors carrying lg-glide -> destroy signal id
        this._previews = new Set();  // preview menus that are open
        this._previewClosed = -Infinity;   // ms, when the last one closed
    }

    _patch(proto, name, make) {
        const original = proto[name];
        this._patched.push([proto, name, original]);
        proto[name] = make(original);
    }

    enable() {
        const menus = this;
        const Menu = PopupMenu.PopupMenu.prototype, Item = PopupMenu.PopupBaseMenuItem.prototype;

        this._patch(Menu, 'open', original => function (animate) {
            const wasOpen = this.isOpen;
            let idle = null;
            if (this._lgDeferIdle && !wasOpen) {
                idle = Mainloop.idle_add;
                Mainloop.idle_add = (fn, priority) => GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, DEFER_MS,
                    () => fn() ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE);
            }
            try {
                original.call(this, animate);
            } finally {
                if (idle) Mainloop.idle_add = idle;
            }
            if (!wasOpen && this.isOpen) menus._guard(() => menus._opened(this));
        });
        this._patch(Menu, 'close', original => function (animate) {
            const wasOpen = this.isOpen;
            original.call(this, animate);
            if (wasOpen) menus._guard(() => menus._closed(this));
        });
        this._patch(Menu, '_calculatePosition', original => function () {
            const position = original.call(this);
            return menus._anchor(this, position);
        });
        this._patch(Menu, 'setMaxHeight', original => function () {
            original.call(this);
            menus._guard(() => menus._limitHeight(this));
        });
        this._patch(Item, 'setActive', original => function (active) {
            const changed = active !== this.active;
            original.call(this, active);
            if (changed) menus._guard(() => menus._highlight(this.actor, active));
        });
        this._patch(Item, 'activate', original => function (event, keepMenu) {
            menus._guard(() => menus._clicked(this.actor));
            return original.call(this, event, keepMenu);
        });
    }

    disable() {
        for (const [proto, name, original] of this._patched.reverse()) proto[name] = original;
        this._patched = [];
        for (const job of [...this._springs.values(), ...this._rows.values()]) job.finish();
        this._ticker.remove(this._pillJob);
        this._cancelLeave();
        if (this._pill) { this._pill.destroy(); this._pill = null; }
        this._active = null;
        for (const stop of this._hovers.values()) stop();
        this._hovers.clear();
        // without the gliding pill the theme's own row highlight has to come back
        for (const [actor, id] of this._glided) {
            actor.disconnect(id);
            actor.remove_style_class_name('lg-glide');
        }
        this._glided.clear();
        this._previews.clear();
    }

    _guard(fn) {
        try { fn(); } catch (e) { global.logError(`mac-dock-fx: menu: ${e}\n${e.stack}`); }
    }

    // ---- open and close ----
    _opened(menu) {
        const actor = menu.actor;
        this._springs.get(actor)?.finish();   // also one still closing
        if (!menu.animating) {
            actor.set_scale(1, 1);
            this._listen(actor, 1);
            if (menu.constructor.name === PREVIEW) this._preview(menu);
            return;
        }

        const { py, clickX, clickY } = this._pivot(menu);
        actor.set_scale(OPEN_SCALE, OPEN_SCALE);
        const hang = py ? -1 : 1;
        this._listen(actor, hang);

        const spring = new Spring('menuOpen', OPEN_SCALE, 0.001);
        spring.to(1);
        const job = {};
        job.finish = () => {
            this._ticker.remove(job);
            this._springs.delete(actor);
            actor.disconnect(job.destroyId);
            actor.set_scale(1, 1);
        };
        job.destroyId = actor.connect('destroy', () => { this._ticker.remove(job); this._springs.delete(actor); });
        this._springs.set(actor, job);
        this._ticker.add(job, dt => {
            const again = spring.step(dt);
            actor.set_scale(spring.x, spring.x);
            if (!again) job.finish();
            return again;
        });

        this._sway.kick(actor, { x: clickX, y: clickY, amplitude: 9, bendY: 160 * hang, hang: [0, hang] });
        this._stagger(menu, hang);
    }

    // grow out of the button that opened it
    _pivot(menu) {
        const actor = menu.actor;
        const [mw, mh] = actor.get_size();
        let px = 0.5, py = 0, clickX = null, clickY = null;
        if (menu.sourceActor && mw > 0 && mh > 0) {
            const [sx, sy] = menu.sourceActor.get_transformed_position();
            const [sw, sh] = menu.sourceActor.get_transformed_size();
            const [fx, fy] = menu._calculatePosition();
            px = Math.min(1, Math.max(0, (sx + sw / 2 - fx) / mw));
            py = (sy + sh / 2) <= fy + mh / 2 ? 0 : 1;
            clickX = sx + sw / 2;
            clickY = py ? fy + mh : fy;
        }
        actor.set_pivot_point(px, py);
        return { py, clickX, clickY };
    }

    // The first preview fades and grows out of its icon; from one icon straight to the next it is
    // simply there, or sweeping along the dock would blink.
    _preview(menu) {
        const next = [...this._previews].some(other => other !== menu && other.isOpen) ||
            GLib.get_monotonic_time() / 1000 - this._previewClosed < PREVIEW_NEXT_MS;
        this._previews.add(menu);
        if (next || !Main.wm.desktop_effects_menus) return;   // the switch the other menus go by
        const actor = menu.actor;
        this._pivot(menu);
        const show = p => {
            const eased = 1 - (1 - p) ** 4;
            const scale = PREVIEW_SCALE + (1 - PREVIEW_SCALE) * eased;
            actor.set_scale(scale, scale);
            actor.opacity = Math.round(255 * eased);
        };
        show(0);
        let destroyId = 0;
        const job = tween(this._ticker, PREVIEW_SECONDS, show, () => {
            this._springs.delete(actor);
            actor.disconnect(destroyId);
        });
        destroyId = actor.connect('destroy', () => {
            job.cancel();
            this._springs.delete(actor);
            this._previews.delete(menu);
        });
        this._springs.set(actor, job);
    }

    // the open menu answers the pointer like the bar does
    _listen(actor, hang) {
        this._hovers.get(actor)?.();
        this._hovers.set(actor, this._sway.hover(actor, { hang: [0, hang] }));
    }

    // rows of the menu, sections opened up
    _rowActors(menu) {
        const rows = [];
        const walk = m => {
            for (const item of m._getMenuItems()) {
                if (rows.length >= ROWS) return;
                if (item instanceof PopupMenu.PopupMenuSection) walk(item);
                else if (item.actor.visible) rows.push(item.actor);
            }
        };
        walk(menu);
        return rows;
    }

    _stagger(menu, direction) {
        const actor = menu.actor;
        this._rows.get(actor)?.finish();
        const rows = this._rowActors(menu).map((row, i) =>
            ({ row, opacity: row.opacity, delay: i * STAGGER, spring: new Spring('settle', RISE * direction, 0.2) }));
        if (rows.length < 2) return;
        const job = {};
        const gone = new Set();
        for (const r of rows) {
            r.spring.to(0);
            r.destroyId = r.row.connect('destroy', () => gone.add(r));
            r.row.translation_y = r.spring.x;
            r.row.opacity = 0;
        }
        job.finish = () => {
            this._ticker.remove(job);
            this._rows.delete(actor);
            for (const r of rows) {
                if (gone.has(r)) continue;
                r.row.disconnect(r.destroyId);
                r.row.translation_y = 0;
                r.row.opacity = r.opacity;
            }
        };
        this._rows.set(actor, job);
        let time = 0;
        this._ticker.add(job, dt => {
            time += dt;
            let again = false;
            for (const r of rows) {
                if (gone.has(r)) continue;
                if (time < r.delay) { again = true; continue; }
                if (r.spring.step(dt)) again = true;
                r.row.translation_y = r.spring.x;
                r.row.opacity = Math.round(r.opacity * Math.min(1, (time - r.delay) / 0.1));
                if (time - r.delay < 0.1) again = true;
            }
            if (!again) job.finish();
            return again;
        });
    }

    _closed(menu) {
        const actor = menu.actor;
        if (this._previews.delete(menu)) this._previewClosed = GLib.get_monotonic_time() / 1000;
        this._hovers.get(actor)?.();
        this._hovers.delete(actor);
        this._springs.get(actor)?.finish();
        this._rows.get(actor)?.finish();
        this._dropPill();
        if (menu.animating) this._shrink(actor);
        else actor.set_scale(1, 1);
    }

    // Draws back while Cinnamon fades it, on the shared clock like the way in. Cinnamon hides it at the
    // end of its fade, so the size stays as it is until the next opening.
    _shrink(actor) {
        const job = {};
        let destroyId = 0;
        const done = () => {
            this._springs.delete(actor);
            actor.disconnect(destroyId);
        };
        const run = tween(this._ticker, CLOSE_SECONDS, p => {
            const s = 1 - (1 - CLOSE_SCALE) * p * p;
            actor.set_scale(s, s);
        }, done);
        job.finish = () => {
            if (run.running) {
                run.cancel();
                done();
            }
            actor.set_scale(1, 1);
        };
        destroyId = actor.connect('destroy', () => {
            run.cancel();
            this._springs.delete(actor);
        });
        this._springs.set(actor, job);
    }

    // ---- the gliding highlight ----
    _menuOf(row) {
        for (let a = row; a; a = a.get_parent()) {
            if (a._delegate instanceof PopupMenu.PopupMenu && a === a._delegate.actor) return a._delegate;
        }
        return null;
    }

    _cancelLeave() {
        if (this._leaveId) { Meta.later_remove(this._leaveId); this._leaveId = 0; }
    }

    _highlight(row, active) {
        if (!active) {
            if (row !== this._active || this._leaveId) return;
            // the next row usually becomes active in the same event: only fade if none did
            this._leaveId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._leaveId = 0;
                this._active = null;
                this._pillAlpha.to(0);
                this._animatePill();
                return false;
            });
            return;
        }
        const menu = this._menuOf(row);
        if (!menu || !menu.isOpen) return;
        this._cancelLeave();
        const glide = menu.actor;
        glide.add_style_class_name('lg-glide');
        if (!this._glided.has(glide))
            this._glided.set(glide, glide.connect('destroy', () => {
                this._glided.delete(glide);
                this._hovers.delete(glide);
            }));
        if (!this._pill) {
            this._pill = new St.Widget({ style_class: 'lg-menu-pill', reactive: false, opacity: 0 });
            Main.uiGroup.add_child(this._pill);
        }
        const [x, y] = row.get_transformed_position();
        const [w, h] = row.get_transformed_size();
        const fresh = this._pillAlpha.x < 0.05 || this._menu !== menu;
        this._menu = menu;
        if (fresh) this._pillY.set(y, y + h);
        else this._pillY.to(y, y + h);
        this._pill.x = Math.round(x);
        this._pill.width = Math.round(w);
        this._pillAlpha.to(1);
        this._active = row;
        Main.uiGroup.set_child_above_sibling(this._pill, null);
        this._placePill();
        this._animatePill();
    }

    _placePill() {
        const top = Math.round(this._pillY.a.x), bottom = Math.round(this._pillY.b.x);
        this._pill.y = top;
        this._pill.height = Math.max(1, bottom - top);
        this._pill.opacity = Math.round(255 * Math.max(0, Math.min(1, this._pillAlpha.x)));
    }

    _animatePill() {
        if (!this._pill) return;
        this._ticker.add(this._pillJob, dt => {
            if (!this._pill) return false;
            const moving = this._pillY.step(dt);
            const fading = this._pillAlpha.step(dt);
            this._placePill();
            return moving || fading;
        });
    }

    _dropPill() {
        this._cancelLeave();
        this._ticker.remove(this._pillJob);
        this._pillAlpha.set(0);
        this._active = null;
        this._menu = null;
        if (this._pill) this._pill.opacity = 0;
    }

    _clicked(row) {
        const menu = this._menuOf(row);
        if (!menu) return;
        const [x, y] = row.get_transformed_position();
        const [w, h] = row.get_transformed_size();
        const [px, py] = global.get_pointer();
        const over = px >= x && px <= x + w && py >= y && py <= y + h;
        this._sway.kick(menu.actor, { x: over ? px : x + w / 2, y: y + h / 2, amplitude: 5 });
    }

    // ---- clear of the floating bar and dock ----
    _anchor(menu, [x, y]) {
        const source = menu.sourceActor;
        if (!source) return [x, y];
        const bar = this._anchors.topBar;
        if (bar && bar.contains(source)) return [x, Math.max(y, bar.restBottom() + MENU_GAP)];
        const top = this._anchors.dockTop(source);
        if (top !== null) {
            const [, , , height] = menu.actor.get_preferred_size();
            return [x, Math.min(y, top - MENU_GAP - height)];
        }
        return [x, y];
    }

    _limitHeight(menu) {
        const bar = this._anchors.topBar;
        if (!menu.sourceActor || !bar || !bar.panel) return;
        const monitor = Main.layoutManager.findMonitorForActor(menu.sourceActor);
        if (monitor !== Main.layoutManager.primaryMonitor) return;
        const dock = this._anchors.dockRest();
        const top = bar.restBottom() + MENU_GAP;
        const bottom = dock === null ? monitor.y + monitor.height : dock - MENU_GAP;
        const style = menu.actor.style || '';
        const limit = Math.floor((bottom - top) / global.ui_scale);
        menu.actor.style = style.replace(/max-height: \d+px/, `max-height: ${limit}px`);
    }
};
