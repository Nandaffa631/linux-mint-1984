// liquid-glass patch: added by the liquid-glass-project, see ../NOTICE
// The glass answers the pointer: it gives way where the pointer comes in, swells under it, sinks when pressed,
// and its light leans after it (see "touch" in refraction.glsl). Not a ripple: nothing travels, and it is
// gone when the pointer is.
//
// What runs, and when:
//   pointer over glass, or glass coming to rest   the frame clock, one surface drawn per frame
//   pointer elsewhere or still                    one look at it 12 times a second
//   no input for 5 s, or animations off           nothing at all
// The shell is reached only through `env`, so tests run this file under plain cjs.

const LOOK_MS = 83;
const IDLE_MS = 5000;
const MAX_FRAME = 1 / 30, MAX_STEP = 1 / 240;
const EDGE = 12;                 // px, the widest gap between the top of the screen and the bar

// x and y trail the pointer a little, like something thick; coming and going are calm
// How hard the pointer pushes the glass it goes into: a part of its own speed, px/s, within limits
const PUSH = { part: 0.08, least: 110, most: 200 };

const FOLLOW = { k: 520, c: 38 }, COME = { k: 190, c: 25 }, PRESS = { k: 620, c: 36 };

class Spring {
   constructor(how, eps) {
      Object.assign(this, how, { eps, x: 0, v: 0, target: 0 });
   }
   set(x) { this.x = this.target = x; this.v = 0; }
   step(dt) {
      const n = Math.max(1, Math.ceil(dt / MAX_STEP)), h = dt / n;
      for (let i = 0; i < n; i++) {
         this.v += (this.k * (this.target - this.x) - this.c * this.v) * h;
         this.x += this.v * h;
      }
      if (Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.eps * 20) {
         this.x = this.target;
         this.v = 0;
         return false;
      }
      return true;
   }
}

