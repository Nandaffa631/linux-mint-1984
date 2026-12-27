// liquid-glass patch: changed by the liquid-glass-project, see ../NOTICE
const GLib = imports.gi.GLib;
const Cogl = imports.gi.Cogl;

const UUID = "BlurCinnamon@klangman";

// In use for the effects, to prevent boilerplate code
function setup_params(outer_this, params) {
    // setup each parameter, either with the given or the default value
    for (const params_name in outer_this.constructor.default_params) {
        outer_this["_" + params_name] = null;
        outer_this[params_name] = params_name in params ?
            params[params_name] :
            outer_this.constructor.default_params[params_name];
    }
}

function get_shader_source(shader_filename) {
    let file_name = GLib.get_user_data_dir() + '/cinnamon/extensions/' + UUID + "/6.0/" + shader_filename;
    let [ok, content] = GLib.file_get_contents(file_name);
    return (new TextDecoder().decode(content));
}

// Muffin's ClutterOffscreenEffect sizes its texture from the actor's paint volume, but always
// sets the offscreen framebuffer's viewport to the size of the *stage*
// (clutter_offscreen_effect_pre_paint()). GL clips everything outside the viewport, so when
// the actor is about as wide (or tall) as the screen, e.g. a screen-wide window whose surface
// also holds a client-side shadow, the part of the texture past the stage size is never drawn
// and the right (or bottom) side of the effect disappears.
// Call this right after the parent pre_paint(): it widens the viewport around its centre by a
// whole number of pixels on each side and scales the projection's x and y down to match, so
// every actor pixel still lands on the same texture pixel, but the whole texture is covered.
let viewportErrorLogged = false;

// get_framebuffer() pins the offscreen framebuffer (and its texture) in VRAM until the JS garbage
// collector frees its wrapper (see extendOffscreenViewport()). A collection sweeps all of Cinnamon's
// JavaScript and takes several frames, so it waits for a moment in which the lost frames are not seen:
// the less is pinned, the longer it can wait. It runs from a main-loop source, never inside a paint.
// Other extensions with their own copy of this code (Rounded Corners, on every window that is not
// maximised) would still collect in the middle of motion, so what they ask for waits here too.
const FB_GC_SETTLE_MS = 1000;             // first look after something new was pinned
// while one is pending, no look is sooner than this after the one before (but at FB_GC_NOW_MB)
const FB_GC_RETRY_MS = 2000;
const FB_GC_IDLE_MS = 4000;               // without input for this long, nobody is waiting for a frame
const FB_GC_QUIET_MB = 48;                // from here on, springs at rest and a short pause are enough
const FB_GC_PAUSE_MS = 500;               // that pause: a workspace slide or window animation is over
const FB_GC_PAUSE_LOOKS = 4;              // looks that wait for it, so steady input cannot put it off
const FB_GC_NOW_MB = 256;                 // from here on, nothing is waited for
let fbGcTimeoutId = 0;
let fbGcForced = false;
let fbGcPauseLooks = 0;
let fbGcPinned = 0;                       // bytes, an estimate on the high side
let fbGcCount = 0, fbGcLastMs = 0, fbGcAt = 0;

// The same texture again pins nothing new, a new size is a new texture. Only the actor is known here,
// not which of its effects is painting. Each has a texture of its own, all of one size (no effect here
// changes the paint volume): remember the last size and charge a change for every effect, also a change
// back to an earlier one. This is kept across collections: fetching the live texture again costs nothing
// until it is replaced, and a surface that only repaints must not ask again. So the size is a property of
// the actor: a WeakMap is keyed by the JS wrapper, and a wrapper with no JS state of its own does not
// survive a collection although its actor lives.
function newlyPinnedBytes(actor, width, height) {
    let bytes = width * height * 4;
    if (!actor)
        return bytes;                     // cannot tell, so count it
    let effects = Math.max(1, actor.get_effects().length);
    let size = width + 'x' + height + 'x' + effects;
    if (actor._lgGcSize === size)
        return 0;
    actor._lgGcSize = size;
    return bytes * effects;
}

function forgetSizes(actor) {
    delete actor._lgGcSize;
    actor.get_children().forEach(forgetSizes);
}

