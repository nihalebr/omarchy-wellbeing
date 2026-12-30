pragma Singleton
import QtQuick

// Structural style tokens, fixed. The real singleton pulls cornerRadius and
// gapsOut out of `hyprctl getoption` and the rest out of the theme's
// shell.toml. Both are shell state, not plugin state, and a spawned hyprctl
// would be one more thing completing on its own inside a trial.
//
// The numbers are the real singleton's own defaults, so the widget lays out
// against the same scale it would on an unthemed machine.
QtObject {
    id: root

    readonly property int cornerRadius: 0
    readonly property int gapsOut: 5

    // Identity: the real one multiplies by a user scale factor that defaults
    // to 1.
    function space(px) {
        return Math.round(px);
    }
    function spaceReal(px) {
        return px;
    }

    function hoverStateColor(foreground, accent, urgent) {
        return accent;
    }
    function selectedStateColor(foreground, accent, urgent) {
        return accent;
    }
    function hoverFillFor(foreground, accent, urgent) {
        return Qt.rgba(accent.r, accent.g, accent.b, 0.12);
    }
    function selectedFillFor(foreground, accent, urgent) {
        return Qt.rgba(accent.r, accent.g, accent.b, 0.22);
    }

    readonly property QtObject font: QtObject {
        readonly property string family: "monospace"
        readonly property int caption: 10
        readonly property int bodySmall: 11
        readonly property int body: 12
        readonly property int icon: 16
    }

    readonly property QtObject spacing: QtObject {
        readonly property int popupPadding: 14
    }

    readonly property QtObject bar: QtObject {
        readonly property int sizeHorizontal: 26
    }
}