var Touch = class {
   // env.pointer()        [x, y, pressed]
   // env.glassAt(x, y)    { effect, owner, rect: [x, y, width, height] } of the glass seen there, or null
   // env.rectOf(effect, owner)  where that glass is now, or null when it is gone (effects are reused: the
   //                      owner is the actor it was on)
   // env.push(owner, vx, vy)  the pointer went into the glass of this actor, that way
   // env.motion()         may anything move?
   // env.frames(on)       start or stop calling frame()
   // env.later(ms, fn)    one-shot timer, returns its cancel function
   // env.watchIdle(ms, fn) fn(true) after ms without input, fn(false) when it returns; returns the undo
   // env.now()            seconds
   constructor(env) {
      this._env = env;
      this._drops = new Map();      // effect -> springs
      this._here = null;            // the effect under the pointer
      this._seen = [NaN, NaN, false];
      this._seenAt = 0;
      this._cancel = null;
      this._running = false;
      this._idle = false;
      this._last = 0;
      this._undoIdle = env.watchIdle(IDLE_MS, idle => {
         this._idle = idle;
         if (idle) this._disarm();
         else if (!this._running) this._look();
      });
      this._look();
   }

   get drops() { return this._drops.size; }
   get running() { return this._running; }

   _disarm() {
      if (this._cancel) this._cancel();
      this._cancel = null;
   }

   _look() {
      this._disarm();
      if (this._over || this._idle) return;
      if (this._forget() || this._notice()) {
         this._run(true);
         return;
      }
      this._cancel = this._env.later(LOOK_MS, () => { this._cancel = null; this._look(); });
   }

   // Glass that closed under a pointer at rest, or went to another surface. True when there was some.
   _forget() {
      let some = false;
      for (const [effect, drop] of [...this._drops]) {
         if (this._env.rectOf(effect, drop.owner)) continue;
         this._drops.delete(effect);
         if (this._here === effect) this._here = null;
         this._seen = [NaN, NaN, false];                  // look again what is there now
         effect.reset_touch();
         some = true;
      }
      return some;
   }

   // Where is the pointer, and over which glass? True when that changed something.
   _notice() {
      const [x, y, pressed] = this._env.pointer();
      const [sx, sy, sp] = this._seen, now = this._env.now(), since = now - this._seenAt;
      this._seenAt = now;
      if (x === sx && y === sy && pressed === sp)
         return false;
      this._seen = [x, y, pressed];
      const glass = this._env.motion() ? this._env.glassAt(x, y) : null;
      const before = this._here;
      this._here = glass ? glass.effect : null;
      if (before && before !== this._here)
         this._leave(before);
      if (!glass)
         return !!before;
      let drop = this._drops.get(glass.effect);
      const [left, top, wide, high] = glass.rect, px = x - left, py = y - top;
      // Glass that opened under the pointer was not entered. And along an edge, out and in again is one
      // visit, or a hand that trembles there would keep the glass shaking.
      const under = !before && sx >= left && sx < left + wide && sy >= top && sy < top + high;
      if (before !== this._here && !under && !(drop && drop.on.x > 0.02))
         this._push(glass.owner, x - sx, y - sy, since);
      if (!drop) {
         drop = { owner: glass.owner, x: new Spring(FOLLOW, 0.05), y: new Spring(FOLLOW, 0.05), on: new Spring(COME, 0.002),
                  press: new Spring(PRESS, 0.002) };
         this._drops.set(glass.effect, drop);
      }
      // it grows where the pointer came in and does not fly there from the last place
      if (drop.on.x < 0.02) { drop.x.set(px); drop.y.set(py); }
      drop.x.target = px;
      drop.y.target = py;
      drop.on.target = 1;
      drop.press.target = pressed ? 1 : 0;
      return true;
   }

   // dx, dy: from the last place to this one; not numbers when there was none
   _push(owner, dx, dy, since) {
      const way = Math.hypot(dx, dy);
      if (!(way > 0)) return;
      const speed = Math.max(PUSH.least, Math.min(PUSH.most, way / Math.max(since, 1 / 120) * PUSH.part));
      this._env.push(owner, dx / way * speed, dy / way * speed);
   }

   _leave(effect) {
      const drop = this._drops.get(effect);
      if (drop) drop.on.target = drop.press.target = 0;
   }

   _run(on) {
      if (on === this._running) return;
      this._running = on;
      this._last = 0;
      this._env.frames(on);
   }

   frame() {
      if (!this._running) return;
      const now = this._env.now();
      const dt = this._last ? Math.min(Math.max(now - this._last, 0), MAX_FRAME) : 1 / 60;
      this._last = now;
      this._forget();
      let moving = this._notice();
      for (const [effect, drop] of [...this._drops]) {
         const again = [drop.x, drop.y, drop.on, drop.press].map(s => s.step(dt)).some(Boolean);
         if (drop.on.x <= 0 && !drop.on.target && !again) {
            this._drops.delete(effect);
            effect.reset_touch();
            continue;
         }
         effect.set_touch(drop.x.x, drop.y.x, Math.max(0, drop.on.x), Math.max(0, drop.press.x));
         moving = moving || again;
      }
      if (moving) return;
      this._run(false);
      this._look();
   }

   // A frame that failed must not stop the next ones for good
   fail() {
      this._run(false);
      for (const effect of this._drops.keys()) effect.reset_touch();
      this._drops.clear();
      this._here = null;
      this._seen = [NaN, NaN, false];
      this._disarm();
      if (!this._idle) this._cancel = this._env.later(1000, () => { this._cancel = null; this._look(); });
   }

   destroy() {
      this._over = true;
      this._disarm();
      this._run(false);
      if (this._undoIdle) this._undoIdle();
      this._undoIdle = null;
      for (const effect of this._drops.keys()) effect.reset_touch();
      this._drops.clear();
      this._here = null;
   }
};

