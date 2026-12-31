// liquid-glass patch: changed by the liquid-glass-project, see ../NOTICE
// Liquid Glass project addition (not part of upstream Blur Cinnamon).
// The look of the glass, changed while you watch. A look is nine numbers from 0 to 1; this file keeps
// the current one, reads and writes ~/.config/liquid-glass/look.json, and answers on the session bus
// (org.Cinnamon, /org/liquidglass/Look), where the control panel and glass-preset ask for changes.
//
// The file names the preset the look started from and holds only what differs from it, so a look nobody
// touched follows the preset when an update tunes it. A file with all nine numbers works just as well.

const { Gio, GLib, Meta } = imports.gi;
const ByteArray = imports.byteArray;

const OBJECT = '/org/liquidglass/Look';
const IFACE = `<node><interface name="org.liquidglass.Look">
  <method name="Set"><arg type="s" direction="in" name="look"/></method>
  <method name="Save"/>
  <method name="Preset"><arg type="s" direction="in" name="name"/></method>
  <method name="Reload"/>
  <method name="Get"><arg type="s" direction="out" name="state"/></method>
  <signal name="Changed"><arg type="s" name="state"/></signal>
</interface></node>`;

const GLIDE_MS = 250;               // a preset arrives; the control panel moves its sliders in the same time
const MAX_FRAME_MS = 1000 / 30;     // a late frame slows a glide down and never makes it jump

// touch is how much the glass answers the pointer (touch.js); the rest is its shape and light.
var KEYS = ['depth', 'refraction', 'clarity', 'dispersion', 'light', 'reflection', 'iridescence', 'tint', 'touch'];

var PRESETS = {
   '1984':  { depth: 0.66, refraction: 0.72, clarity: 0.72, dispersion: 0.52, light: 0.66, reflection: 0.68, iridescence: 0.24, tint: 0.12, touch: 0.60 },
   marble:  { depth: 0.98, refraction: 0.90, clarity: 1.00, dispersion: 0.60, light: 0.96, reflection: 0.82, iridescence: 0.14, tint: 0.00, touch: 0.75 },
   bubble:  { depth: 0.80, refraction: 0.30, clarity: 1.00, dispersion: 0.70, light: 0.55, reflection: 0.66, iridescence: 0.85, tint: 0.00, touch: 0.85 },
   water:   { depth: 0.46, refraction: 1.00, clarity: 0.90, dispersion: 0.22, light: 0.85, reflection: 0.32, iridescence: 0.04, tint: 0.05, touch: 1.00 },
   frosted: { depth: 0.34, refraction: 0.36, clarity: 0.05, dispersion: 0.12, light: 0.30, reflection: 0.50, iridescence: 0.05, tint: 0.60, touch: 0.40 },
};

var DEFAULTS = PRESETS['1984'];

// Only the numbers we know, each between 0 and 1.
var clean = function(object) {
   const look = {};
   for (const key of KEYS) {
      const value = object ? object[key] : undefined;
      if (typeof value === 'number' && Number.isFinite(value))
         look[key] = Math.max(0, Math.min(1, value));
   }
   return look;
};

const has = (name) => typeof name === 'string' && Object.prototype.hasOwnProperty.call(PRESETS, name);
const same = (a, b) => KEYS.every((key) => Math.abs(a[key] - b[key]) < 0.0005);

