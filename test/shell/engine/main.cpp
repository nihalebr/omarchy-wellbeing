// A QML engine for the tests, in place of the `qml` tool, for one reason: the
// plugin reads the clock through `Date.now()` and `new Date()`, and QV4 refuses
// to let those be replaced from QML (assigning Date.now is ignored, and
// Object.defineProperty on it throws). A test that cannot move the clock cannot
// decide whether a stretch of time was credited, and would also be at the mercy
// of how long each step happened to take.
//
// So `Date` is installed here as a context property, which shadows the global
// one for every QML document the engine loads, Service.qml included. The shim
// delegates to the real Date for everything except "what time is it now",
// which it reads from ShellTest.Bus.now — the harness's clock. Instances are
// real Date objects, so getHours(), toISOString() and the rest behave exactly
// as they do in the shell.
//
// Everything else about the engine is stock: no plugin code is patched, and the
// harness decides what the faked shell does.
#include <QGuiApplication>
#include <QJSValue>
#include <QQmlComponent>
#include <QQmlContext>
#include <QQmlEngine>
#include <QTimeZone>
#include <QUrl>
#include <QtGlobal>

#include <cstdio>

namespace {

// Wraps the engine's real Date. Called with no arguments, `new Date()` yields
// the harness's current time instead of the machine's.
const char *kDateShim = R"JS(
(function (bus, RealDate) {
    function FakeDate(a, b, c, d, e, f, g) {
        if (!(this instanceof FakeDate))
            return new RealDate(bus.now).toString();
        switch (arguments.length) {
        case 0: return new RealDate(bus.now);
        case 1: return new RealDate(a);
        case 2: return new RealDate(a, b);
        case 3: return new RealDate(a, b, c);
        case 4: return new RealDate(a, b, c, d);
        case 5: return new RealDate(a, b, c, d, e);
        case 6: return new RealDate(a, b, c, d, e, f);
        default: return new RealDate(a, b, c, d, e, f, g);
        }
    }
    FakeDate.now = function () { return bus.now; };
    FakeDate.UTC = RealDate.UTC;
    FakeDate.parse = RealDate.parse;
    FakeDate.prototype = RealDate.prototype;
    return FakeDate;
})
)JS";

void fail(const char *what, const QString &detail)
{
    std::fprintf(stderr, "tear-host: %s: %s\n", what, qPrintable(detail));
}

} // namespace

int main(int argc, char **argv)
{
    if (argc < 4) {
        std::fprintf(stderr, "usage: tear-host <import-path> <harness.qml> <base-url>\n");
        return 64;
    }

    qputenv("QT_QPA_PLATFORM", "offscreen");
    QGuiApplication app(argc, argv);

    QQmlEngine engine;
    engine.addImportPath(QString::fromLocal8Bit(argv[1]));
    QObject::connect(&engine, &QQmlEngine::exit, &app, &QCoreApplication::exit);
    QObject::connect(&engine, &QQmlEngine::quit, &app, &QCoreApplication::quit);

    // Force the Bus singleton into existence so the shim can close over it, and
    // so Bus.now is the one clock everything reads.
    QJSValue bus = engine.singletonInstance<QJSValue>("ShellTest", "Bus");
    if (!bus.isObject()) {
        fail("cannot reach the ShellTest.Bus singleton",
             QStringLiteral("import path: %1").arg(QString::fromLocal8Bit(argv[1])));
        return 2;
    }

    QJSValue factory = engine.evaluate(QString::fromUtf8(kDateShim));
    if (factory.isError()) {
        fail("Date shim did not compile", factory.toString());
        return 2;
    }
    QJSValue shim = factory.call({bus, engine.globalObject().property("Date")});
    if (shim.isError()) {
        fail("Date shim did not build", shim.toString());
        return 2;
    }
    engine.rootContext()->setContextProperty(QStringLiteral("Date"), QVariant::fromValue(shim));

    QQmlComponent harness(&engine, QUrl::fromLocalFile(QString::fromLocal8Bit(argv[2])));
    if (harness.isError()) {
        fail("harness did not load", harness.errorString());
        return 2;
    }
    QObject *root = harness.create();
    if (!root) {
        fail("harness did not instantiate", harness.errorString());
        return 2;
    }

    return app.exec();
}
