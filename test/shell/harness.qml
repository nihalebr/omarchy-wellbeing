import QtQuick
import ShellTest
import Quickshell
import Quickshell.Wayland

// The faked Omarchy shell host. It loads the real Service.qml — nothing in the
// plugin is re-implemented or patched here — and stands in for everything the
// shell normally provides around it: the injected `shell` / `manifest` objects,
// the environment, the Wayland focus and idle sources, the clock, and every
// process, file read and file write the plugin asks for.
//
// The point is that none of those complete on their own. A spawned command
// stays running until the driver says it exited and with what code; a day-file
// read stays outstanding until the driver answers it; the clock only moves when
// the driver moves it; and the plugin's own timers are stopped the moment the
// instance exists, so a tick happens when the driver ticks and never otherwise.
// That is what lets tear replay a sequence exactly.
//
// Commands arrive over HTTP from host.ts (the tear host) and are answered with
// the command's reply plus a snapshot of the instance at rest.
QtObject {
    id: harness

    property string baseUrl: ""
    property var serviceComponent: null
    property var svc: null
    property var shellStub: null

    // Timers belonging to the live instance, by role. The plugin's wiring is
    // checked against this on every enable, so a change to its timers shows up
    // as a harness failure rather than as a test that quietly stopped driving
    // part of the plugin.
    property var timers: ({})
    property int timerCount: 0

    // The same timer objects, kept by reference past the instance's death, so
    // that "did disabling clean up after itself" is a question the snapshot
    // answers rather than one the harness asserts. Cleared on the next enable.
    //
    // Liveness is read off a property, not off `=== null`. A var property
    // holding a QObject directly does go null when that object is destroyed,
    // but one holding a JS array of them does not: the element stays a
    // non-null object whose every property reads undefined. A live Timer
    // always has a numeric `interval`, so that is the test.
    property var watchedTimers: []

    property int instances: 0
    property int destructions: 0

    // Bus entries already accounted for, so each command only looks at what it
    // itself caused.
    property int spawnCursor: 0
    property int readCursor: 0
    property int writeCursor: 0
    property int detachedCursor: 0

    // Times the plugin reached for the state dir — a writer, a detached
    // command, or a bare read — while the dir had not been verified. Counted
    // per command against the instance's own dirReady, so a disable/enable
    // cycle starts the count again rather than inheriting the last instance's.
    property int touchesBeforeReady: 0

    // The instance's last known dirReady, so a touch made while it was being
    // destroyed is still attributed to the gate state it was destroyed in.
    property bool lastDirReady: false


    readonly property string manifestJson: '{"id":"nihalebr.wellbeing","barWidget":{"defaults":{"sampleSeconds":5,"idleTimeoutSeconds":180,"showLabel":"Off","dailyGoalMinutes":0,"historyDays":14}}}'

    // A plain, valid bar layout with the plugin in the right-hand section.
    function defaultConfigJson() {
        return '{"bar":{"layout":{"left":[],"center":[],"right":[{"id":"nihalebr.wellbeing"}]}}}';
    }

    // ------------------------------------------------------------- lifecycle

    function enable() {
        if (svc)
            return "already-enabled";
        Bus.reset();
        Quickshell.reset();
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        spawnCursor = 0;
        readCursor = 0;
        writeCursor = 0;
        detachedCursor = 0;

        watchedTimers = [];
        shellStub = Qt.createQmlObject('import ShellTest; ShellStub {}', harness);
        // Parsed in this engine so the layout sections are real JS arrays, as
        // they are when the shell parses shell.json.
        shellStub.shellConfig = JSON.parse(defaultConfigJson());

        svc = serviceComponent.createObject(null, {
            shell: shellStub,
            manifest: JSON.parse(manifestJson)
        });
        if (!svc)
            return "create-failed";
        instances = instances + 1;
        captureTimers();
        return "enabled";
    }

    function disable() {
        if (!svc)
            return "already-disabled";
        // Component.onDestruction runs sample() + flushDetached(), so the
        // shutdown payload is written here. Count it before the Bus is cleared.
        lastDirReady = svc.dirReady;
        svc.destroy();
        destructions = destructions + 1;
        svc = null;
        timers = ({});
        timerCount = 0;
        // watchedTimers is deliberately left alone: whether those objects are
        // still there is the thing being observed. destroy() takes effect when
        // control returns to the event loop, which happens while this reply is
        // in flight, so the snapshot of the next command is the one that
        // reports truthfully.
        return "disabled";
    }

    // The plugin's own timers, stopped so that nothing advances except by a
    // command. Classified by interval: the plugin declares exactly these four.
    function captureTimers() {
        var found = ({});
        var n = 0;
        var kids = svc.data;
        for (var i = 0; i < kids.length; i++) {
            var o = kids[i];
            // A Timer, and nothing else the plugin declares, has both.
            if (o === null || o.interval === undefined || o.repeat === undefined)
                continue;
            n = n + 1;
            var role = o.interval === 15000 ? "flush"
                : o.interval === 4000 ? "readyFallback"
                : o.interval === 1500 ? "webAppScan"
                : "sample";
            o.running = false;
            found[role] = o;
            var w = watchedTimers;
            w.push(o);
            watchedTimers = w;
        }
        timers = found;
        timerCount = n;
    }

    function fire(role) {
        var t = timers[role];
        if (t === undefined)
            return "no-timer:" + role;
        t.triggered();
        return "fired";
    }

    // ------------------------------------------------------------- the fakes

    function topFocus(appId, title) {
        ToplevelManager.focus(appId, title);
        return "focused";
    }

    // Finish the oldest running process of a kind, as the shell's process
    // runner would when the command exits. Kinds are the plugin's own argv[3]
    // labels, so this also pins down that it spawns what it says it does.
    function settle(kind, code, out) {
        for (var i = 0; i < Bus.procs.length; i++) {
            var p = Bus.procs[i];
            if (p.running && p.kind === kind)
                return p.finish(code, out === undefined ? "" : out, "") ? "exited" : "not-running";
        }
        return "no-such-running-process";
    }

    // Answer the outstanding day-file read: either with a body, or as a failure
    // (no file yet, unreadable file).
    function answerRead(ok, body) {
        for (var i = 0; i < Bus.files.length; i++) {
            var f = Bus.files[i];
            if (f.pendingSeq >= 0)
                return (ok ? f.deliver(body === undefined ? "" : body) : f.fail()) ? "answered" : "no-pending-read";
        }
        return "no-pending-read";
    }

    // ------------------------------------------------------------- snapshot

    function pendingReadPath() {
        for (var i = 0; i < Bus.files.length; i++)
            if (Bus.files[i].pendingSeq >= 0)
                return String(Bus.files[i].pendingPath);
        return "";
    }

    function copyStrings(list) {
        var out = [];
        for (var i = 0; i < list.length; i++)
            out.push(String(list[i]));
        out.sort();
        return out;
    }

    function sortedKeys(obj) {
        var out = [];
        for (var k in obj)
            out.push(String(k));
        out.sort();
        return out;
    }

    function countKinds(list, field) {
        var out = ({ "wellbeing-maint": 0, "wellbeing-replay": 0, "wellbeing-write": 0, "wellbeing-webapp-scan": 0, "wellbeing-reset": 0, other: 0 });
        for (var i = 0; i < list.length; i++) {
            var k = field === "argv" ? (list[i].length > 3 ? String(list[i][3]) : "") : String(list[i].kind);
            if (out[k] === undefined)
                out.other = out.other + 1;
            else
                out[k] = out[k] + 1;
        }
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

    // Attribute whatever this command caused to the instance's current
    // dirReady. The plugin only ever sets dirReady true, so a touch seen while
    // it is still false is a touch that happened before the dir was verified.
    //
    // Counted here: reading a day file, writing one, and the detached command
    // that drains a shutdown payload into the dir. All three reach day data
    // through a path the sweep has not checked, which is what the sweep is
    // for.
    //
    // Not counted: the detached reset command. It carries its own guards, so
    // the sweep's verdict adds nothing to it. It re-validates the day key
    // against the same date pattern, refuses a dir that is a symlink or that
    // this user does not own, and deletes only regular files. Two separate
    // assertions in the test cover what it does instead of this one.

    function accountTouches() {
        if (svc)
            lastDirReady = svc.dirReady;
        var ready = lastDirReady;
        var newWrites = Bus.fileWrites.length - writeCursor;
        var newReads = Bus.fileReads.length - readCursor;
        var newDetached = 0;
        for (var d = detachedCursor; d < Quickshell.detached.length; d++)
            if (Quickshell.detached[d].length > 3 && String(Quickshell.detached[d][3]) === "wellbeing-write")
                newDetached = newDetached + 1;
        var newWriteSpawns = 0;
        for (var i = spawnCursor; i < Bus.spawns.length; i++)
            if (Bus.spawns[i].kind === "wellbeing-write")
                newWriteSpawns = newWriteSpawns + 1;
        if (!ready)
            touchesBeforeReady = touchesBeforeReady + newWrites + newReads + newDetached + newWriteSpawns;
        spawnCursor = Bus.spawns.length;
        readCursor = Bus.fileReads.length;
        writeCursor = Bus.fileWrites.length;
        detachedCursor = Quickshell.detached.length;
    }

    function timerAlive(t) {
        return t !== null && t !== undefined && t.interval !== undefined;
    }

    // Timers declared by an instance that is gone. A QML parent destroys its
    // children, so this is 0 unless the plugin parented one somewhere else.
    function orphanedTimers() {
        if (svc)
            return 0;
        var n = 0;
        for (var i = 0; i < watchedTimers.length; i++)
            if (timerAlive(watchedTimers[i]))
                n = n + 1;
        return n;
    }

    // Worse than merely leaked: still armed, so it would fire into a service
    // that no longer exists.
    function orphanedRunningTimers() {
        if (svc)
            return 0;
        var n = 0;
        for (var i = 0; i < watchedTimers.length; i++) {
            var t = watchedTimers[i];
            if (timerAlive(t) && t.running === true)
                n = n + 1;
        }
        return n;
    }

    // The day key each `wellbeing-reset` command was handed. The plugin
    // validates the IPC argument before building this command, so whatever
    // reaches argv here is what that validation let through.
    function detachedResetKeys() {
        var out = [];
        for (var i = 0; i < Quickshell.detached.length; i++) {
            var argv = Quickshell.detached[i];
            if (argv.length > 5 && String(argv[3]) === "wellbeing-reset")
                out.push(String(argv[5]));
        }
        return out;
    }

    function isRunning(kind) {
        for (var i = 0; i < Bus.procs.length; i++)
            if (Bus.procs[i].running && Bus.procs[i].kind === kind)
                return true;
        return false;
    }

    // A shutdown payload is the only file the plugin writes itself; it lands in
    // the runtime dir on Component.onDestruction.
    function countShutdownPayloads() {
        var n = 0;
        for (var i = 0; i < Bus.fileWrites.length; i++)
            if (String(Bus.fileWrites[i].path).indexOf("wellbeing-shutdown-") >= 0)
                n = n + 1;
        return n;
    }

    // ---------------------------------------------------------- write queue
    //
    // The plugin and its writer script agree on a protocol: argv carries the
    // number of records, and that many records follow on stdin, each a
    // "<key> <bytes>" line and then exactly <bytes> bytes of UTF-8: the JSON
    // and a newline. The plugin then closes stdin. The script reads that many
    // by byte count and fails on a short, overlong or unterminated record, so
    // a mismatch here is a write the real script would refuse — a second
    // dispatch onto an already running writer, a byte count that disagrees
    // with what the pipe carries, or a stdin left open so a short writer waits
    // instead of failing.

    // UTF-8 length of one UTF-16 string, counted here rather than by
    // Model.utf8Frame so the harness does not grade the plugin with its own
    // arithmetic. -1 for a lone surrogate: Qt's encoder drops one without a
    // trace, so a count that included it would not match the pipe.
    function utf8Bytes(text) {
        var n = 0;
        for (var i = 0; i < text.length; i++) {
            var c = text.charCodeAt(i);
            if (c >= 0xd800 && c <= 0xdbff) {
                var lo = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
                if (lo < 0xdc00 || lo > 0xdfff)
                    return -1;
                n = n + 4;
                i = i + 1;
            } else if (c >= 0xdc00 && c <= 0xdfff) {
                return -1;
            } else {
                n = n + (c < 0x80 ? 1 : (c < 0x800 ? 2 : 3));
            }
        }
        return n;
    }

    // The records one writer received, as [{ key, json }], or null if the
    // stream is not well framed.
    function frames(sp) {
        var text = sp.stdin.join("");
        var out = [];
        var pos = 0;
        while (pos < text.length) {
            var nl = text.indexOf("\n", pos);
            if (nl < 0)
                return null;
            var head = /^(\d{4}-\d{2}-\d{2}) (\d+)$/.exec(text.slice(pos, nl));
            if (!head)
                return null;
            var want = parseInt(head[2], 10);
            // Walk forward one character at a time until `want` bytes are
            // covered; a character that straddles the end is a bad count.
            var end = nl + 1;
            var got = 0;
            while (got < want && end < text.length) {
                var step = text.charCodeAt(end) >= 0xd800 && text.charCodeAt(end) <= 0xdbff ? 2 : 1;
                var w = utf8Bytes(text.substr(end, step));
                if (w < 0)
                    return null;
                got = got + w;
                end = end + step;
            }
            if (got !== want)
                return null;
            var body = text.slice(nl + 1, end);
            if (body.charAt(body.length - 1) !== "\n")
                return null;
            out.push({ key: head[1], json: body.slice(0, body.length - 1) });
            pos = end;
        }
        return out;
    }

    function writeMismatches() {
        var n = Bus.droppedWrites;
        for (var i = 0; i < Bus.spawns.length; i++) {
            var sp = Bus.spawns[i];
            if (sp.kind !== "wellbeing-write")
                continue;
            var declared = sp.argv.length > 5 ? parseInt(sp.argv[5], 10) : -1;
            var got = frames(sp);
            if (!sp.stdinOpen || !sp.stdinClosed || sp.dropped > 0 || got === null || got.length !== declared)
                n = n + 1;
        }
        return n;
    }

    // What the last writer that exited 0 actually put on disk for a day, read
    // back out of the records it streamed. Null when no write of that day has
    // succeeded.
    function persisted(key) {
        var total = null;
        for (var i = 0; i < Bus.spawns.length; i++) {
            var sp = Bus.spawns[i];
            if (sp.kind !== "wellbeing-write" || sp.exit !== 0)
                continue;
            var recs = frames(sp);
            if (recs === null) {
                total = -1; // unframed stream; the test will flag it
                continue;
            }
            for (var j = 0; j < recs.length; j++) {
                if (recs[j].key !== key)
                    continue;
                try {
                    total = JSON.parse(recs[j].json).totalSeconds;
                } catch (e) {
                    total = -1; // unparseable record; the test will flag it
                }
            }
        }
        return total;
    }

    // Seconds the plugin currently holds for each day it has touched, and what
    // the last successful write put on disk for each. A rollover leaves the day
    // that just ended in memory, so "is everything accounted for" has to be a
    // question about every day, not only today.
    function dayTotals() {
        var out = ({});
        if (!svc)
            return out;
        var days = svc.days;
        for (var k in days)
            out[String(k)] = days[k] && days[k].totalSeconds !== undefined ? days[k].totalSeconds : 0;
        return out;
    }

    function persistedDays() {
        var out = ({});
        if (!svc)
            return out;
        var days = svc.days;
        for (var k in days)
            out[String(k)] = persisted(String(k));
        return out;
    }

    function snapshot() {
        var s = svc;
        return {
            enabled: s !== null,
            instances: instances,
            destructions: destructions,
            timers: timerCount,
            // The roles the child walk actually found, so the test can pin
            // them rather than trust the count.
            timerRoles: Object.keys(timers).sort(),
            orphanedTimers: orphanedTimers(),
            orphanedRunningTimers: orphanedRunningTimers(),
            ready: s ? s.ready : false,
            todayLoaded: s ? s.todayLoaded : false,
            dirReady: s ? s.dirReady : false,
            dirRejected: s ? s.dirRejected : false,
            tracking: s ? s.tracking : false,
            idle: Bus.idles.length > 0 ? Bus.idles[0].isIdle : false,
            todayKey: s ? String(s.todayKey) : "",
            stateDir: s ? String(s.stateDir) : "",
            todayTotal: s ? s.todayTotalSeconds : 0,
            sampleSeconds: s ? s.sampleSeconds : 0,
            idleTimeoutSeconds: s ? s.idleTimeoutSeconds : 0,
            historyDays: s ? s.historyDays : 0,
            dirtyKeys: s ? sortedKeys(s.dirty) : [],
            trackedDays: s ? sortedKeys(s.days) : [],
            writeRunning: isRunning("wellbeing-write"),
            writeAgain: s ? s.writeAgain : false,
            writingKeys: s ? copyStrings(s.writingKeys) : [],
            lastWriteFailed: s ? s.lastWriteFailed : false,
            writeFailures: s ? s.writeFailures : 0,
            flushTicksToSkip: s ? s.flushTicksToSkip : 0,
            spawns: countKinds(Bus.spawns, "kind"),
            running: runningKinds(),
            detached: countKinds(Quickshell.detached, "argv"),
            detachedResetKeys: detachedResetKeys(),
            fileReads: Bus.fileReads.length,
            fileWrites: Bus.fileWrites.length,
            pendingRead: pendingReadPath(),
            shutdownPayloads: countShutdownPayloads(),
            touchesBeforeReady: touchesBeforeReady,
            writeMismatches: writeMismatches(),
            persistedToday: s ? persisted(String(s.todayKey)) : null,
            dayTotals: dayTotals(),
            persistedDays: persistedDays(),
            busNow: Bus.now,
            lastSampleAt: s ? s.lastSampleAt : 0
        };
    }

    // ------------------------------------------------------------- commands

    function run(cmd) {
        var op = String(cmd.op);
        if (op === "enable")
            return enable();
        if (op === "disable")
            return disable();
        if (op === "settle")
            return settle(String(cmd.kind), cmd.code | 0, cmd.out);
        if (op === "answer")
            return answerRead(cmd.ok === true, cmd.body);
        if (op === "fire")
            return fire(String(cmd.role));
        if (op === "tick") {
            Bus.now = Bus.now + (cmd.seconds | 0) * 1000;
            return "ticked";
        }
        if (op === "focus")
            return topFocus(String(cmd.appId), cmd.title === undefined ? "" : String(cmd.title));
        if (op === "idle") {
            if (Bus.idles.length === 0)
                return "no-idle-monitor";
            Bus.idles[0].isIdle = cmd.value === true;
            return "idle-set";
        }
        if (op === "config") {
            if (!shellStub)
                return "no-shell";
            shellStub.shellConfig = JSON.parse(String(cmd.json));
            return "config-applied";
        }
        if (op === "ipc") {
            if (Bus.ipcs.length === 0 || !svc)
                return "no-ipc";
            var h = Bus.ipcs[0];
            var name = String(cmd.name);
            if (typeof h[name] !== "function")
                return "no-such-ipc:" + name;
            return String(h[name](cmd.arg === undefined ? "" : String(cmd.arg)));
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
            } catch (e) {
                failure = String(e);
            }
            accountTouches();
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
        // key, every elapsed-time calculation and the shutdown payload's
        // filename all come from here instead. Patched on the engine's shared
        // intrinsics, before the plugin is loaded.
        Date.now = function () { return Bus.now; };
        Math.random = function () { return 0.5; };

        Quickshell.envMap = {
            // Deliberately not the real environment. The fakes never touch the
            // filesystem, and these paths make that obvious in any argv the
            // test prints.
            HOME: "/nonexistent/tear-wellbeing/home",
            XDG_STATE_HOME: "/nonexistent/tear-wellbeing/state",
            XDG_RUNTIME_DIR: "/nonexistent/tear-wellbeing/run",
            OMARCHY_PATH: "/nonexistent/tear-wellbeing/omarchy"
        };

        serviceComponent = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"), Component.PreferSynchronous);
        if (serviceComponent.status === Component.Error) {
            console.log("harness: cannot load Service.qml: " + serviceComponent.errorString());
            Qt.exit(2);
            return;
        }
        poll();
    }
}
