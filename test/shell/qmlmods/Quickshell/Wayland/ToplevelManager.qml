pragma Singleton
import QtQuick

// `activeToplevel` is whatever the driver last focused; assigning it emits the
// change the plugin listens for.
QtObject {
    property var activeToplevel: null

    function focus(appId, title) {
        activeToplevel = appId === "" ? null : { appId: String(appId), title: String(title) };
    }
}
