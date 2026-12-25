// Glass Session: the two jobs that used to keep a Python process waiting since login.
//  - Away from the PC: Muffin's idle monitor says when; `glass-idle --check` (a few seconds, then gone)
//    applies the rules and acts.
//  - A drag of files begins: `glass-localsend-drop --drag` shows the LocalSend target and exits with it.
// Everything here is a watch or a signal. Nothing runs while nothing happens.
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Meta = imports.gi.Meta;
const Logic = require('./sessionLogic');

const HOME = GLib.get_home_dir();
const IDLE = HOME + '/.local/bin/glass-idle';
const DROP = HOME + '/.local/bin/glass-localsend-drop';
const CONF = GLib.getenv('GLASS_IDLE_CONF') || GLib.get_user_config_dir() + '/glass-standby/config.json';
const CARDS = GLib.get_user_cache_dir() + '/glass-widgets/localsend.json';
const LOG = GLib.get_user_cache_dir() + '/glass-idle.log';
const INHIBIT_IDLE = 8;           // gnome-session inhibitor flag
const DROP_REPEAT_MS = 500;       // one drag can claim the selection more than once
const BUTTONS = imports.gi.Clutter.ModifierType.BUTTON1_MASK |
    imports.gi.Clutter.ModifierType.BUTTON2_MASK | imports.gi.Clutter.ModifierType.BUTTON3_MASK;

let session = null;
const reported = new Set();

function report(where, e) {
    if (reported.has(where)) return;
    reported.add(where);
    global.logError('glass-session: ' + where + ': ' + e);
}

// callbacks run inside the compositor: an error is logged once and goes no further
function guard(where, fn) {
    return (...args) => {
        try { return fn(...args); } catch (e) { report(where, e); }
    };
}

function readText(path) {
    try {
        let [ok, bytes] = GLib.file_get_contents(path);
        return ok ? imports.byteArray.toString(bytes) : null;
    } catch (e) {
        return null;
    }
}

function logLine(message) {
    try {
        let out = Gio.File.new_for_path(LOG).append_to(Gio.FileCreateFlags.NONE, null);
        out.write_all(GLib.DateTime.new_now_local().format('%Y-%m-%d %H:%M:%S ') + message + '\n', null);
        out.close(null);
    } catch (e) {}
}

function spawn(argv) {
    return Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE);
}

class Session {
    constructor() {
        this.timeouts = new Set();
        this.lastDrop = -DROP_REPEAT_MS;
        this.monitor = Meta.IdleMonitor.get_core();
        this.scheduler = new Logic.IdleScheduler(this._env());
        this.cancellable = new Gio.Cancellable();
        this.proxy = null;
        this.proxySignals = [];
        this.fileMonitor = null;
        this.selection = null;
        this.selectionSignal = 0;
    }