var Live = class Live {
   // apply   function(look): puts a complete look on every glass surface; called at most once per frame
   // motion  function() -> false when animations are switched off
   constructor({ apply, motion }) {
      this._apply = apply;
      this._motion = motion;
      this._path = GLib.get_user_config_dir() + '/liquid-glass/look.json';
      this._base = '1984';                // the preset the look started from
      this._target = { ...DEFAULTS };     // where the look is going
      this._now = { ...DEFAULTS };        // what is on the glass
      this._saved = { ...DEFAULTS };
      this._glide = null;                 // { from: numbers still on their way, t, at }
      this._news = null;                  // who asked for the change that has not been announced yet
      this._laterId = 0;
      this._dbus = null;
      this._writing = null;               // a Gio.Cancellable while the file is being written
      this._text = null;                  // what the file is to say, until it does
   }

   get look() {
      return { ...this._now };
   }

   enable() {
      this._read();
      this._now = { ...this._target };
      this._put();
      const answer = (method) => (args, call) => {
         try {
            method(args[0], call.get_sender());
            call.return_value(null);
         } catch (e) {
            call.return_dbus_error('org.liquidglass.Look.Error', e.message);
         }
      };
      try {
         const object = Gio.DBusExportedObject.wrapJSObject(IFACE, {
            SetAsync: answer((json, sender) => this._set(json, sender)),
            SaveAsync: answer(() => this._save()),
            PresetAsync: answer((name, sender) => this._preset(name, sender)),
            ReloadAsync: answer((_, sender) => { this._read(); this._go(sender); }),
            Get: () => JSON.stringify({ ...this._state(), saved: this._saved, presets: PRESETS }),
         });
         object.export(Gio.DBus.session, OBJECT);
         this._dbus = object;
      } catch (e) {
         global.logError(`BlurCinnamon: the look of the glass cannot be changed over D-Bus: ${e}`);
      }
      this._tell('');                     // a panel left open over a restart finds us again
   }

   disable() {
      if (this._laterId)
         Meta.later_remove(this._laterId);
      this._laterId = 0;
      this._glide = this._news = null;
      if (this._dbus)
         this._dbus.unexport();
      this._dbus = null;
      if (this._writing) {
         this._writing.cancel();          // finish it here and now instead
         this._writing = null;
         try {
            GLib.file_set_contents(this._path, this._text);
         } catch (e) {
            global.logError(`BlurCinnamon: ${this._path} was not saved: ${e.message}`);
         }
      }
   }

   // ---- what the bus asks for ----

   // Part of a look, applied as it is right before the next redraw. "preset" may say which preset it
   // started from, as in the file.
   _set(json, sender) {
      const part = JSON.parse(json);
      const values = clean(part);
      if (part && has(part.preset))
         this._base = part.preset;
      if (!this._glide && Object.keys(values).every((key) => values[key] === this._target[key]))
         return;                          // nothing new: no redraw
      Object.assign(this._target, values);
      for (const key in values) {
         if (this._glide)
            delete this._glide.from[key]; // it does not wait for the others
      }
      this._changed(sender);
   }

   _preset(name, sender) {
      if (!has(name))
         throw new Error(`there is no preset called ${name}: ${Object.keys(PRESETS).join(', ')}`);
      this._base = name;
      this._target = { ...PRESETS[name] };
      this._go(sender);
      this._save();
   }

   // Glide from what is on the glass to the target.
   _go(sender) {
      if (this._motion())
         this._glide = { from: { ...this._now }, t: 0, at: GLib.get_monotonic_time() / 1000 };
      else
         this._glide = null;
      this._changed(sender);
   }

   _state() {
      const exact = Object.keys(PRESETS).find((name) => same(PRESETS[name], this._target));
      return { look: this._target, preset: exact || 'custom', base: exact || this._base };
   }

   _tell(sender) {
      if (this._dbus)
         this._dbus.emit_signal('Changed', new GLib.Variant('(s)', [JSON.stringify({ ...this._state(), by: sender })]));
   }

   // ---- frames ----

   _changed(sender) {
      this._news = sender || '';
      this._queue();
   }

   _queue() {
      if (this._laterId)
         return;
      this._laterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
         this._laterId = 0;
         this._frame();
         if (this._glide)
            this._queue();
         return false;
      });
   }

   _frame() {
      Object.assign(this._now, this._target);
      const glide = this._glide;
      if (glide) {
         const at = GLib.get_monotonic_time() / 1000;
         glide.t += Math.max(0, Math.min(MAX_FRAME_MS, at - glide.at));
         glide.at = at;
         const left = Math.pow(1 - Math.min(1, glide.t / GLIDE_MS), 3);
         for (const key in glide.from)
            this._now[key] += (glide.from[key] - this._target[key]) * left;
         if (left === 0)
            this._glide = null;
      }
      this._put();
      if (this._news !== null) {
         this._tell(this._news);
         this._news = null;
      }
   }

   _put() {
      try {
         this._apply({ ...this._now });
      } catch (e) {
         global.logError(`BlurCinnamon: the look could not be applied: ${e}\n${e.stack}`);
      }
   }

   // ---- the file ----

   _read() {
      let file = {};
      try {
         file = JSON.parse(ByteArray.toString(GLib.file_get_contents(this._path)[1])) || {};
      } catch (e) {
         // missing or broken: the default look
      }
      this._base = has(file.preset) ? file.preset : '1984';
      this._target = { ...PRESETS[this._base], ...clean(file) };
      this._saved = { ...this._target };
   }

   _save() {
      this._saved = { ...this._target };
      const { base } = this._state();
      const file = { preset: base };
      for (const key of KEYS) {
         if (Math.abs(this._target[key] - PRESETS[base][key]) >= 0.0005)
            file[key] = Math.round(this._target[key] * 1000) / 1000;
      }
      this._text = JSON.stringify(file, null, 2) + '\n';
      if (!this._writing)
         this._write();
   }

   // Off the main thread, because the disk may take longer than a frame; the old file stays until the
   // new one is complete.
   _write() {
      const text = this._text;
      const cancel = this._writing = new Gio.Cancellable();
      GLib.mkdir_with_parents(GLib.path_get_dirname(this._path), 0o755);
      Gio.File.new_for_path(this._path).replace_contents_bytes_async(new GLib.Bytes(text), null, false,
         Gio.FileCreateFlags.NONE, cancel, (file, result) => {
            try {
               file.replace_contents_finish(result);
            } catch (e) {
               if (!cancel.is_cancelled())
                  global.logError(`BlurCinnamon: ${this._path} was not saved: ${e.message}`);
            }
            if (cancel.is_cancelled())
               return;
            this._writing = null;
            if (this._text !== text)
               this._write();             // saved again meanwhile
         });
   }
};
