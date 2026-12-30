pragma Singleton
import QtQuick

// Stand-in for the shell's `Quickshell` singleton. The environment is whatever
// the harness put in `envMap`, and `execDetached` is recorded instead of run —
// a test must never spawn the real writer at a real state dir.
QtObject {
    id: qs
    property var envMap: ({})
    property var detached: []

    function env(name) {
        var v = envMap[name];
        return v === undefined || v === null ? "" : String(v);
    }

    function execDetached(args) {
        var copy = [];
        for (var i = 0; i < args.length; i++)
            copy.push(String(args[i]));
        var next = detached;
        next.push(copy);
        detached = next;
    }

    function reset() {
        detached = [];
    }
}
