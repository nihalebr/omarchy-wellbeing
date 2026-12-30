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
        comp = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"));
        svc = comp.beginCreate(null);
        // JSON.parse inside this engine, exactly as the shell parses shell.json,
        // so the layout lists are real JS arrays.
        svc.shell = { shellConfig: JSON.parse('{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":7,"historyDays":30}]}}}') };
        svc.manifest = JSON.parse('{"id":"nihalebr.wellbeing","barWidget":{"defaults":{"sampleSeconds":5,"idleTimeoutSeconds":180,"historyDays":14}}}');
        comp.completeCreate();
        console.log("widgetEntry=" + JSON.stringify(svc.widgetEntry) + " sampleSeconds=" + svc.sampleSeconds + " historyDays=" + svc.historyDays);
        console.log("maint argv=" + JSON.stringify(Bus.spawns[0].argv.slice(3)));
        // A config reload with a bad value must clamp, not crash.
        svc.shell = { shellConfig: JSON.parse('{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":"banana","idleTimeoutSeconds":99999}]}}}') };
        console.log("after reload sampleSeconds=" + svc.sampleSeconds + " idleTimeout=" + svc.idleTimeoutSeconds);
        Qt.exit(0);
    }
}
