import QtQuick
import ShellTest

// Holds the plugin's IPC entry points so the driver can call them by name,
// exactly as `qs ipc call` would.
QtObject {
    id: handler
    property string target: ""
    Component.onCompleted: Bus.register("ipcs", handler)
    Component.onDestruction: Bus.unregister("ipcs", handler)
}
