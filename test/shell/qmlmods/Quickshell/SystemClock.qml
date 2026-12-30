import QtQuick
import ShellTest

// The real SystemClock ticks off the wall clock. Here the date only moves when
// the driver moves it, so a midnight rollover is something a test chooses.
QtObject {
    id: clock
    enum Precision { Seconds, Minutes, Hours }
    property int precision: SystemClock.Precision.Minutes
    property var date: new Date(Bus.now)
    Component.onCompleted: Bus.register("clocks", clock)
    Component.onDestruction: Bus.unregister("clocks", clock)
}
