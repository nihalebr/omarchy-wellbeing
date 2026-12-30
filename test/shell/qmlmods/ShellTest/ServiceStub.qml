import QtQuick

// The tracking service, as a widget reaches it: bar.shell.serviceFor(id).
// The widget is a pure reader and the only thing it asks the service for is a
// flush before the popup draws, so that call is counted and nothing else
// happens. A real Service.qml here would make the widget's reads depend on the
// service's own write queue, which test/service-lifecycle.tear.ts already
// drives on its own.
QtObject {
    id: shellStub

    property int flushCalls: 0

    readonly property var service: QtObject {
        function flush() {
            shellStub.flushCalls = shellStub.flushCalls + 1;
        }
    }

    // Null for the module the harness is told has no service loaded, which is
    // what the widget sees when the service failed to start.
    property bool serviceLoaded: true

    function serviceFor(moduleName) {
        return serviceLoaded && moduleName === "nihalebr.wellbeing" ? service : null;
    }
}
