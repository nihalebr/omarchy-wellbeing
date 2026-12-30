import QtQuick
import qs.Commons as Commons

Rectangle {
    property color foreground: Commons.Color.foreground
    property real strength: 0.12
    implicitHeight: 1
    color: Qt.rgba(foreground.r, foreground.g, foreground.b, strength)
}
