import QtQuick
import qs.Commons

// The bar pill. The real one draws a rounded fill, a hover reveal and a
// tooltip through the bar host; none of that is visible to a test running
// offscreen. What matters is the text it was asked to draw, whether it was
// told to look active, and the fact that a click reaches the widget, so this
// keeps those and drops the painting.
//
// `pressed(int button)` and `triggerPress()` carry the real names, so the
// widget's `onPressed` handler binds here exactly as it does on the bar.
Item {
    id: root

    property var bar: null
    property string text: ""
    property string fontFamily: bar ? bar.fontFamily : Style.font.family
    property real fontSize: Style.font.body
    property color foreground: bar ? bar.barForeground : Color.foreground
    property color activeColor: bar ? bar.urgent : Color.urgent
    property bool active: false
    property real horizontalMargin: 8.5
    property real verticalPadding: 6
    property bool interactive: true
    property bool pressable: true
    property bool labelVisible: true
    property bool hasVisualContent: text !== ""
    property string tooltipText: ""

    signal pressed(int button)
    signal wheelMoved(int delta)

    function triggerPress(button) {
        root.pressed(button);
    }

    // Enough geometry that the widget's own implicit size tracks its text, so
    // turning the label on actually makes the widget wider.
    implicitWidth: label.implicitWidth + horizontalMargin * 2
    implicitHeight: label.implicitHeight + verticalPadding * 2

    Text {
        id: label
        text: root.text
        font.family: root.fontFamily
        font.pixelSize: root.fontSize
        color: root.active ? root.activeColor : root.foreground
        visible: root.labelVisible && root.hasVisualContent
    }
}
