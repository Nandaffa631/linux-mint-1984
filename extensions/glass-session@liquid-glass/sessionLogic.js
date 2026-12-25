// What glass-session decides, without any shell imports, so the tests in tests/session_logic.js can
// drive it with a fake clock. extension.js supplies the real idle monitor, timers and processes.

var DEFAULT_MINUTES = {standby: 15, sleep: 60};
var KINDS = ['standby', 'sleep'];
var RETRY_SEC = 300;          // a blocked check is asked again this often while you stay away
var EXIT_ACTED = 0;           // `glass-idle --check` exit code: it did the thing

/* config.json text (null = no file) -> {standby: ms, sleep: ms}, 0 = never.
   Returns null for a file that is not JSON (half written), so the caller keeps what it had. */
function parseThresholds(text) {
    let conf = {};
    if (text !== null) {
        try { conf = JSON.parse(text); } catch (e) { return null; }
        if (!conf || typeof conf !== 'object') return null;
    }
    let out = {};
    for (let kind of KINDS) {
        let raw = conf[kind + '_min'];
        let min = raw === undefined || raw === null || raw === '' ? NaN : Number(raw);
        if (!isFinite(min)) min = DEFAULT_MINUTES[kind];
        out[kind] = Math.round(Math.max(0, min) * 60000);
    }
    return out;
}

/* Only a drag that carries files is worth a target: it accepts nothing else. */
function carriesFiles(mimetypes) {
    return Array.isArray(mimetypes) && mimetypes.indexOf('text/uri-list') >= 0;
}

/* localsend.json as the widgets write it -> is there a card to put a target on? */
function hasCard(text) {
    try {
        return Object.values(JSON.parse(text)).some(r => r && r.w > 1 && r.h > 1);
    } catch (e) {
        return false;
    }
}

/* Idle rules.
   env: addIdleWatch(ms, cb), addActiveWatch(cb), removeWatch(id), idleTime() in ms,
        addTimeout(seconds, cb) (one shot), removeTimeout(id),
        runCheck(kind, done(exitCode)) -> {cancel()}                                                  */
var IdleScheduler = class IdleScheduler {
    constructor(env) {
        this.env = env;
        this.limits = {standby: 0, sleep: 0};
        this.watches = {};      // idle watches, kind -> id
        this.fallback = {};     // timers that stand in while muffin holds the watches back
        this.retry = {};
        this.running = {};
        this.done = {};         // acted once; only real input allows it again
        this.activeWatch = 0;
        this.inhibited = false;
    }

    setThresholds(limits) {
        if (KINDS.every(k => limits[k] === this.limits[k])) return;
        for (let kind of KINDS) {
            this._drop(this.watches, kind, id => this.env.removeWatch(id));
            this._drop(this.fallback, kind, id => this.env.removeTimeout(id));
            this._drop(this.retry, kind, id => this.env.removeTimeout(id));
        }
        this.limits = {standby: limits.standby, sleep: limits.sleep};
        for (let kind of KINDS) {
            if (this.limits[kind] > 0)
                this.watches[kind] = this.env.addIdleWatch(this.limits[kind], () => this._reached(kind));
        }
        if (this.inhibited) this._armFallbacks();
    }

    /* Muffin does not fire idle watches while any app inhibits idle, including apps the config says to
       ignore. In that state we time it ourselves; `glass-idle --check` still has the last word. */
    setInhibited(inhibited) {
        if (inhibited === this.inhibited) return;
        this.inhibited = inhibited;
        if (inhibited) this._armFallbacks();
        else for (let kind of KINDS) this._drop(this.fallback, kind, id => this.env.removeTimeout(id));
    }

    destroy() {
        this.setThresholds({standby: 0, sleep: 0});
        for (let kind of KINDS)
            this._drop(this.running, kind, handle => handle.cancel());
        if (this.activeWatch) this.env.removeWatch(this.activeWatch);
        this.activeWatch = 0;
        this.done = {};
    }

    _drop(table, kind, undo) {
        if (table[kind] === undefined) return;
        let value = table[kind];
        delete table[kind];
        undo(value);
    }

    _armFallbacks() {
        for (let kind of KINDS) this._armFallback(kind);
    }

    _armFallback(kind) {
        if (!this.limits[kind] || this.fallback[kind] !== undefined || this.done[kind] ||
            this.running[kind] || this.retry[kind] !== undefined)
            return;
        let left = this.limits[kind] - this.env.idleTime();
        this.fallback[kind] = this.env.addTimeout(Math.max(1, Math.ceil(left / 1000)), () => {
            delete this.fallback[kind];
            if (this.env.idleTime() >= this.limits[kind]) this._reached(kind);
            else this._armFallback(kind);       // there was input meanwhile: wait for the rest
        });
    }

    _reached(kind) {
        if (!this.activeWatch)
            this.activeWatch = this.env.addActiveWatch(() => this._active());
        if (this.done[kind] || this.running[kind]) return;
        this._drop(this.fallback, kind, id => this.env.removeTimeout(id));
        this._drop(this.retry, kind, id => this.env.removeTimeout(id));
        this._check(kind);
    }

    _check(kind) {
        let handle = {cancel() {}};
        this.running[kind] = handle;
        let finish = code => {
            if (this.running[kind] !== handle) return;      // cancelled meanwhile
            delete this.running[kind];
            if (code === EXIT_ACTED) {
                this.done[kind] = true;                     // after waking, wait for real input
            } else if (this.limits[kind] && this.env.idleTime() >= this.limits[kind]) {
                this.retry[kind] = this.env.addTimeout(RETRY_SEC, () => {
                    delete this.retry[kind];
                    if (this.env.idleTime() >= this.limits[kind]) this._check(kind);
                    else if (this.inhibited) this._armFallback(kind);
                });
            }
        };
        let started = this.env.runCheck(kind, finish);
        if (started) handle.cancel = () => started.cancel();
    }

    _active() {
        this.activeWatch = 0;               // muffin removes a user-active watch when it fires
        this.done = {};
        for (let kind of KINDS) {
            this._drop(this.retry, kind, id => this.env.removeTimeout(id));
            this._drop(this.running, kind, handle => handle.cancel());
        }
        if (this.inhibited) this._armFallbacks();
    }
};
