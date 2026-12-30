import QtQuick
import ShellTest

QtObject {
    id: monitor
    property bool enabled: false
    property int timeout: 0
    property bool respectInhibitors: true
    property bool isIdle: false
    Component.onCompleted: Bus.register("idles", monitor)
}
