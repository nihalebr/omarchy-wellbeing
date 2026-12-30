import QtQuick
import ShellTest
import Quickshell

QtObject {
    property var svc: null
    Component.onCompleted: {
        Date.now = function () { return Bus.now; };
        Bus.now = Date.UTC(2026, 2, 14, 9, 0, 0);
        Quickshell.envMap = { HOME: "/tmp/tear-wellbeing-home", XDG_STATE_HOME: "/tmp/tear-wellbeing-state", XDG_RUNTIME_DIR: "/tmp/tear-wellbeing-run" };
        var c = Qt.createComponent(Qt.resolvedUrl("../../Service.qml"));
        svc = c.createObject(null, {
            shell: { shellConfig: { bar: { layout: { right: [{ id: "nihalebr.wellbeing", sampleSeconds: 7 }] } } } },
            manifest: { id: "nihalebr.wellbeing", barWidget: { defaults: { sampleSeconds: 5 } } }
        });
        console.log("widgetEntry=" + JSON.stringify(svc.widgetEntry)
            + " sampleSeconds=" + svc.sampleSeconds
            + " stateDir=" + svc.stateDir
            + " pluginId=" + svc.pluginId
            + " isArray=" + Array.isArray(svc.shell.shellConfig.bar.layout.right));
        Qt.exit(0);
    }
}