function recordFramebufferGC() {
    global.lgGC = {count: fbGcCount, lastMs: fbGcLastMs, at: fbGcAt, pinnedMB: fbGcPinned / 1048576};
}

function idleTime() {
    try {
        return imports.gi.Meta.IdleMonitor.get_core().get_idletime();
    } catch (e) {
        return FB_GC_IDLE_MS;             // no monitor: the springs alone decide
    }
}

function armFramebufferGC(ms) {
    fbGcTimeoutId = GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => {
        fbGcTimeoutId = 0;
        lookForFramebufferGC();
        return GLib.SOURCE_REMOVE;
    });
}

function lookForFramebufferGC() {
    let pinnedMB = fbGcPinned / 1048576;
    if (pinnedMB < FB_GC_NOW_MB) {
        if (global.lgBusy?.())
            return armFramebufferGC(FB_GC_RETRY_MS);
        let idle = idleTime();
        if (pinnedMB < FB_GC_QUIET_MB) {
            if (idle < FB_GC_IDLE_MS)
                return armFramebufferGC(Math.max(FB_GC_RETRY_MS, FB_GC_IDLE_MS - idle));
        } else if (idle < FB_GC_PAUSE_MS && fbGcPauseLooks++ < FB_GC_PAUSE_LOOKS) {
            return armFramebufferGC(FB_GC_RETRY_MS);
        }
    }
    fbGcForced = false;
    fbGcPauseLooks = 0;
    let start = GLib.get_monotonic_time();
    systemGC();
    let end = GLib.get_monotonic_time();
    fbGcPinned = 0;
    fbGcCount++;
    fbGcLastMs = (end - start) / 1000;
    fbGcAt = end / 1000;                  // ms, monotonic clock
    recordFramebufferGC();
}

function scheduleFramebufferGC(actor, fb) {
    let bytes = newlyPinnedBytes(actor, fb.get_width(), fb.get_height());
    if (bytes)
        countPinned(bytes);
}

function countPinned(bytes) {
    fbGcPinned += bytes;
    recordFramebufferGC();
    if (fbGcPinned >= FB_GC_NOW_MB * 1048576) {
        if (fbGcForced)
            return;   // already due as soon as the main loop gets to it
        fbGcForced = true;
        if (fbGcTimeoutId)
            GLib.source_remove(fbGcTimeoutId);
        armFramebufferGC(0);
    } else if (!fbGcTimeoutId) {
        armFramebufferGC(FB_GC_SETTLE_MS);
    }
}

// A collection someone else asks for waits like our own. The only one who asks is Rounded Corners, and
// it asks again on every repaint of a window at a screen edge, so what can be new is worked out here: its
// two textures per window (the window, and its shadow around it), for windows that are new or changed
// size since the last request. A resize makes new ones at every step, far more than the windows show
// now: after one, nothing is waited for, as before. Looking Glass (its button and FullGc) is someone
// asking by hand and is served at once. cancelFramebufferGC() puts the original back.
const FB_GC_SHADOW_PX = 25;               // about what the shadow adds on each side
const FB_GC_RESIZE_MS = 5000;             // a request about a resize comes about 1 s after it
let fbGcWindowSizes = new WeakMap();      // window actor -> its size at the last request
let fbGcResizeEnd = -Infinity;            // ms, when a resize ended that no request has seen yet

function isResize(op) {
    const GrabOp = imports.gi.Meta.GrabOp;
    return Object.keys(GrabOp).some(name => name.includes('RESIZING_') && GrabOp[name] === op);
}

// the signal's last argument is the grab operation
let fbGcGrabId = global.display.connect('grab-op-end', (...args) => {
    if (isResize(args[args.length - 1]))
        fbGcResizeEnd = GLib.get_monotonic_time() / 1000;
});

function requestedBytes() {
    let resized = GLib.get_monotonic_time() / 1000 - fbGcResizeEnd < FB_GC_RESIZE_MS ||
                  isResize(global.display.get_grab_op());
    fbGcResizeEnd = -Infinity;
    let bytes = 0;
    for (let actor of global.get_window_actors()) {
        let [width, height] = actor.get_size();
        let size = width + 'x' + height;
        if (fbGcWindowSizes.get(actor) === size)
            continue;
        fbGcWindowSizes.set(actor, size);
        bytes += 4 * (width * height + (width + 2 * FB_GC_SHADOW_PX) * (height + 2 * FB_GC_SHADOW_PX));
    }
    return resized ? FB_GC_NOW_MB * 1048576 : bytes;
}