    _env() {
        let monitor = this.monitor;
        return {
            addIdleWatch: (ms, cb) => monitor.add_idle_watch(ms, guard('idle watch', () => cb())),
            addActiveWatch: cb => monitor.add_user_active_watch(guard('active watch', () => cb())),
            removeWatch: id => monitor.remove_watch(id),
            idleTime: () => monitor.get_idletime(),
            addTimeout: (seconds, cb) => {
                let id = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, seconds, () => {
                    this.timeouts.delete(id);
                    guard('timer', cb)();
                    return GLib.SOURCE_REMOVE;
                });
                this.timeouts.add(id);
                return id;
            },
            removeTimeout: id => {
                if (this.timeouts.delete(id)) GLib.source_remove(id);
            },
            runCheck: (kind, done) => {
                try {
                    let proc = spawn([IDLE, '--check', kind]);
                    proc.wait_async(null, guard('check finished', (p, res) => {
                        p.wait_finish(res);
                        done(p.get_if_exited() ? p.get_exit_status() : -1);
                    }));
                    return {cancel: () => proc.send_signal(15)};
                } catch (e) {
                    report('cannot run ' + IDLE, e);
                    done(-1);
                    return null;
                }
            },
        };
    }

    enable() {
        this._watchConfig();
        this._watchInhibitors();
        this._watchDrags();
        this._stopOldHelpers();
        logLine('started (glass-session extension)');
    }

    _watchConfig() {
        // the folder has to exist, or GIO would look for it every few seconds
        GLib.mkdir_with_parents(GLib.path_get_dirname(CONF), 0o755);
        this.fileMonitor = Gio.File.new_for_path(CONF).monitor_file(Gio.FileMonitorFlags.WATCH_MOVES, null);
        this.fileMonitor.connect('changed', guard('config changed', () => this._loadConfig()));
        this._loadConfig();
    }

    _loadConfig() {
        let exists = GLib.file_test(CONF, GLib.FileTest.EXISTS);
        let limits = Logic.parseThresholds(exists ? readText(CONF) : null);
        if (limits) this.scheduler.setThresholds(limits);
    }

    _watchInhibitors() {
        let name = 'org.gnome.SessionManager';
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
            name, '/org/gnome/SessionManager', name, this.cancellable, guard('session manager', (source, res) => {
                let proxy;
                try {
                    proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) report('session manager', e);
                    return;
                }
                this.proxy = proxy;
                let update = guard('inhibitors', () => {
                    let value = proxy.g_name_owner ? proxy.get_cached_property('InhibitedActions') : null;
                    this.scheduler.setInhibited(value !== null && (value.unpack() & INHIBIT_IDLE) !== 0);
                });
                this.proxySignals = [proxy.connect('g-properties-changed', update),
                                     proxy.connect('notify::g-name-owner', update)];
                update();
            }));
    }

    // Main.xdndHandler only hears drags that cross the shell's own surfaces; the X selection changes
    // owner for every drag between windows.
    _watchDrags() {
        this.selection = global.display.get_selection();
        this.selectionSignal = this.selection.connect('owner-changed', guard('drag', (sel, type, source) => {
            if (type !== Meta.SelectionType.SELECTION_DND || !source) return;
            if (!Logic.carriesFiles(source.get_mimetypes())) return;
            // the selection changes hands again when the drag is let go: nothing to show then
            if (!(global.get_pointer()[2] & BUTTONS)) return;
            let now = GLib.get_monotonic_time() / 1000;
            if (now - this.lastDrop < DROP_REPEAT_MS || !Logic.hasCard(readText(CARDS))) return;
            this.lastDrop = now;
            // the helper locks itself, so a second one for the same drag just exits
            spawn([DROP, '--drag']);
        }));
    }

    // Right after installing, the old waiting processes from this session are still alive and would act
    // a second time. Match only the no-argument form started from this HOME.
    _stopOldHelpers() {
        for (let script of [IDLE, DROP]) {
            let pattern = '^[^ ]*python3?[^ ]*( -I)? ' + GLib.regex_escape_string(script, -1) + '$';
            try {
                spawn(['pkill', '-u', GLib.get_user_name(), '-f', pattern]);
            } catch (e) {
                report('pkill', e);
            }
        }
    }

    disable() {
        this.cancellable.cancel();
        for (let id of this.proxySignals) this.proxy.disconnect(id);
        this.proxySignals = [];
        this.proxy = null;
        if (this.fileMonitor) this.fileMonitor.cancel();
        this.fileMonitor = null;
        if (this.selectionSignal) this.selection.disconnect(this.selectionSignal);
        this.selectionSignal = 0;
        this.scheduler.destroy();
        for (let id of this.timeouts) GLib.source_remove(id);
        this.timeouts.clear();
    }
}

function init() {}

function enable() {
    try {
        session = new Session();
        session.enable();
    } catch (e) {
        global.logError('glass-session: enable failed: ' + e);
        disable();
    }
}

function disable() {
    if (!session) return;
    guard('disable', () => session.disable())();
    session = null;
    reported.clear();
}
