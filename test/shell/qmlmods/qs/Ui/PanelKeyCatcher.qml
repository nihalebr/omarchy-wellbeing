import QtQuick

// The panel key dispatcher. The real one is pure QtQuick too: it maps key
// events onto these signals and holds no state of its own. The widget binds
// onCloseRequested and onMoveRequested, so the names and arities here are the
// real ones. Nothing fires on its own — widget-harness.qml raises a signal
// when the test sends a key.
Item {
    id: root

    property bool blocked: false
    property bool reorderable: false
    property bool reorderableSideways: false
    property bool shiftHeld: false

    signal moveRequested(int dx, int dy)
    signal reorderRequested(int dy)
    signal reorderSidewaysRequested(int dx)
    signal activateRequested(int modifiers)
    signal returnRequested()
    signal closeRequested()
    signal deleteRequested()
    signal tabRequested(int direction)
    signal textKey(string text, int modifiers)
}
