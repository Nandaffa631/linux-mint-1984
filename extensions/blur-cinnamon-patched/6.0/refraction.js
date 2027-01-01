// liquid-glass patch: changed by the liquid-glass-project, see ../NOTICE
// This code is copied from Blur My Shell (https://github.com/aunetx/blur-my-shell) Aurélien Hamy
// Modified for Cinnamon by Kevin Langman
// The glass surface: one shader (refraction.glsl) per surface, which also softens what is behind it.
// Its look is the same for all of them and comes from live.js through set_look().

const GObject = imports.gi.GObject;
const GLib = imports.gi.GLib;
const St = imports.gi.St;

const Utils = require('./utils.js');
const EffectBase = require('./effect_base.js');

const SHADER_FILENAME = 'refraction.glsl';
const SWAY_UNIFORMS = ['sway_bx', 'sway_by', 'sway_lx', 'sway_ly', 'sway_hx', 'sway_hy',
    'sway_w0x', 'sway_w0y', 'sway_w0t', 'sway_w0a', 'sway_w1x', 'sway_w1y', 'sway_w1t', 'sway_w1a'];
const TOUCH_UNIFORMS = ['touch_x', 'touch_y', 'touch_on', 'touch_press'];

const CLIP_STABILIZE_EPSILON = 1.0;
// How far past its outline the glass can look, in px: its softest blur, the sway and a ripple. A
// constant, so that a slider never changes the size of a texture.
const SAMPLE_REACH = 24;
// The texture of an offscreen effect is 3 px larger than its actor, which begins 2 px in (see
// _clutter_actor_box_enlarge_for_effects() in Muffin)
const TEXTURE_EXTRA = 3, TEXTURE_START = 2;

// One look and one text side for every surface, attached or still to come.
let look = {};
let legible = 0;
const attached = new Set();     // effects that are on an actor

function on_every_surface(update) {
    for (const effect of [...attached]) {
        if (effect.get_actor())
            update(effect);
        else
            attached.delete(effect);
    }
}

// next: complete look, 0..1 each (see live.js). Cheap enough for every frame: a value that did not
// change is not sent, and only glass on the screen is drawn again.
var set_look = next => {
    look = next;
    on_every_surface(effect => effect.take_look());
};
// +1 light text (dark mode), -1 dark text (see the "legible" uniform in refraction.glsl)
var set_legible = value => {
    legible = value;
    on_every_surface(effect => effect.take_look());
};

// The glass on the screen now, for touch.js: [effect, its actor]
var surfaces = () => {
    const found = [];
    on_every_surface(effect => found.push([effect, effect.get_actor()]));
    return found;
};

const DEFAULT_PARAMS = {
    corner_radius: 22,
    width: 0,
    height: 0,
    opacity_factor: 1.0,
    clip: [0, 0, -1, -1]
};

// Position of an actor on the stage from its own and its ancestors' positions. Unlike
// get_transformed_position(), it is current as soon as a position is set, before the next allocation.
function stage_position(actor) {
    let x = 0, y = 0;
    for (let a = actor; a; a = a.get_parent()) {
        x += a.x;
        y += a.y;
    }
    return [x, y];
}

const scale_factor = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

