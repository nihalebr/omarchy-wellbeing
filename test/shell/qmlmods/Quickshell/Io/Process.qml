import QtQuick
import ShellTest

// Records a spawn instead of performing one, and stays running until the driver
// decides how (and whether) it exits. That is what makes a slow, failing or
// out-of-order command something a test chooses rather than something it waits
// for.
QtObject {
    id: proc

    property var command: []
    property bool running: false
    property bool stdinEnabled: false
    property var stdout: null
    property var stderr: null

    // Set when `running` goes true, so the driver can address this spawn.
    property int spawnSeq: -1
    property string kind: ""
    property var stdinLines: []

    signal exited(int exitCode)
    signal started()

    function spawnEntry() {
        for (var i = 0; i < Bus.spawns.length; i++)
            if (Bus.spawns[i].seq === spawnSeq)
                return Bus.spawns[i];
        return null;
    }

    // Like the real Process, a write only reaches the child while it is
    // running with stdin open. Anything else is lost, and counted, so a test
    // can tell a dropped record from one that was never sent.
    function write(data) {
        var sp = running ? spawnEntry() : null;
        if (!sp || !stdinEnabled || sp.stdinClosed) {
            if (sp)
                sp.dropped = sp.dropped + 1;
            else
                Bus.droppedWrites = Bus.droppedWrites + 1;
            return;
        }
        var next = stdinLines;
        next.push(String(data));
        stdinLines = next;
        sp.stdin.push(String(data));
    }

    // Turning stdin off while the child runs closes the pipe, which is the
    // child's EOF. It stays closed for the rest of that spawn.
    onStdinEnabledChanged: {
        if (stdinEnabled || !running)
            return;
        var sp = spawnEntry();
        if (sp)
            sp.stdinClosed = true;
    }

    // Called by the driver: finish the stream collectors, then exit.
    function finish(exitCode, out, err) {
        if (!running)
            return false;
        for (var k = 0; k < Bus.spawns.length; k++) {
            if (Bus.spawns[k].seq === spawnSeq) {
                Bus.spawns[k].exit = exitCode;
                break;
            }
        }
        if (stdout) {
            stdout.text = out === undefined ? "" : String(out);
            stdout.streamFinished();
        }
        if (stderr) {
            stderr.text = err === undefined ? "" : String(err);
            stderr.streamFinished();
        }
        running = false;
        spawnSeq = -1;
        stdinLines = [];
        proc.exited(exitCode);
        return true;
    }

    onRunningChanged: {
        if (!running)
            return;
        var argv = [];
        for (var i = 0; i < command.length; i++)
            argv.push(String(command[i]));
        // The plugin names every command it runs in argv[3] ($0).
        kind = argv.length > 3 ? argv[3] : "";
        spawnSeq = Bus.nextSeq();
        stdinLines = [];
        // `at` is the fake clock at spawn, so a test can tell which day the
        // command was built for even after the clock has moved on.
        Bus.note("spawns", { seq: spawnSeq, kind: kind, argv: argv, at: Bus.now, stdin: [], stdinOpen: stdinEnabled, stdinClosed: false, dropped: 0, exit: null });
        proc.started();
    }

    Component.onCompleted: Bus.register("procs", proc)
}
