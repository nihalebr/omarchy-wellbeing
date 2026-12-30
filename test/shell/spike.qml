import QtQuick
import ShellTest

QtObject {
    id: spike
    property var svc: null
    Component.onCompleted: {
        Date.now = function () { return Bus.now; };
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        var c = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"));
        if (c.status === Component.Error) {
            console.log("SPIKE-ERROR " + c.errorString());
            Qt.exit(1);
            return;
        }
        svc = c.createObject(null, {
            shell: { shellConfig: { bar: { layout: { right: [{ id: "nihalebr.wellbeing", sampleSeconds: 7 }] } } } },
            manifest: { id: "nihalebr.wellbeing", barWidget: { defaults: { sampleSeconds: 5, idleTimeoutSeconds: 180, historyDays: 14 } } }
        });
        if (!svc) {
            console.log("SPIKE-ERROR createObject returned null");
            Qt.exit(1);
            return;
        }
        console.log("SPIKE-OK ready=" + svc.ready + " sampleSeconds=" + svc.sampleSeconds
            + " todayKey=" + svc.todayKey + " stateDir=" + svc.stateDir
            + " spawns=" + JSON.stringify(Bus.spawns.map(function (s) { return s.kind; }))
            + " procs=" + Bus.procs.length + " files=" + Bus.files.length
            + " idles=" + Bus.idles.length + " clocks=" + Bus.clocks.length + " ipcs=" + Bus.ipcs.length);
        Qt.exit(0);
    }
}