const systemGC = imports.system.gc.lgOriginal || imports.system.gc;
function deferredGC() {
    let caller = (new Error().stack || '').split('\n')[1] || '';
    if (caller.includes('lookingGlass.js'))
        return systemGC();
    let bytes = requestedBytes();
    if (bytes)
        countPinned(bytes);
}
deferredGC.lgOriginal = systemGC;
imports.system.gc = deferredGC;

// Drop a pending collection and everything counted, for disable()
function cancelFramebufferGC() {
    if (fbGcTimeoutId) {
        GLib.source_remove(fbGcTimeoutId);
        fbGcTimeoutId = 0;
    }
    if (imports.system.gc === deferredGC)
        imports.system.gc = systemGC;
    if (fbGcGrabId) {
        global.display.disconnect(fbGcGrabId);
        fbGcGrabId = 0;
    }
    fbGcWindowSizes = new WeakMap();
    fbGcResizeEnd = -Infinity;
    fbGcForced = false;
    fbGcPauseLooks = 0;
    fbGcPinned = fbGcCount = fbGcLastMs = fbGcAt = 0;
    forgetSizes(global.stage);
    delete global.lgGC;
}

// True if the actor's paint box (what ClutterOffscreenEffect sizes its texture from) is inside the stage,
// in which case extendOffscreenViewport() has nothing to do.
function actorInsideStage(actor) {
    let stage = actor.get_stage();
    if (!stage)
        return false;
    let [ok, box] = actor.get_paint_box();
    if (!ok)
        return false;
    // Round outwards like the offscreen effect does. Touching the stage edge exactly is still inside: a blur
    // viewport clamped to the stage (a window over a panel at the screen edge) must take this early return.
    return Math.floor(box.x1) >= 0 && Math.floor(box.y1) >= 0 &&
           Math.ceil(box.x2) <= stage.width && Math.ceil(box.y2) <= stage.height;
}
function viewportExtension(start, size, fbSize) {
    // Pixels to add on each side so that [start - e, start + size + e] covers [0, fbSize]
    return Math.max(0, Math.ceil(start), Math.ceil(fbSize - (start + size)));
}
//
// actor (optional, the effect's actor): when its paint box lies inside the stage there is nothing to
// extend, so return without touching the framebuffer. That matters for memory, not just speed:
// get_framebuffer() hands JS a wrapper that keeps the offscreen framebuffer - and the texture it renders
// into - alive until the JS garbage collector runs. While the actor's size changes every frame (dragging
// a blurred window along a screen edge or over a panel, where the blur's expanded rect gets clamped to the
// stage; resizing a window) ClutterOffscreenEffect makes a new texture each frame, and every one of them
// stayed pinned in VRAM by its wrapper until the next GC, so VRAM climbed during the drag and only fell
// some time after it stopped.
function extendOffscreenViewport(paintContext, actor = null) {
    try {
        if (actor && actorInsideStage(actor))
            return;
        let fb = paintContext.get_framebuffer();
        scheduleFramebufferGC(actor, fb);
        let [vx, vy, vw, vh] = fb.get_viewport4fv();
        if (!(vw > 0 && vh > 0))
            return;
        let ex = viewportExtension(vx, vw, fb.get_width());
        let ey = viewportExtension(vy, vh, fb.get_height());
        if (ex === 0 && ey === 0)
            return;
        let newWidth = vw + 2 * ex, newHeight = vh + 2 * ey;
        // projection' = scale(vw / newWidth, vh / newHeight) * projection (scales NDC x/y)
        let projection = fb.get_projection_matrix();
        let scale = projection.copy();
        scale.init_identity();
        scale.scale(vw / newWidth, vh / newHeight, 1);
        let result = projection.copy();
        result.multiply(scale, projection);
        fb.set_projection_matrix(result);
        fb.set_viewport(vx - ex, vy - ey, newWidth, newHeight);
    } catch (e) {
        if (!viewportErrorLogged) {
            viewportErrorLogged = true;
            logError(e, "BlurCinnamon: couldn't extend the offscreen viewport");
        }
    }
}
