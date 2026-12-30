import QtQuick

// Stands in for the Bar host instance the shell injects into each widget slot
// as `bar`. One per monitor, as on a real machine.
//
// `moduleWidgets` is the part that matters rather than the colours: an IPC
// call reaches exactly one widget, and that widget relays it to its peers
// through BarWidget.broadcast(). Returning every live instance here is what
// makes a two-monitor relay real in a test.
QtObject {
    id: bar

    property color foreground: "#cacccc"
    property color barForeground: "#cacccc"
    property color urgent: "#d46e6e"
    property string fontFamily: "monospace"
    property bool vertical: false
    property int barSize: 26
    property string position: "top"

    property var shell: null

    // Set by the harness to every live widget of the module.
    property var peers: []

    property int tooltipShows: 0
    property int tooltipHides: 0

    function moduleWidgets(moduleName) {
        return peers;
    }

    function showTooltip(item, text) {
        tooltipShows = tooltipShows + 1;
    }

    function hideTooltip(item) {
        tooltipHides = tooltipHides + 1;
    }
}