// The shell side. surfaces() -> [[effect, viewport]] of the glass on the screen; motion() and push() as above.
var shellEnv = function ({ surfaces, motion, push }) {
   const { GLib, Clutter, Meta } = imports.gi;
   let timeline = null, frameId = 0, failed = false;
   const rectOf = viewport => {
      const rect = viewport._blurCinnamonVisibleRect || viewport._blurCinnamonSamplingRect;
      return rect && rect[2] > 0 && rect[3] > 0 && viewport.mapped && viewport.opacity > 0 ? rect : null;
   };
   const topWindowAt = (x, y) => {
      const workspace = global.workspace_manager.get_active_workspace();
      const actors = global.get_window_actors();
      for (let i = actors.length - 1; i >= 0; i--) {
         const w = actors[i].meta_window;
         if (!w || w.minimized || w.get_window_type() === Meta.WindowType.DESKTOP) continue;
         // nor what "show desktop" put away: it is not minimized, and the widgets are what is seen then
         if (!w.located_on_workspace(workspace) || !w.showing_on_its_workspace()) continue;
         const r = w.get_frame_rect();
         if (x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) return actors[i];
      }
      return null;
   };
   // which of two is painted later, so lies on top: menus over the dock
   const above = (a, b) => {
      const parent = a.get_parent();
      if (!parent || parent !== b.get_parent()) return true;
      const all = parent.get_children();
      return all.indexOf(a) > all.indexOf(b);
   };
   const safely = fn => {
      try { fn(); } catch (e) {
         if (!failed) global.logError(`BlurCinnamon: touch: ${e}\n${e.stack}`);
         failed = true;                                   // once is enough for the log
         env.onError();                                   // looks again in a second
      }
   };
   const env = {
      onFrame: null,
      onError: null,
      pointer: () => {
         const [x, y, mods] = global.get_pointer();
         return [x, y, !!(mods & Clutter.ModifierType.BUTTON1_MASK)];
      },
      glassAt: (x, y) => {
         let found = null, foundUnder = true, top;       // the best so far, and is it under the windows
         for (const [effect, viewport] of surfaces()) {
            const rect = rectOf(viewport);
            if (!rect || x < rect[0] || x >= rect[0] + rect[2] || y >= rect[1] + rect[3]) continue;
            // a pointer thrown to the top stops in the gap above the floating bar: that is the bar too
            if (y < (rect[1] <= EDGE ? 0 : rect[1])) continue;
            // widgets lie under every window, a glass window under those above it, the rest on top
            const widget = global.desklet_container.contains(viewport);
            const window = !widget && global.window_group.contains(viewport);
            if (widget || window) {
               if (top === undefined) top = topWindowAt(x, y);
               if (widget ? top && !imports.ui.main.deskletContainer.isModal : !top || !top.contains(viewport)) continue;
            }
            const under = widget || window;
            if (!found || (foundUnder === under ? above(viewport, found.owner) : foundUnder)) {
               found = { effect, owner: viewport, rect };
               foundUnder = under;
            }
         }
         return found;
      },
      rectOf: (effect, owner) => {
         const viewport = effect.get_actor();
         return viewport && viewport === owner ? rectOf(viewport) : null;
      },
      motion,
      push,
      frames: on => {
         if (on && !timeline) {
            timeline = new Clutter.Timeline({ duration: 1000, repeat_count: -1 });
            frameId = timeline.connect('new-frame', () => safely(env.onFrame));
            timeline.start();
         } else if (!on && timeline) {
            timeline.disconnect(frameId);
            timeline.stop();
            timeline = null;
         }
      },
      later: (ms, fn) => {
         let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { id = 0; safely(fn); return GLib.SOURCE_REMOVE; });
         return () => { if (id) GLib.source_remove(id); id = 0; };
      },
      watchIdle: (ms, fn) => {
         const monitor = Meta.IdleMonitor.get_core();
         let activeId = 0;
         const idleId = monitor.add_idle_watch(ms, () => {
            fn(true);
            if (!activeId) activeId = monitor.add_user_active_watch(() => { activeId = 0; fn(false); });
         });
         return () => {
            monitor.remove_watch(idleId);
            if (activeId) monitor.remove_watch(activeId);
            activeId = 0;
         };
      },
      now: () => GLib.get_monotonic_time() / 1e6,
   };
   return env;
};

// Starts it on the real shell; returns the object to destroy()
var start = function (options) {
   const env = shellEnv(options);
   const touch = new Touch(env);
   env.onFrame = () => touch.frame();
   env.onError = () => touch.fail();
   return touch;
};
