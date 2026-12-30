import QtQuick
import qs.Commons

// The base type every Omarchy bar widget extends, as the shell defines it in
// Ui/BarWidget.qml. The real one is plain QML with no shell services behind it,
// so this stub carries the same properties and the same `setting()` resolution
// rather than an approximation of them: `setting()` is how the widget reads
// shell.json, and a test that resolved settings its own way would be checking
// the stub instead of the plugin.
//
// test/shell-stub-drift.test.ts fails if the installed shell's copy declares a
// property or function this one is missing.
//
// `broadcast` is the one deliberate narrowing. The real one asks the bar host
// for every live instance of the module, because a bar surface exists per
// monitor and an IPC call lands on only one of them. The fake bar in
// widget-harness.qml implements moduleWidgets(), so the relay is real here too.
Item {
    id: root

    property QtObject bar: null
    property string moduleName: ""
    property var settings: ({})
    property string fixedEdge: "center"
    property bool inTraySection: false
    property bool underFullscreen: false

    readonly property bool vertical: bar ? bar.vertical : false
    readonly property int barSize: bar ? bar.barSize : Style.bar.sizeHorizontal

    function broadcast(method) {
        var items = bar && typeof bar.moduleWidgets === "function"
            ? bar.moduleWidgets(moduleName) : [root];
        for (var i = 0; i < items.length; i++) {
            if (items[i] && typeof items[i][method] === "function")
                items[i][method]();
        }
    }

    function setting(name, fallback) {
        var value = settings ? settings[name] : undefined;
        return value === undefined || value === null ? fallback : value;
    }
}
