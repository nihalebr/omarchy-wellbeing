import QtQuick
import ShellTest
import Quickshell

// The faked Omarchy shell, bar side. It loads the real BarWidget.qml — nothing
// in the plugin is re-implemented or patched here — and stands in for the bar
// host around it: the injected `bar` and `settings`, the environment, the
// clock, and every day-file read the widget spawns.
//
// The widget is one instance per monitor, so this mounts several and keeps
// them in each other's `moduleWidgets()`. That is the only way an IPC call,
// which reaches exactly one instance, can be seen relaying to the others.
//
// As on the service side, nothing completes on its own: a reader stays running
// until the driver says it exited and with what output, the clock only moves
// when the driver moves it, and the widget's three timers are stopped the
// moment an instance exists.
//
// Commands arrive over HTTP from widget-host.ts and are answered with the
// command's reply plus a snapshot of every mounted widget at rest.
QtObject {
    id: harness

    property string baseUrl: ""
    property var widgetComponent: null
    property var slots_: []          // { bar, widget } per monitor, in order
    property var shellStub: null
    property var watchedTimers: []
    property int mounts: 0
    property int unmounts: 0
    property int spawnCursor: 0

    // The live shell.json, parsed in this engine so the layout sections are
    // real JS arrays, as they are when the shell parses the file.
    property var config: ({})

    readonly property string moduleId: "nihalebr.wellbeing"

    // manifest.json's declared defaults. The shell does not merge these in for
    // the widget: it passes the layout entry through and the widget falls back
    // per key in setting(). They are here so the snapshot can say what a
    // missing key should have resolved to.
    readonly property var declaredDefaults: ({
        sampleSeconds: 5,
        idleTimeoutSeconds: 180,
        showLabel: "Off",
        dailyGoalMinutes: 0,
        historyDays: 14
    })

    function defaultConfigJson() {
        return '{"bar":{"layout":{"left":[],"center":[],"right":[{"id":"nihalebr.wellbeing"}]}}}';
    }

    // ------------------------------------------------- settings resolution
    //
    // Mirrors plugins/bar/BarModel.js: entryId() takes a bare string entry as
    // its own id, and entrySettings() is the layout entry with `id` removed.
    // The widget's setting() then falls back per key. Getting this wrong would
    // make every rendered-state assertion a statement about the harness, so it
    // follows the shell's two functions rather than paraphrasing them.

    function entryId(entry) {
        if (typeof entry === "string")
            return entry;
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
            var id = entry["id"];
            if (id !== undefined && id !== null && String(id) !== "")
                return String(id);
        }
        return "";
    }

    function entrySettings(entry) {
        if (!entry || typeof entry !== "object" || Array.isArray(entry))
            return ({});
        var copy = ({});
        for (var key in entry) {
            if (key === "id")
                continue;
            copy[key] = entry[key];
        }
        return copy;
    }

    // The widget's own entry, wherever on the bar it sits. A config with no
    // bar, a section that is not a list, or the widget taken off the bar all
    // land here as "no entry", which is the empty-settings case.
    function findEntry() {
        var cfg = config;
        if (!cfg || !cfg.bar || !cfg.bar.layout)
            return null;
        var sections = ["left", "center", "right"];
        for (var s = 0; s < sections.length; s++) {
            var list = cfg.bar.layout[sections[s]];
            if (!Array.isArray(list))
                continue;
            for (var i = 0; i < list.length; i++)
                if (entryId(list[i]) === moduleId)
                    return list[i];
        }
        return null;
    }

    function currentSettings() {
        return entrySettings(findEntry());
    }

    // Which section it sits in, or "" when it is off the bar. The widget does
    // not read this; the test uses it to say what the bar should be showing.
    function currentSection() {
        var cfg = config;
        if (!cfg || !cfg.bar || !cfg.bar.layout)
            return "";
        var sections = ["left", "center", "right"];
        for (var s = 0; s < sections.length; s++) {
            var list = cfg.bar.layout[sections[s]];
            if (!Array.isArray(list))
                continue;
            for (var i = 0; i < list.length; i++)
                if (entryId(list[i]) === moduleId)
                    return sections[s];
        }
        return "";
    }

    // ------------------------------------------------------------- lifecycle

    function mount(count) {
        if (slots_.length > 0)
            return "already-mounted";
        var n = count | 0;
        if (n < 1)
            n = 1;
        Bus.reset();
        Quickshell.reset();
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        spawnCursor = 0;
        watchedTimers = [];

        shellStub = Qt.createQmlObject('import ShellTest; ServiceStub {}', harness);
        config = JSON.parse(defaultConfigJson());

        var made = [];
        var settings = currentSettings();
        for (var i = 0; i < n; i++) {
            var bar = Qt.createQmlObject('import ShellTest; BarStub {}', harness);
            bar.shell = shellStub;
            var w = widgetComponent.createObject(null, {
                bar: bar,
                moduleName: moduleId,
                settings: settings
            });
            if (!w)
                return "create-failed";
            made.push({ bar: bar, widget: w });
        }
        slots_ = made;
        mounts = mounts + 1;
        linkPeers();
        stopTimers();
        return "mounted:" + n;
    }

    function unmount() {
        if (slots_.length === 0)
            return "already-unmounted";
        for (var i = 0; i < slots_.length; i++) {
            slots_[i].widget.destroy();
            slots_[i].bar.destroy();
        }
        unmounts = unmounts + 1;
        slots_ = [];
        // watchedTimers is left alone on purpose: whether those objects
        // outlive the instance that declared them is the thing being observed.
        return "unmounted";
    }

    // Every live widget of the module is every other one's peer, which is what
    // the bar host does for the instances in its own registry.
    function linkPeers() {
        var all = [];
        for (var i = 0; i < slots_.length; i++)
            all.push(slots_[i].widget);
        for (var j = 0; j < slots_.length; j++)
            slots_[j].bar.peers = all;
    }

    // ------------------------------------------------------- child lookup
    //
    // The widget exposes no handles for a test's benefit, so its children are
    // identified by what they are rather than by an id: a Timer has both
    // `interval` and `repeat`, a reader has `kind` and `command`, the pill has
    // `triggerPress`, the panel has `fittedContentWidth`.

    function childWhere(widget, test_) {
        var kids = widget.data;
        for (var i = 0; i < kids.length; i++) {
            var o = kids[i];
            if (o !== null && test_(o))
                return o;
        }
        return null;
    }

    function pillOf(widget) {
        return childWhere(widget, function (o) {
            return typeof o.triggerPress === "function";
        });
    }

    function panelOf(widget) {
        return childWhere(widget, function (o) {
            return typeof o.fittedContentWidth === "function";
        });
    }

    function timersOf(widget) {
        var found = ({});
        var kids = widget.data;
        for (var i = 0; i < kids.length; i++) {
            var o = kids[i];
            if (o === null || o.interval === undefined || o.repeat === undefined)
                continue;
            var role = o.interval === 30000 ? "poll"
                : o.interval === 400 ? "settle"
                : o.interval === 12000 ? "popupTick"
                : "unknown:" + o.interval;
            found[role] = o;
        }
        return found;
    }

    function timerRolesOf(widget) {
        var roles = [];
        var t = timersOf(widget);
        for (var role in t)
            roles.push(role);
        roles.sort();
        return roles;
    }

    // Stop every timer the widget declared, and keep a reference to each so
    // that "did unmounting clean up after itself" is a question the snapshot
    // answers. Called after every command, so the same timer comes past again
    // and again; it is only kept once, or a single leaked timer would be
    // reported as however many commands the trial happened to run.
    function stopTimers() {
        for (var i = 0; i < slots_.length; i++) {
            var t = timersOf(slots_[i].widget);
            for (var role in t) {
                t[role].running = false;
                var seen = false;
                for (var j = 0; j < watchedTimers.length; j++)
                    if (watchedTimers[j] === t[role])
                        seen = true;
                if (!seen) {
                    var w = watchedTimers;
                    w.push(t[role]);
                    watchedTimers = w;
                }
            }
        }
    }

    // A live Timer always has a numeric `interval`. An element of a JS array
    // does not go null when the object behind it is destroyed; its properties
    // read undefined instead, so that is the test.
    function timerAlive(t) {
        return t !== null && t !== undefined && typeof t.interval === "number";
    }

    function orphanedTimers() {
        if (slots_.length > 0)
            return 0;
        var n = 0;
        for (var i = 0; i < watchedTimers.length; i++)
            if (timerAlive(watchedTimers[i]))
                n = n + 1;
        return n;
    }

    function orphanedRunningTimers() {
        if (slots_.length > 0)
            return 0;
        var n = 0;
        for (var i = 0; i < watchedTimers.length; i++) {
            var t = watchedTimers[i];
            if (timerAlive(t) && t.running === true)
                n = n + 1;
        }
        return n;
    }

    // ------------------------------------------------------------- the fakes

    function fire(index, role) {
        if (index < 0 || index >= slots_.length)
            return "no-such-widget";
        var t = timersOf(slots_[index].widget)[role];
        if (t === undefined)
            return "no-timer:" + role;
        t.triggered();
        return "fired";
    }

    function press(index, button) {
        if (index < 0 || index >= slots_.length)
            return "no-such-widget";
        var pill = pillOf(slots_[index].widget);
        if (!pill)
            return "no-pill";
        pill.triggerPress(button);
        return "pressed";
    }

    // Raise one of PanelKeyCatcher's signals on an instance, as a key press on
    // the focused panel would.
    function key(index, name, dx) {
        if (index < 0 || index >= slots_.length)
            return "no-such-widget";
        var panel = panelOf(slots_[index].widget);
        if (!panel)
            return "no-panel";
        var catcher = null;
        var kids = panel.data;
        for (var i = 0; i < kids.length; i++) {
            // The content holder; the catcher is the child the widget put in it.
            var holder = kids[i];
            if (holder === null || holder.children === undefined)
                continue;
            for (var j = 0; j < holder.children.length; j++) {
                var c = holder.children[j];
                if (c !== null && c.closeRequested !== undefined)
                    catcher = c;
            }
        }
        if (!catcher)
            return "no-key-catcher";
        if (name === "close")
            catcher.closeRequested();
        else if (name === "move")
            catcher.moveRequested(dx | 0, 0);
        else if (name === "activate")
            catcher.activateRequested(0);
        else if (name === "today")
            catcher.textKey("t", 0);
        else
            return "no-such-key:" + name;
        return "keyed";
    }

    // Finish the oldest running reader of a kind, across every mounted widget.
    // Kinds are the widget's own argv[3] labels, so this also pins down that it
    // spawns what it says it does.
    function settle(kind, code, out) {
        for (var i = 0; i < Bus.procs.length; i++) {
            var p = Bus.procs[i];
            if (p.running && p.kind === kind)
                return p.finish(code, out === undefined ? "" : out, "") ? "exited" : "not-running";
        }
        return "no-such-running-process";
    }

    function settleAll(kind, code, out) {
        var n = 0;
        for (;;) {
            if (settle(kind, code, out) !== "exited")
                break;
            n = n + 1;
            if (n > 64)
                break;
        }
        return "exited:" + n;
    }

    function ipc(name, arg) {
        if (Bus.ipcs.length === 0 || slots_.length === 0)
            return "no-ipc";
        // A call reaches exactly one instance; that instance relays it.
        var h = Bus.ipcs[0];
        if (typeof h[name] !== "function")
            return "no-such-ipc:" + name;
        var r = h[name](arg === undefined ? "" : String(arg));
        return r === undefined ? "called" : String(r);
    }

    function applyConfig(json) {
        config = JSON.parse(String(json));
        // The bar host re-derives each slot's settings from the new layout.
        var settings = currentSettings();
        for (var i = 0; i < slots_.length; i++)
            slots_[i].widget.settings = settings;
        return "config-applied";
    }

    function setScreen(w, h) {
        for (var i = 0; i < slots_.length; i++) {
            var panel = panelOf(slots_[i].widget);
            if (panel) {
                panel.screenW = w;
                panel.screenH = h;
            }
        }
        return "screen-set";
    }

    function setVertical(value) {
        for (var i = 0; i < slots_.length; i++)
            slots_[i].bar.vertical = value === true;
        return "layout-set";
    }

    // ------------------------------------------------------------- snapshot

    function copyStrings(list) {
        var out = [];
        for (var i = 0; i < list.length; i++)
            out.push(String(list[i]));
        return out;
    }

    function runningKinds() {
        var out = [];
        for (var i = 0; i < Bus.procs.length; i++)
            if (Bus.procs[i].running)
                out.push(String(Bus.procs[i].kind));
        out.sort();
        return out;
    }

    function spawnCounts() {
        var out = ({});
        for (var i = 0; i < Bus.spawns.length; i++) {
            var k = String(Bus.spawns[i].kind);
            out[k] = (out[k] === undefined ? 0 : out[k]) + 1;
        }
        return out;
    }

    // Every day key the readers were pointed at, so the test can check that a
    // reader is never aimed outside the history window or at a non-date.
    function readKeys() {
        var out = [];
        for (var i = 0; i < Bus.spawns.length; i++) {
            var s = Bus.spawns[i];
            var k = String(s.kind);
            if (k === "wellbeing-today" || k === "wellbeing-day")
                out.push(String(s.argv[s.argv.length - 1]));
            else if (k === "wellbeing-history")
                for (var j = 5; j < s.argv.length; j++)
                    out.push(String(s.argv[j]));
        }
        return out;
    }

    // The day keys each history read was handed ($2.., argv[5..]), with the
    // fake clock at the moment it was spawned, in spawn order.
    function historyReads() {
        var out = [];
        for (var i = 0; i < Bus.spawns.length; i++) {
            var s = Bus.spawns[i];
            if (String(s.kind) !== "wellbeing-history")
                continue;
            out.push({
                at: Number(s.at),
                keys: copyStrings(s.argv.slice(5))
            });
        }
        return out;
    }

    // The state dir every reader was given. A reader pointed anywhere else is
    // a reader that could read a file the plugin does not own.
    function readDirs() {
        var seen = ({});
        var out = [];
        for (var i = 0; i < Bus.spawns.length; i++) {
            var s = Bus.spawns[i];
            var k = String(s.kind);
            if (k !== "wellbeing-today" && k !== "wellbeing-day" && k !== "wellbeing-history")
                continue;
            // Every reader takes the dir as $1, which is argv[4] after
            // ["bash", "-c", script, $0].
            var dir = String(s.argv[4]);
            if (!seen[dir]) {
                seen[dir] = true;
                out.push(dir);
            }
        }
        return out;
    }

    function widgetSnapshot(slot) {
        var w = slot.widget;
        var pill = pillOf(w);
        var panel = panelOf(w);
        var today = w.todayData;
        return {
            // Settings, as the widget resolved them.
            showLabel: w.showLabel === true,
            goalMinutes: w.goalMinutes | 0,
            historyDays: w.historyDays | 0,
            vertical: w.vertical === true,

            // The glyph the widget declares for the bar, so the test can check
            // how the label is composed without hardcoding a private-use
            // codepoint of its own.
            barGlyph: String(w.barGlyph),
            stateDir: String(w.stateDir),

            // What the bar is actually showing.
            pillText: pill ? String(pill.text) : "",
            pillActive: pill ? pill.active === true : false,
            pillHasContent: pill ? pill.hasVisualContent === true : false,
            pillTooltip: pill ? String(pill.tooltipText) : "",
            implicitWidth: Math.round(w.implicitWidth),

            // What it is showing it from.
            todayKey: String(w.todayKey),
            todayTotal: w.todayTotal | 0,
            overGoal: w.overGoal === true,
            todayDataIsNull: today === null || today === undefined,
            todayDataKey: today && today.date !== undefined ? String(today.date) : "",
            appRows: w.appRows().length,

            // The popup.
            popupOpen: w.popupOpen === true,
            panelOpen: panel ? panel.open === true : false,
            panelContentWidth: panel ? panel.contentWidth | 0 : 0,
            panelContentHeight: panel ? panel.contentHeight | 0 : 0,
            selectedKey: String(w.selectedKey),

            timerRoles: timerRolesOf(w)
        };
    }

    function snapshot() {
        var widgets = [];
        for (var i = 0; i < slots_.length; i++)
            widgets.push(widgetSnapshot(slots_[i]));
        return {
            mounted: slots_.length,
            mounts: mounts,
            unmounts: unmounts,
            section: currentSection(),
            onBar: currentSection() !== "",
            settingsKeys: sortedKeys(currentSettings()),
            widgets: widgets,
            ipcHandlers: Bus.ipcs.length,
            clocks: Bus.clocks.length,
            orphanedTimers: orphanedTimers(),
            orphanedRunningTimers: orphanedRunningTimers(),
            spawns: spawnCounts(),
            running: runningKinds(),
            readKeys: readKeys(),
            historyReads: historyReads(),
            readDirs: readDirs(),
            // The widget is a pure reader: these must stay at zero for its
            // whole life, whatever the config says.
            fileWrites: Bus.fileWrites.length,
            fileReads: Bus.fileReads.length,
            detached: Quickshell.detached.length,
            flushCalls: shellStub ? shellStub.flushCalls | 0 : 0,
            // Whether bar.shell.serviceFor() finds the tracking service, which
            // is what the widget sees when Service.qml failed to start.
            serviceLoaded: shellStub ? shellStub.serviceLoaded === true : false,
            busNow: Bus.now
        };
    }

    function sortedKeys(obj) {
        var out = [];
        for (var k in obj)
            out.push(String(k));
        out.sort();
        return out;
    }

    // ------------------------------------------------------------- commands

    function run(cmd) {
        var op = String(cmd.op);
        if (op === "mount")
            return mount(cmd.count === undefined ? 1 : cmd.count | 0);
        if (op === "unmount")
            return unmount();
        if (op === "settle")
            return settle(String(cmd.kind), cmd.code | 0, cmd.out);
        if (op === "settleAll")
            return settleAll(String(cmd.kind), cmd.code | 0, cmd.out);
        if (op === "fire")
            return fire(cmd.index | 0, String(cmd.role));
        if (op === "press")
            return press(cmd.index | 0, cmd.button | 0);
        if (op === "key")
            return key(cmd.index | 0, String(cmd.name), cmd.dx | 0);
        if (op === "ipc")
            return ipc(String(cmd.name), cmd.arg);
        if (op === "config")
            return applyConfig(cmd.json);
        if (op === "screen")
            return setScreen(cmd.width | 0, cmd.height | 0);
        if (op === "vertical")
            return setVertical(cmd.value === true);
        if (op === "service") {
            if (!shellStub)
                return "no-shell";
            shellStub.serviceLoaded = cmd.value === true;
            return "service-set";
        }
        if (op === "tick") {
            Bus.now = Bus.now + (cmd.seconds | 0) * 1000;
            return "ticked";
        }
        if (op === "observe")
            return "observed";
        return "unknown-op:" + op;
    }

    // ------------------------------------------------------------- transport

    function post(body, next) {
        var x = new XMLHttpRequest();
        x.onreadystatechange = function () {
            if (x.readyState === XMLHttpRequest.DONE)
                next();
        };
        x.open("POST", baseUrl + "/result");
        x.setRequestHeader("Content-Type", "application/json");
        x.send(JSON.stringify(body));
    }

    function poll() {
        var x = new XMLHttpRequest();
        x.onreadystatechange = function () {
            if (x.readyState !== XMLHttpRequest.DONE)
                return;
            if (x.status === 204) {
                poll();
                return;
            }
            if (x.status !== 200) {
                Qt.exit(3);
                return;
            }
            var cmd = JSON.parse(x.responseText);
            if (String(cmd.op) === "quit") {
                post({ id: cmd.id, ok: true, reply: "bye" }, function () { Qt.exit(0); });
                return;
            }
            var reply;
            var failure = "";
            try {
                reply = harness.run(cmd);
                // A command may have started a new reader or timer; keep the
                // widget quiet so nothing fires except by command.
                stopTimers();
            } catch (e) {
                failure = String(e);
            }
            post(failure
                ? { id: cmd.id, ok: false, error: failure }
                : { id: cmd.id, ok: true, reply: reply, snap: snapshot() }, poll);
        };
        x.open("GET", baseUrl + "/next");
        x.send();
    }

    Component.onCompleted: {
        var args = Qt.application.arguments;
        baseUrl = String(args[args.length - 1]);

        // Nothing in the plugin may read real time or real randomness: the day
        // key and every elapsed-time calculation come from here instead.
        Date.now = function () { return Bus.now; };
        Math.random = function () { return 0.5; };

        Quickshell.envMap = {
            HOME: "/nonexistent/tear-wellbeing/home",
            XDG_STATE_HOME: "/nonexistent/tear-wellbeing/state",
            XDG_RUNTIME_DIR: "/nonexistent/tear-wellbeing/run",
            OMARCHY_PATH: "/nonexistent/tear-wellbeing/omarchy"
        };

        widgetComponent = Qt.createComponent(Qt.resolvedUrl("../../BarWidget.qml"), Component.PreferSynchronous);
        if (widgetComponent.status === Component.Error) {
            console.log("harness: cannot load BarWidget.qml: " + widgetComponent.errorString());
            Qt.exit(2);
            return;
        }
        poll();
    }
}
