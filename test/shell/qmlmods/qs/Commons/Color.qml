pragma Singleton
import QtQuick

// The theme palette, fixed. The real singleton reads
// ~/.local/state/omarchy/current/theme and re-reads it when theme IPC fires;
// none of that decides what the widget lays out, and a test that depended on
// the machine's current theme would not replay.
QtObject {
    readonly property color foreground: "#cacccc"
    readonly property color background: "#121212"
    readonly property color accent: "#6e9fd4"
    readonly property color urgent: "#d46e6e"
}
