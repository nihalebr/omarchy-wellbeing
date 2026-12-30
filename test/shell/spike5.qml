import QtQuick
import ShellTest
import Quickshell

QtObject {
    property var svc: null
    property var stub: null
    Component.onCompleted: {
        Date.now = function () { return Bus.now; };
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        Quickshell.envMap = { HOME: "/tmp/h", XDG_STATE_HOME: "/tmp/s", XDG_RUNTIME_DIR: "/tmp/r" };
        stub = Qt.createComponent("ShellStub.qml", Component.PreferSynchronous, null);
        var sc = Qt.createQmlObject('import ShellTest; ShellStub {}', this);
        sc.shellConfig = JSON.parse('{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":7,"historyDays":30}]}}}');
        var comp = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"), Component.PreferSynchronous);
        svc = comp.createObject(null, {
            shell: sc,
            manifest: JSON.parse('{"id":"nihalebr.wellbeing","barWidget":{"defaults":{"sampleSeconds":5,"idleTimeoutSeconds":180,"historyDays":14}}}')
        });
        console.log("widgetEntry=" + JSON.stringify(svc.widgetEntry) + " sampleSeconds=" + svc.sampleSeconds + " historyDays=" + svc.historyDays);
        console.log("maint argv tail=" + JSON.stringify(Bus.spawns[0].argv.slice(3)));
        sc.shellConfig = JSON.parse('{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":"banana","idleTimeoutSeconds":99999}]}}}');
        console.log("after reload sampleSeconds=" + svc.sampleSeconds + " idleTimeout=" + svc.idleTimeoutSeconds);
        sc.shellConfig = JSON.parse('{"bar":{"layout":{"right":"not-a-list","left":null}}}');
        console.log("after malformed sampleSeconds=" + svc.sampleSeconds + " entry=" + JSON.stringify(svc.widgetEntry));
        Qt.exit(0);
    }
}
