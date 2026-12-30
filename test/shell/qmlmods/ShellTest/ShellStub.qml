import QtQuick

// Stands in for the `shell` object omarchy-shell injects into a service. It is
// a QObject, so it reaches Service.qml by reference and `shellConfig` stays the
// JSON.parse result from this engine — layout sections are real JS arrays, as
// they are in the live shell. Handing over a plain JS object instead would
// deep-convert them and quietly make every `Array.isArray` check fail.
QtObject {
    property var shellConfig: ({})
}
