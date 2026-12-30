pragma Singleton
import QtQuick

// The seam between the faked shell host and the test driver. Every fake
// registers itself here on construction, so the driver can reach the exact
// Process / FileView / IdleMonitor the real Service.qml created, without the
// Service exposing anything for the test's benefit.
QtObject {
    id: bus

    // Fake wall clock, in epoch ms. The harness points Date.now() at this, so
    // nothing in the plugin can read real time.
    property double now: 0

    // Live fakes, in construction order.
    property var procs: []
    property var files: []
    property var idles: []
    property var clocks: []
    property var ipcs: []

    // Everything the plugin did to the outside world, appended in order.
    // `kind` for a process is its argv[3] ($0), which is how the plugin labels
    // each of its own commands.
    property var spawns: []        // { seq, kind, argv, at, stdin: [], stdinOpen, stdinClosed, dropped }
    property int droppedWrites: 0  // writes to a process that was not running
    property var fileWrites: []    // { seq, path, bytes }
    property var fileReads: []     // { seq, path }
    property int seq: 0

    function nextSeq() {
        seq = seq + 1;
        return seq;
    }

    function register(what, obj) {
        var next = bus[what];
        next.push(obj);
        bus[what] = next;
    }

    // The shell's registries drop a handler when the object behind it is
    // destroyed. The fakes have to do the same, or a count of what is
    // registered would only ever grow and could not answer whether tearing an
    // instance down cleaned up after itself.
    function unregister(what, obj) {
        var next = [];
        var list = bus[what];
        for (var i = 0; i < list.length; i++)
            if (list[i] !== obj)
                next.push(list[i]);
        bus[what] = next;
    }

    function note(list, entry) {
        var next = bus[list];
        next.push(entry);
        bus[list] = next;
    }

    // Dropped when the driver tears an instance down, so a fresh trial starts
    // from nothing.
    function reset() {
        now = 0;
        procs = [];
        files = [];
        idles = [];
        clocks = [];
        ipcs = [];
        spawns = [];
        fileWrites = [];
        fileReads = [];
        droppedWrites = 0;
        seq = 0;
    }
}
