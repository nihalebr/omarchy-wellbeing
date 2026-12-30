import QtQuick
import ShellTest
import Quickshell

QtObject {
    property var svc: null
    property var comp: null
    Component.onCompleted: {
        Date.now = function () { return Bus.now; };
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        Quickshell.envMap = { HOME: "/tmp/h", XDG_STATE_HOME: "/tmp/s", XDG_RUNTIME_DIR: "/tmp/r" };
        comp = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"), Component.PreferSynchronous);
        console.log("A status=" + comp.status + " err=" + comp.errorString());
        svc = comp.beginCreate(null);
        console.log("B svc=" + svc);
        svc.shell = { shellConfig: JSON.parse('{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":7,"historyDays":30}]}}}') };
        console.log("C shell set");
        svc.manifest = JSON.parse('{"id":"nihalebr.wellbeing","barWidget":{"defaults":{"sampleSeconds":5,"idleTimeoutSeconds":180,"historyDays":14}}}');
        console.log("D manifest set, widgetEntry=" + JSON.stringify(svc.widgetEntry) + " sampleSeconds=" + svc.sampleSeconds);
        comp.completeCreate();
        console.log("E completed, historyDays=" + svc.historyDays + " maint=" + JSON.stringify(Bus.spawns.length ? Bus.spawns[0].argv.slice(3) : []));
        Qt.exit(0);
    }
}
