import QtQuick
import ShellTest

// Never touches the filesystem. Pointing it at a path opens a read the driver
// must answer (`deliver` / `fail`), so "today's file came back late, or not at
// all" is a step in the sequence rather than a timing accident. Writes are
// recorded, which is how the test sees that nothing was written through an
// unverified path.
QtObject {
    id: view

    property string path: ""
    property bool watchChanges: false
    property bool printErrors: true
    property bool blockWrites: false
    property bool atomicWrites: false

    // -1 when no read is outstanding.
    property int pendingSeq: -1
    property string pendingPath: ""
    property string content: ""
    property bool loadedOnce: false

    signal loaded()
    signal loadFailed()

    function text() {
        return content;
    }

    function setText(s) {
        Bus.note("fileWrites", { seq: Bus.nextSeq(), path: view.path, bytes: String(s).length, text: String(s) });
    }

    function waitForJob() {}

    // Driver side.
    function deliver(body) {
        if (pendingSeq < 0)
            return false;
        content = String(body);
        pendingSeq = -1;
        loadedOnce = true;
        view.loaded();
        return true;
    }

    function fail() {
        if (pendingSeq < 0)
            return false;
        content = "";
        pendingSeq = -1;
        view.loadFailed();
        return true;
    }

    onPathChanged: {
        // Only a reader opens a read. The plugin keeps one write-only view (the
        // shutdown payload, `blockWrites: true`) whose path is set purely to
        // say where setText should land — treating that as an outstanding read
        // would both invent a read that never happens and swallow the answer
        // meant for today's file.
        if (blockWrites) {
            pendingPath = path;
            return;
        }
        if (path === "") {
            pendingSeq = -1;
            pendingPath = "";
            return;
        }
        pendingSeq = Bus.nextSeq();
        pendingPath = path;
        Bus.note("fileReads", { seq: pendingSeq, path: path });
    }

    Component.onCompleted: Bus.register("files", view)
}