const RefractionEffect = new GObject.registerClass({
        GTypeName: `RefractionEffect_${Math.floor(Math.random() * 100000) + 1}`,
        Properties: {
            'corner_radius': GObject.ParamSpec.double(
                `corner_radius`,
                `Corner Radius`,
                `Refraction corner radius`,
                GObject.ParamFlags.READWRITE,
                0.0, 200.0,
                22.0,
            ),
            'width': GObject.ParamSpec.double(
                `width`,
                `Width`,
                `Width`,
                GObject.ParamFlags.READWRITE,
                0.0, Number.MAX_SAFE_INTEGER,
                0.0,
            ),
            'height': GObject.ParamSpec.double(
                `height`,
                `Height`,
                `Height`,
                GObject.ParamFlags.READWRITE,
                0.0, Number.MAX_SAFE_INTEGER,
                0.0,
            ),
            // See corner.js: this is backed by an array setter, but represented
            // as a dummy property so pipeline parameter assignment can reach it.
            'clip': GObject.ParamSpec.double(
                `clip`,
                `Clip`,
                `Clip`,
                GObject.ParamFlags.READWRITE,
                0.0, Number.MAX_SAFE_INTEGER,
                0.0,
            ),
            'opacity_factor': GObject.ParamSpec.double(
                `opacity_factor`,
                `Opacity factor`,
                `Opacity factor`,
                GObject.ParamFlags.READWRITE,
                0.0, 1.0,
                1.0,
            ),
        }
    }, class RefractionEffect extends EffectBase.EffectBase {

        constructor(params = {}) {
            super({ ...params });

            this._clip_x0 = null;
            this._clip_y0 = null;
            this._clip_width = null;
            this._clip_height = null;
            this._stable_clip_x0 = null;
            this._stable_clip_y0 = null;
            this._stable_clip_width = null;
            this._stable_clip_height = null;
            this._stabilize_clip_x = false;
            this._stabilize_clip_y = false;
            this._clip_settle_timeout_id = null;
            this._clip_on_screen = false;
            this._clip_origin = null;
            this._glass_rect = null;

            // All surfaces run one program on the graphics card. Cogl sends only what a surface has set itself,
            // and the rest keeps the value of the surface drawn before it: a ripple on one widget would show
            // on the next one. So every uniform gets a value here (tests/glass-touch.test.js looks).
            for (const name of [...SWAY_UNIFORMS, ...TOUCH_UNIFORMS])
                this.set_uniform_value(name, 0);
            Utils.setup_params(this, params);
            this.take_look();

            this._theme_context = St.ThemeContext.get_for_stage(global.stage);
            this._theme_connection_id = null;
        }

        get_effect_source() {
            return Utils.get_shader_source(SHADER_FILENAME);
        }

        static get default_params() {
            return DEFAULT_PARAMS;
        }

        // Unchanged values cost nothing and cause no repaint
        take_look() {
            for (const name in look)
                this.set_uniform_value('lg_' + name, look[name]);
            this.set_uniform_value('legible', legible);
        }

        get sample_reach() {
            return SAMPLE_REACH * scale_factor();
        }

        get corner_radius() {
            return this._corner_radius;
        }

        set corner_radius(value) {
            if (this._corner_radius !== value) {
                this._corner_radius = value;

                this.update_scaled_uniforms();
            }
        }

        get width() {
            return this._width;
        }

        set width(value) {
            if (this._width !== value) {
                this._width = value;

                this.set_uniform_value('width', this._width + TEXTURE_EXTRA);
                this.update_scaled_uniforms();
            }
        }

        get height() {
            return this._height;
        }

        set height(value) {
            if (this._height !== value) {
                this._height = value;

                this.set_uniform_value('height', this._height + TEXTURE_EXTRA);
                this.update_scaled_uniforms();
            }
        }

        get clip() {
            return [this._clip_x0, this._clip_y0, this._clip_width, this._clip_height];
        }

        set clip(value) {
            let previous_clip = this.clip;
            const previous_on_screen = this._clip_on_screen;
            const previous_origin = this._clip_origin;
            [this._clip_x0, this._clip_y0, this._clip_width, this._clip_height] = value;

            // Only smooth a resize of glass that is on screen. A rect set while the actor is hidden (an
            // empty one while a menu opens, or a new surface on a reused background) is not a resize of
            // the rect before it, and stabilizing from it moves the zoom centre and edges once it settles.
            const actor = this.get_actor();
            this._clip_on_screen = !!actor && actor.is_mapped() && this._clip_width > 0 && this._clip_height > 0;
            // The rect is in the actor's own coordinates, and a viewport actor moves when its sampling margin
            // changes (it grows to the whole stage when a resize starts). Compare in the current coordinates,
            // using the actor's position on the stage: a window's viewport is a child of the window actor, so
            // its own x/y also change when only the window moves.
            this._clip_origin = actor ? stage_position(actor) : null;
            if (previous_origin && this._clip_origin) {
                const dx = previous_origin[0] - this._clip_origin[0];
                const dy = previous_origin[1] - this._clip_origin[1];
                previous_clip = [previous_clip[0] + dx, previous_clip[1] + dy, previous_clip[2], previous_clip[3]];
                if (this._stable_clip_x0 !== null) this._stable_clip_x0 += dx;
                if (this._stable_clip_y0 !== null) this._stable_clip_y0 += dy;
            }
            let shader_clip = this._stabilized_clip(previous_on_screen && this._clip_on_screen ? previous_clip : null);

            this._send_rect(shader_clip);
        }

        // A rect in the actor's own coordinates, for the shader in those of the texture. A negative size
        // stays negative: the whole actor.
        _send_rect([x, y, width, height]) {
            this.set_uniform_value('clip_x0', x + TEXTURE_START);
            this.set_uniform_value('clip_y0', y + TEXTURE_START);
            this.set_uniform_value('clip_width', width);
            this.set_uniform_value('clip_height', height);
            this.update_scaled_uniforms();
        }

        // Optional bounds for the glass shape (edges, rim, corners), in actor-local pixels, used instead
        // of the actor's clip. BlurCinnamon's viewport actors have no clip and are larger than the visible
        // area (they include the blur's sampling margin), so without this the glass edge would be drawn out
        // in that margin and then cut away by the corner effect. null goes back to following the actor's clip.
        get glass_rect() {
            return this._glass_rect;
        }

        set glass_rect(rect) {
            const new_rect = rect ? [...rect] : null;
            const old_rect = this._glass_rect;
            if (new_rect === old_rect ||
                (new_rect && old_rect && new_rect.every((v, i) => v === old_rect[i]))) {
                // Unchanged in the actor's coordinates, but the actor may have moved with its window, and
                // the glass with it. Keep its origin current, so the next rect is compared from there.
                const actor = this.get_actor();
                this._clip_origin = actor ? stage_position(actor) : null;
                return;
            }

            this._glass_rect = new_rect;
            const actor = this.get_actor();
            if (new_rect || actor)
                this.clip = this._bounds_for_actor(actor);
        }

        // Liquid Glass project: glass that follows an animating actor (menus, banners, a leaning
        // bar). The rect is exact every frame, so the resize stabiliser is bypassed; only the clip
        // uniforms change.
        follow_rect(rect) {
            if (this._clip_settle_timeout_id) {
                GLib.Source.remove(this._clip_settle_timeout_id);
                this._clip_settle_timeout_id = null;
            }
            this._stable_clip_x0 = this._stable_clip_y0 = null;
            this._stable_clip_width = this._stable_clip_height = null;
            this._stabilize_clip_x = this._stabilize_clip_y = false;
            this._glass_rect = [...rect];
            [this._clip_x0, this._clip_y0, this._clip_width, this._clip_height] = rect;
            // The next ordinary clip must not be "stabilised" from this one
            this._clip_on_screen = false;
            const actor = this.get_actor();
            this._clip_origin = actor ? stage_position(actor) : null;
            this._send_rect(rect);
        }

        // Liquid Glass project: the sway uniforms (see refraction.glsl) are written by the
        // mac-dock-fx driver. All zero is the glass at rest.
        set_sway(values) {
            this._swayed = true;
            for (const name in values)
                this.set_uniform_value(name, values[name]);
        }

        reset_sway() {
            if (!this._swayed)
                return;
            this._swayed = false;
            for (const name of SWAY_UNIFORMS)
                this.set_uniform_value(name, 0);
        }

        // Liquid Glass project: the pointer over this glass, in its own px (touch.js)
        set_touch(x, y, on, press) {
            this._touched = on > 0;
            this.set_uniform_value('touch_x', x);
            this.set_uniform_value('touch_y', y);
            this.set_uniform_value('touch_on', on);
            this.set_uniform_value('touch_press', press);
        }

        reset_touch() {
            if (this._touched)
                this.set_touch(0, 0, 0, 0);
        }

        _bounds_for_actor(actor) {
            if (this._glass_rect)
                return this._glass_rect;
            return (actor && actor.has_clip) ? actor.get_clip() : [0, 0, -10, -10];
        }

        get opacity_factor() {
            return this._opacity_factor;
        }

        set opacity_factor(value) {
            if (this._opacity_factor !== value) {
                this._opacity_factor = value;

                this.set_uniform_value('opacity_factor', this._opacity_factor);
            }
        }

        _stabilized_clip(previous_clip) {
            if (!previous_clip || this._clip_width < 0 || this._clip_height < 0) {
                this._stable_clip_x0 = null;
                this._stable_clip_y0 = null;
                this._stable_clip_width = null;
                this._stable_clip_height = null;
                this._stabilize_clip_x = false;
                this._stabilize_clip_y = false;
                if (this._clip_settle_timeout_id) {
                    GLib.Source.remove(this._clip_settle_timeout_id);
                    this._clip_settle_timeout_id = null;
                }
                return [
                    this._clip_x0,
                    this._clip_y0,
                    this._clip_width,
                    this._clip_height
                ];
            }

            const [previous_x0, previous_y0, previous_width, previous_height] = previous_clip;

            [this._stable_clip_x0, this._stable_clip_width, this._stabilize_clip_x] =
                this._stabilized_clip_axis(
                    this._clip_x0,
                    this._clip_width,
                    previous_x0,
                    previous_width,
                    this._stable_clip_x0,
                    this._stable_clip_width,
                    this._stabilize_clip_x
                );
            [this._stable_clip_y0, this._stable_clip_height, this._stabilize_clip_y] =
                this._stabilized_clip_axis(
                    this._clip_y0,
                    this._clip_height,
                    previous_y0,
                    previous_height,
                    this._stable_clip_y0,
                    this._stable_clip_height,
                    this._stabilize_clip_y
                );

            if (this._clip_settle_timeout_id)
                GLib.Source.remove(this._clip_settle_timeout_id);

            if (!this._stabilize_clip_x && !this._stabilize_clip_y) {
                this._clip_settle_timeout_id = null;
                return [
                    this._stable_clip_x0,
                    this._stable_clip_y0,
                    this._stable_clip_width,
                    this._stable_clip_height
                ];
            }

            this._clip_settle_timeout_id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 220, () => {
                this._stable_clip_x0 = this._clip_x0;
                this._stable_clip_y0 = this._clip_y0;
                this._stable_clip_width = this._clip_width;
                this._stable_clip_height = this._clip_height;
                this._stabilize_clip_x = false;
                this._stabilize_clip_y = false;
                this._clip_settle_timeout_id = null;
                this.clip = [this._clip_x0, this._clip_y0, this._clip_width, this._clip_height];
                this.queue_repaint();
                return GLib.SOURCE_REMOVE;
            });

            return [
                this._stable_clip_x0,
                this._stable_clip_y0,
                this._stable_clip_width,
                this._stable_clip_height
            ];
        }

        _stabilized_clip_axis(
            start,
            size,
            previous_start,
            previous_size,
            stable_start,
            stable_size,
            stabilizing
        ) {
            const size_changed =
                previous_size !== null &&
                previous_size >= 0 &&
                Math.abs(size - previous_size) > CLIP_STABILIZE_EPSILON;

            if (!stabilizing && !size_changed)
                return [start, size, false];

            const end = start + size;
            const resolved_stable_start = stable_start ?? previous_start ?? start;
            const resolved_stable_size = stable_size ?? previous_size ?? size;
            const stable_end = resolved_stable_start + resolved_stable_size;
            const resolved_start = Math.min(resolved_stable_start, start);
            const resolved_end = Math.max(stable_end, end);

            return [resolved_start, resolved_end - resolved_start, true];
        }

        update_scaled_uniforms() {
            const scale = scale_factor();
            const rect_width =
                this._stable_clip_width ?? (this._clip_width >= 0 ? this._clip_width : this.width);
            const rect_height =
                this._stable_clip_height ?? (this._clip_height >= 0 ? this._clip_height : this.height);
            const half = Math.max(1, Math.min(rect_width, rect_height) / 2);

            this.set_uniform_value('lg_scale', scale);
            this.set_uniform_value('corner_radius', Math.min((this.corner_radius ?? 0) * scale, half));
        }

        _disconnect_theme_signal() {
            if (this._theme_connection_id) {
                this._theme_context.disconnect(this._theme_connection_id);
                this._theme_connection_id = null;
            }
        }

        vfunc_pre_paint(paintContext) {
            if (!super.vfunc_pre_paint(paintContext))
                return false;
            Utils.extendOffscreenViewport(paintContext, this.get_actor());
            return true;
        }

        vfunc_set_actor(actor) {
            this._disconnect_theme_signal();

            if (this._actor_connection_size_id) {
                let old_actor = this.get_actor();
                old_actor?.disconnect(this._actor_connection_size_id);
            }
            if (this._actor_connection_clip_rect_id) {
                let old_actor = this.get_actor();
                old_actor?.disconnect(this._actor_connection_clip_rect_id);
            }
            if (this._clip_settle_timeout_id) {
                GLib.Source.remove(this._clip_settle_timeout_id);
                this._clip_settle_timeout_id = null;
            }
            if (actor) {
                this.width = actor.width;
                this.height = actor.height;
                this._actor_connection_size_id = actor.connect('notify::size', _ => {
                    this.width = actor.width;
                    this.height = actor.height;
                });

                this.clip = this._bounds_for_actor(actor);
                this._actor_connection_clip_rect_id = actor.connect('notify::clip-rect', _ => {
                    this.clip = this._bounds_for_actor(actor);
                });
            }
            else {
                this._actor_connection_size_id = null;
                this._actor_connection_clip_rect_id = null;
                this._stable_clip_x0 = null;
                this._stable_clip_y0 = null;
                this._stable_clip_width = null;
                this._stable_clip_height = null;
                this._stabilize_clip_x = false;
                this._stabilize_clip_y = false;
            }

            super.vfunc_set_actor(actor);

            if (actor) {
                attached.add(this);
                this.take_look();
                this.update_scaled_uniforms();
                this._theme_context = St.ThemeContext.get_for_stage(global.stage);
                this._theme_connection_id = this._theme_context.connect('notify::scale-factor', () => this.update_scaled_uniforms());
            } else {
                attached.delete(this);
            }
        }
    });
