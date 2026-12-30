import QtQuick
import qs.Commons

// The popup. The real one is a layer-shell PanelWindow that primes Wayland
// keyboard focus, positions itself against the bar edge and dismisses on an
// outside click. None of that works without a compositor, and none of it
// decides what the popup contains.
//
// What the stub keeps is the part the widget's own state depends on: `open`
// maps and unmaps the content, `close()` is the path an outside click takes,
// and fittedContentWidth/Height clamp the way the real ones do, so the widget
// still has to fit its breakdown into a screen-sized box.
//
// `screenW`/`screenH` stand in for the monitor. widget-harness.qml sets them,
// which is how a short screen becomes a step in a sequence.
Item {
    id: root

    default property alias contentItem: contentHolder.children

    property Item anchorItem: null
    property QtObject bar: null
    property var owner: null
    property int margin: Style.gapsOut
    property int padding: Style.spacing.popupPadding
    property int contentWidth: Style.space(280)
    property int contentHeight: Style.space(200)
    property bool centerOnBar: false
    property bool open: false
    property int gap: Style.gapsOut
    property Item focusTarget: null

    property real screenW: 1920
    property real screenH: 1080

    readonly property string barPos: bar ? bar.position : "top"
    readonly property real barThickness: bar ? bar.barSize : Style.bar.sizeHorizontal
    // The real one adds the card border's top and bottom to this, from
    // Border.surfaceSpec(). That singleton reads the theme, so the border is
    // dropped and the inset is the padding alone: a couple of pixels of slack
    // in the height clamp, which changes which content height the popup picks
    // only at the exact screen height where the border would have tipped it.
    readonly property real verticalContentInset: padding * 2

    readonly property real availableCardWidth: screenW > 0 ? Math.max(1, screenW - margin * 2) : 0
    readonly property real availableCardHeight: screenH > 0
        ? Math.max(1, screenH - barThickness - gap - margin * 2) : 0

    function fittedContentWidth(width, cap) {
        var desired = Math.max(1, Number(width) || 1);
        var maxWidth = root.availableCardWidth > 0 ? root.availableCardWidth : desired;
        if (cap !== undefined && Number(cap) > 0)
            maxWidth = Math.min(maxWidth, Number(cap));
        return Math.round(Math.min(desired, maxWidth));
    }

    function fittedContentHeight(implicitHeight, cap) {
        var desired = Math.max(root.verticalContentInset,
                               (Number(implicitHeight) || 0) + root.verticalContentInset);
        var maxHeight = root.availableCardHeight > 0 ? root.availableCardHeight : desired;
        if (cap !== undefined && Number(cap) > 0)
            maxHeight = Math.min(maxHeight, Number(cap));
        return Math.round(Math.min(desired, maxHeight));
    }

    function close() {
        if (root.owner && typeof root.owner.close === "function")
            root.owner.close();
        else
            root.open = false;
    }

    // The real panel's surface exists only while open, so its contents are not
    // laid out when it is shut.
    Item {
        id: contentHolder
        width: root.contentWidth
        height: root.contentHeight
        visible: root.open
    }
}
