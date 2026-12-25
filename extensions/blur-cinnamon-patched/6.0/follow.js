// liquid-glass patch: changed by the liquid-glass-project, see ../NOTICE
// Liquid Glass project addition (not part of upstream Blur Cinnamon).
// Keeps one glass surface exactly on an actor while that actor fades, scales or moves, from its
// first painted frame to its last. No timers: it listens to the actor's own property changes and
// repositions once per frame, before the redraw.

const Meta = imports.gi.Meta;
const Cinnamon = imports.gi.Cinnamon;

const WATCHED = ['allocation', 'x', 'y', 'scale-x', 'scale-y', 'translation-x', 'translation-y',
                 'opacity', 'visible', 'mapped'];

// How opaque the actor looks, counting its parents up to (not including) stopAt, which also
// contains the glass and therefore already applies its own opacity to it.
function opacityBelow(actor, stopAt) {
   let value = 1;
   for (let a = actor; a && a !== stopAt; a = a.get_parent())
      value *= a.opacity / 255;
   return Math.round(value * 255);
}

var GlassFollow = class GlassFollow {
   // source  the actor whose painted rectangle the glass covers
   // watch   actors whose changes can move, fade or resize the source
   // place   function(shown, restWidth, restHeight, opacity): puts the glass there
   // hide    function(): the source is not on screen
   // insets  optional function() -> [left, top, right, bottom] of the source that is not glass
   // stopAt  function() -> parent of the glass actor (see opacityBelow)
   constructor({ source, watch, place, hide, insets = null, stopAt }) {
      this._source = source;
      this._place = place;
      this._hide = hide;
      this._insets = insets;
      this._stopAt = stopAt;
      this._ids = new Map();
      this._laterId = 0;
      this._stopped = false;

      const actors = new Set([source, ...watch]);
      for (const actor of actors) {
         const ids = [];
         if (watch.includes(actor)) {
            for (const name of WATCHED)
               ids.push(actor.connect('notify::' + name, () => this.queue()));
         }
         ids.push(actor.connect('destroy', () => {
            this._ids.delete(actor);
            if (actor === this._source) {
               this._source = null;
               this._hide();
               this.stop();
            }
         }));
         this._ids.set(actor, ids);
      }
   }

   queue() {
      if (this._laterId || this._stopped)
         return;
      this._laterId = Meta.later_add(Meta.LaterType.BEFORE_REDRAW, () => {
         this._laterId = 0;
         this.update();
         return false;
      });
   }

   update() {
      const source = this._source;
      if (!source || this._stopped)
         return;
      try {
         if (!source.get_stage() || !source.is_mapped()) {
            this._hide();
            return;
         }
         // get_allocation_box() runs a pending relayout first, so a just-shown actor has its
         // real size on its very first frame
         const own = source.get_allocation_box();
         let restWidth = own.x2 - own.x1, restHeight = own.y2 - own.y1;
         const box = Cinnamon.util_get_transformed_allocation(source);
         let x = box.x1, y = box.y1, width = box.x2 - box.x1, height = box.y2 - box.y1;
         if (![x, y, width, height, restWidth, restHeight].every(Number.isFinite) ||
             width <= 0 || height <= 0 || restWidth <= 0 || restHeight <= 0) {
            this._hide();
            return;
         }
         if (this._insets) {
            const [left, top, right, bottom] = this._insets();
            const sx = width / restWidth, sy = height / restHeight;
            x += left * sx;
            y += top * sy;
            width -= (left + right) * sx;
            height -= (top + bottom) * sy;
            restWidth -= left + right;
            restHeight -= top + bottom;
         }
         this._place({ x, y, width, height }, restWidth, restHeight, opacityBelow(source, this._stopAt()));
      } catch (e) {
         global.logError(`BlurCinnamon: glass could not follow its actor: ${e}\n${e.stack}`);
         this.stop();
      }
   }

   stop() {
      if (this._stopped)
         return;
      this._stopped = true;
      if (this._laterId) {
         Meta.later_remove(this._laterId);
         this._laterId = 0;
      }
      for (const [actor, ids] of this._ids)
         ids.forEach((id) => actor.disconnect(id));
      this._ids.clear();
   }
};
