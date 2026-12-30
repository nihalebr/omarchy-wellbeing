// Pass 4 (bar side): the real BarWidget.qml, loaded by a faked Omarchy bar
// host, driven through config reloads, day-file reads, clicks, hotkeys and the
// midnight rollover.
//
// test/service-lifecycle.tear.ts drives the half of the plugin that counts and
// writes. This drives the half that draws. The widget is a pure reader: the
// service owns every file, and each widget instance only re-reads the day files
// off disk and renders them. So the question here is not whether the numbers
// are counted correctly, it is whether what reaches the bar matches the config
// and the day record it was given, and whether the widget stays a reader.
//
// There is one instance per monitor. The bar host mounts them independently and
// an IPC call reaches exactly one of them, which relays it to the rest through
// BarWidget.broadcast(). A test with a single instance cannot see that relay go
// wrong, so this mounts one or two and asserts across all of them.
//
// Everything the widget reaches for is answered by test/shell/widget-harness.qml
// only when this test says so: a day-file reader stays running until the test
// says it exited and with what output, the clock only moves when the test moves
// it, and the widget's three timers are stopped the moment an instance exists.
//
// concurrency stays 1, for the same reason as the service pass: the bar runs
// every widget in one QML event loop, so two of its handlers never run at once.
// What varies in the field is the order events arrive in.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { Model } from "./model";
import { WidgetHarness, type ReadKind, type Snap, type WidgetSnap } from "./shell/widget-host";

const DAY_MS = 86_400_000;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

// The local-time day key for an epoch ms. Model.dateKey would do, but it checks
// `instanceof Date`, and a Date made here is not one inside Model.js's VM
// context.
function localDayKey(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? "0" + n : String(n));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// manifest.json bounds historyDays at 7..400 and dailyGoalMinutes at 0..1440.
// Whatever the live config says, the widget must land inside them.
const HISTORY_MIN = 7;
const HISTORY_MAX = 400;

// Qt.MouseButton. Left toggles the popup; middle jumps the selection back to
// today, but only while the popup is already open.
const LEFT = 1;
const MIDDLE = 4;

// The layout entry shapes a shell.json reload can take: in range, out of range,
// the wrong type, the widget moved to another section, taken off the bar
// entirely, and a config with no bar at all. The widget reads its own entry out
// of whichever section holds it, so where it sits is part of the input.
const CONFIGS = {
  plain: '{"bar":{"layout":{"left":[],"center":[],"right":[{"id":"nihalebr.wellbeing"}]}}}',
  labelled:
    '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","showLabel":"On","historyDays":30}]}}}',
  // A goal low enough that any day record at all passes it.
  tightGoal:
    '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","showLabel":"On","dailyGoalMinutes":1}]}}}',
  // A goal no day in this test can reach.
  looseGoal: '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","dailyGoalMinutes":1440}]}}}',
  // Every value out of range or the wrong type.
  nonsense:
    '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","showLabel":null,"dailyGoalMinutes":"soon","historyDays":-5}]}}}',
  // historyDays past the schema ceiling, which the widget must still clamp.
  huge: '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","historyDays":99999}]}}}',
  // A section that is not a list, and one that is null.
  broken: '{"bar":{"layout":{"right":"not-a-list","left":null}}}',
  // A bare string entry, which the shell treats as the id on its own.
  bareEntry: '{"bar":{"layout":{"right":["nihalebr.wellbeing"]}}}',
  // Moved to the left section, where the widget still has to find itself.
  moved: '{"bar":{"layout":{"left":[{"id":"nihalebr.wellbeing","showLabel":"On"}],"right":[]}}}',
  // Off the bar, and no bar at all.
  unlisted: '{"bar":{"layout":{"left":[],"center":[],"right":[]}}}',
  bare: "{}",
} as const;

type ConfigName = keyof typeof CONFIGS;

/** A day record as the service would have written it: 2400s of firefox and
 *  1600s of code, 4000 in all. The widget recomputes the total from the rows,
 *  so the figure on the bar has to come out of these and not out of the
 *  `totalSeconds` field. */
const DAY_SECONDS = 4000;
const dayFor = (dayKey: string) =>
  JSON.stringify({
    date: dayKey,
    updated: dayKey + "T09:00:00.000Z",
    // Deliberately disagrees with the rows. recomputeTotal must win.
    totalSeconds: 999_999,
    switches: 3,
    apps: {
      firefox: { seconds: 2400, opens: 2, lastTitle: "a tab", name: "" },
      code: { seconds: 1600, opens: 1, lastTitle: "a file", name: "" },
    },
    bins: [0, 0, 0, 0, 0, 0, 0, 0, 2000, 2000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });

type Act =
  | { op: "mount"; count: number }
  | { op: "unmount" }
  | { op: "config"; name: ConfigName }
  // A reader came back: with a real record, with nothing (no file yet), or as
  // a failure. `all` finishes every instance's reader, which is what happens
  // when the files are simply there for every monitor.
  | { op: "read"; kind: ReadKind; body: "day" | "empty" | "junk"; code: number; all: boolean }
  | { op: "press"; index: number; button: number }
  | { op: "ipc"; call: "toggle" | "open" | "close" | "status" }
  | { op: "key"; name: "close" | "move" | "activate" | "today"; dx: number }
  | { op: "fire"; index: number; role: "poll" | "settle" | "popupTick" }
  | { op: "tick"; seconds: number; why: "minute" | "across-midnight" }
  | { op: "vertical"; value: boolean }
  // A short screen, which is what makes the popup fall back to its Flickable.
  | { op: "screen"; width: number; height: number }
  // Whether the tracking service is loaded at all, which is what the widget
  // sees when Service.qml failed to start.
  | { op: "service"; value: boolean };

interface State {
  mounts: number;
  /** Labels staged while judging a reply; `check` cannot write state. */
  pending: string[];
  prev: {
    op: string;
    /** Which IPC entry point the step called, "" for every other op. */
    ipcCall: string;
    /** Which monitor a press landed on, -1 for every other op. */
    pressIndex: number;
    mounted: number;
    popupOpen: boolean;
    /** Every monitor's popup state before the step, so `check` can say which
     *  ones the step moved. */
    opens: boolean[];
    selectedKey: string;
    todayKey: string;
    flushCalls: number;
  };
}

const widget = host<WidgetHarness, Act, string, Snap>({
  open: async () => {
    const h = new WidgetHarness();
    await h.start();
    return h;
  },
  act: async (h, a) => {
    switch (a.op) {
      case "mount":
        return (await h.send({ op: "mount", count: a.count })).reply;
      case "unmount":
        return (await h.send({ op: "unmount" })).reply;
      case "config":
        return (await h.send({ op: "config", json: CONFIGS[a.name] })).reply;
      case "read": {
        // A reader is handed the key it was spawned for, so the body has to be
        // built for that key rather than for today: a reader aimed at an older
        // day gets that day's record.
        const snap = (await h.send({ op: "observe" })).snap;
        const key = snap.widgets[0]?.selectedKey ?? snap.widgets[0]?.todayKey ?? "2026-03-14";
        const today = snap.widgets[0]?.todayKey ?? key;
        const forKey = a.kind === "wellbeing-day" ? key : today;
        const out =
          a.body === "day"
            ? a.kind === "wellbeing-history"
              ? `===${today}===\n${dayFor(today)}\n`
              : dayFor(forKey)
            : a.body === "junk"
              ? "{ this is not json"
              : "";
        return (
          await h.send({
            op: a.all ? "settleAll" : "settle",
            kind: a.kind,
            code: a.code,
            out,
          })
        ).reply;
      }
      case "press":
        return (await h.send({ op: "press", index: a.index, button: a.button })).reply;
      case "ipc":
        return (await h.send({ op: "ipc", name: a.call })).reply;
      case "key":
        return (await h.send({ op: "key", index: 0, name: a.name, dx: a.dx })).reply;
      case "fire":
        return (await h.send({ op: "fire", index: a.index, role: a.role })).reply;
      case "tick":
        return (await h.send({ op: "tick", seconds: a.seconds })).reply;
      case "vertical":
        return (await h.send({ op: "vertical", value: a.value })).reply;
      case "screen":
        return (await h.send({ op: "screen", width: a.width, height: a.height })).reply;
      case "service":
        return (await h.send({ op: "service", value: a.value })).reply;
    }
  },
  observe: async (h) => (await h.send({ op: "observe" })).snap,
  close: async (h) => {
    await h.stop();
  },
});

/** What the bar must be showing, given what the widget resolved and holds.
 *  This is composition, not arithmetic: `formatDuration` is the plugin's own,
 *  and test/naming.test.ts and test/parse-day.test.ts check what it returns.
 *  What is checked here is that the label is built out of it when the config
 *  asks for one, and is absent when it does not. */
function expectedPillText(w: WidgetSnap): string {
  if (w.vertical) return w.barGlyph;
  return w.showLabel ? w.barGlyph + "  " + Model.formatDuration(w.todayTotal, true) : w.barGlyph;
}

export default test<Act, State, { widget: typeof widget }>({
  id: "widget-render",
  maxSteps: 24,
  hosts: { widget },
  // Thresholds sit well under the shares a 200-run pass reports. They catch the
  // test going vacuous — a weight that stops a state being reached, a popup
  // that stops opening — without failing on ordinary variation.
  cover: {
    "two-monitors": 20,
    "label-shown": 20,
    "goal-passed": 5,
    "popup-open": 20,
    "day-loaded": 20,
    "off-the-bar": 5,
    "unparseable-day": 3,
    "navigated-back": 3,
    "midnight-crossed": 3,
    "vertical-bar": 5,
    "service-missing": 3,
  },
  state: () => ({
    mounts: 0,
    pending: [],
    prev: {
      op: "",
      ipcCall: "",
      pressIndex: -1,
      mounted: 0,
      popupOpen: false,
      opens: [],
      selectedKey: "",
      todayKey: "",
      flushCalls: 0,
    },
  }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.widget;
    const out: Choice<Act>[] = [];

    if (s.mounted === 0) {
      // One monitor and two, so the relay between instances is reached often.
      out.push(choice<Act>({ op: "mount", count: 1 }, 2));
      out.push(choice<Act>({ op: "mount", count: 2 }, 3));
      return out;
    }

    out.push(choice<Act>({ op: "unmount" }));

    for (const name of Object.keys(CONFIGS) as ConfigName[])
      // The label and the goal are what the rendered-state assertions turn on,
      // so the entries that set them come up more often than the broken ones.
      out.push(
        choice<Act>(
          { op: "config", name },
          name === "labelled" || name === "tightGoal" || name === "moved" ? 3 : 1,
        ),
      );

    // Answer whatever a reader is actually waiting on. Offering a reply to
    // something that is not running only burns a step.
    const running = (k: ReadKind) => s.running.includes(k);
    for (const kind of ["wellbeing-today", "wellbeing-day", "wellbeing-history"] as ReadKind[]) {
      if (!running(kind)) continue;
      // Weighted towards a real record: an empty bar shows nothing worth
      // checking, and the goal and the label need a number behind them.
      out.push(choice<Act>({ op: "read", kind, body: "day", code: 0, all: true }, 8));
      out.push(choice<Act>({ op: "read", kind, body: "day", code: 0, all: false }, 2));
      out.push(choice<Act>({ op: "read", kind, body: "empty", code: 0, all: true }, 2));
      // A truncated or corrupt file, and a reader that failed outright.
      out.push(choice<Act>({ op: "read", kind, body: "junk", code: 0, all: true }, 2));
      out.push(choice<Act>({ op: "read", kind, body: "empty", code: 1, all: true }, 1));
    }

    // A click on each monitor's own pill. Middle only does anything while the
    // popup is open, which is the case worth reaching.
    for (let i = 0; i < s.mounted; i++) {
      out.push(choice<Act>({ op: "press", index: i, button: LEFT }, 4));
      out.push(choice<Act>({ op: "press", index: i, button: MIDDLE }, s.widgets[i]?.popupOpen ? 2 : 1));
    }

    // The hotkey path, which is the one that reaches every instance.
    out.push(choice<Act>({ op: "ipc", call: "toggle" }, 3));
    out.push(choice<Act>({ op: "ipc", call: "open" }, 2));
    out.push(choice<Act>({ op: "ipc", call: "close" }, 2));
    out.push(choice<Act>({ op: "ipc", call: "status" }, 3));

    // Keys on the focused panel: dismiss, step a day either way, and the two
    // ways back to today. Stepping is weighted up because the window the
    // selection has to stay inside is only interesting once it has moved.
    out.push(choice<Act>({ op: "key", name: "close", dx: 0 }));
    out.push(choice<Act>({ op: "key", name: "move", dx: -1 }, 4));
    out.push(choice<Act>({ op: "key", name: "move", dx: 1 }, 2));
    out.push(choice<Act>({ op: "key", name: "activate", dx: 0 }));
    out.push(choice<Act>({ op: "key", name: "today", dx: 0 }));

    for (let i = 0; i < s.mounted; i++) {
      out.push(choice<Act>({ op: "fire", index: i, role: "poll" }, 2));
      out.push(choice<Act>({ op: "fire", index: i, role: "settle" }, 2));
      out.push(choice<Act>({ op: "fire", index: i, role: "popupTick" }, 1));
    }

    out.push(choice<Act>({ op: "tick", seconds: 60, why: "minute" }, 2));
    // Over midnight with no reader in between: the day key moves under a popup
    // that is still showing yesterday.
    const secondsToMidnight = Math.floor((DAY_MS - (s.busNow % DAY_MS)) / 1000);
    out.push(choice<Act>({ op: "tick", seconds: secondsToMidnight + 1, why: "across-midnight" }, 1));

    const anyVertical = s.widgets.some((x) => x.vertical);
    out.push(choice<Act>({ op: "vertical", value: !anyVertical }, anyVertical ? 1 : 2));

    // A normal screen and one too short for the breakdown.
    out.push(choice<Act>({ op: "screen", width: 1920, height: 1080 }));
    out.push(choice<Act>({ op: "screen", width: 800, height: 300 }));

    out.push(choice<Act>({ op: "service", value: false }));
    out.push(choice<Act>({ op: "service", value: true }));

    return out;
  },
  act(w, a) {
    const s = w.snapshots.widget;
    if (w.state.pending.length > 0) w.state.pending = [];
    if (s.mounts !== w.state.mounts) w.state.mounts = s.mounts;
    const first = s.widgets[0];
    w.state.prev = {
      op: a.op,
      ipcCall: a.op === "ipc" ? a.call : "",
      pressIndex: a.op === "press" ? a.index : -1,
      mounted: s.mounted,
      popupOpen: first ? first.popupOpen : false,
      opens: s.widgets.map((x) => x.popupOpen),
      selectedKey: first ? first.selectedKey : "",
      todayKey: first ? first.todayKey : "",
      flushCalls: s.flushCalls,
    };
    w.hosts.widget.send(a);
  },
  reply(w, sent, reply) {
    if (sent.action.op !== "ipc" || sent.action.call !== "status") return;
    const s = w.snapshots.widget;
    if (s.mounted === 0) return;
    let parsed: { open: boolean; selectedDay: string; todayScreenTime: string; topApp: string } | null =
      null;
    try {
      parsed = JSON.parse(String(reply));
    } catch {
      parsed = null;
    }
    assert(parsed !== null, "ipc-status-is-json", `status returned ${String(reply).slice(0, 80)}`);
    if (!parsed) return;
    // The instance the call landed on is the one that answered, and that is
    // instance 0 in the harness, as it is the first the bar registered.
    const first = s.widgets[0];
    expect(parsed.open, "ipc-status-open-agrees").toEqual(first.popupOpen);
    expect(parsed.selectedDay, "ipc-status-day-agrees").toEqual(first.selectedKey);
    expect(parsed.todayScreenTime, "ipc-status-total-agrees").toEqual(
      Model.formatDuration(first.todayTotal, false),
    );
  },
  check(w) {
    const s = w.snapshots.widget;
    const p = w.state.prev;
    for (const label of w.state.pending) w.collect(label);

    // ---- the widget is a reader, whatever the config says ------------------
    //
    // Every file in the state dir belongs to the service. A widget that wrote
    // one, or spawned anything detached, could race the service's atomic
    // rename and lose a day.
    expect(s.fileWrites, "widget-never-writes-a-file").toEqual(0);
    expect(s.detached, "widget-never-spawns-detached").toEqual(0);
    // The three readers it declares, and nothing else.
    for (const kind of Object.keys(s.spawns))
      assert(
        kind === "wellbeing-today" || kind === "wellbeing-day" || kind === "wellbeing-history",
        "widget-spawns-only-its-readers",
        `spawned ${kind}`,
      );

    if (s.mounted === 0) {
      // Unmounting has to take the whole instance with it. A timer left armed
      // would keep re-reading day files for a widget that is no longer on the
      // bar, and a second mount would then have two sets.
      expect(s.orphanedTimers, "unmount-leaves-no-timers").toEqual(0);
      expect(s.orphanedRunningTimers, "unmount-leaves-no-armed-timers").toEqual(0);
      expect(s.ipcHandlers, "unmount-leaves-no-ipc-handlers").toEqual(0);
      return;
    }

    // ---- one instance per monitor, and no more -----------------------------
    expect(s.widgets.length, "one-snapshot-per-mounted-widget").toEqual(s.mounted);
    // Each instance registers exactly one IPC handler and one clock. Two for
    // one monitor would mean a duplicated widget.
    expect(s.ipcHandlers, "no-duplicate-ipc-handlers").toEqual(s.mounted);
    expect(s.clocks, "no-duplicate-clocks").toEqual(s.mounted);

    for (let i = 0; i < s.widgets.length; i++) {
      const x = s.widgets[i];
      const at = ` (widget ${i})`;

      // ---- the bar shows what the config asked for ------------------------
      expect(x.pillText, "pill-text-matches-config").toEqual(expectedPillText(x));
      // The glyph is always there, so the bar slot never collapses to nothing
      // and leaves a hole where the widget was.
      assert(x.pillHasContent, "pill-always-has-content", "the pill drew nothing" + at);
      assert(x.implicitWidth > 0, "pill-has-width", `implicitWidth ${x.implicitWidth}` + at);
      // Turning the label on has to make the widget wider, or the bar would
      // clip it.
      if (x.showLabel && !x.vertical && x.pillText.length > x.barGlyph.length)
        assert(
          x.implicitWidth > x.barGlyph.length * 2,
          "labelled-pill-is-wider",
          `implicitWidth ${x.implicitWidth} for ${JSON.stringify(x.pillText)}` + at,
        );

      // ---- urgent follows the goal, not the other way round ----------------
      const shouldBeOver = x.goalMinutes > 0 && x.todayTotal >= x.goalMinutes * 60;
      expect(x.overGoal, "over-goal-matches-the-goal").toEqual(shouldBeOver);
      // The pill is drawn urgent exactly when the day passed the goal.
      expect(x.pillActive, "pill-urgent-matches-goal").toEqual(shouldBeOver);

      // ---- settings stay inside the schema manifest.json declares ----------
      //
      // Both halves of the plugin have to land in the same window: the service
      // prunes day files past historyDays, so a widget reading a wider window
      // than the service keeps would let the popup walk back past the prune and
      // draw each missing file as a real, empty day.
      assert(
        x.historyDays >= HISTORY_MIN && x.historyDays <= HISTORY_MAX,
        "history-window-within-schema",
        `historyDays ${x.historyDays}` + at,
      );
      assert(
        x.goalMinutes >= 0 && x.goalMinutes <= 1440,
        "goal-within-schema",
        `goalMinutes ${x.goalMinutes}` + at,
      );

      // ---- a day record is always a day record ----------------------------
      //
      // An unreadable, truncated or absent file must leave an empty day, not
      // null and not a half-parsed object. A null here is a popup that renders
      // nothing and a bar that shows no total.
      assert(!x.todayDataIsNull, "today-record-is-never-null", "todayData was null" + at);
      assert(
        DATE_KEY.test(x.todayDataKey),
        "today-record-is-keyed-by-a-date",
        `todayData.date ${JSON.stringify(x.todayDataKey)}` + at,
      );
      assert(x.todayTotal >= 0, "today-total-is-never-negative", `${x.todayTotal}` + at);

      // ---- the popup agrees with the widget -------------------------------
      //
      // `popupOpen` is the widget's state and `open` is the panel's. If they
      // drift, the panel is either mapped with nothing driving it or shut while
      // the widget thinks it is showing.
      expect(x.panelOpen, "panel-open-agrees-with-widget").toEqual(x.popupOpen);
      assert(
        x.panelContentWidth > 0 && x.panelContentHeight > 0,
        "panel-has-a-content-box",
        `${x.panelContentWidth}x${x.panelContentHeight}` + at,
      );

      // ---- the selection stays inside the history window -------------------
      assert(
        DATE_KEY.test(x.selectedKey),
        "selected-day-is-a-date-key",
        `selectedKey ${JSON.stringify(x.selectedKey)}` + at,
      );
      // Never past today: there is no day file for tomorrow, and a reader
      // aimed at one would show an empty breakdown as if it were real.
      const ahead = Model.daysBetween(x.selectedKey, x.todayKey);
      assert(ahead >= 0, "selection-never-past-today", `${x.selectedKey} vs ${x.todayKey}` + at);
      // Never further back than the widget keeps history for, plus the one day
      // of slack `step` allows.
      assert(
        ahead <= x.historyDays + 1,
        "selection-within-history-window",
        `${x.selectedKey} is ${ahead} days before ${x.todayKey}, window ${x.historyDays}` + at,
      );

      // Every instance reads the same files, so they must agree on where.
      expect(x.stateDir, "instances-agree-on-the-state-dir").toEqual(s.widgets[0].stateDir);
    }

    // ---- readers are aimed where they should be ----------------------------
    for (const dir of s.readDirs)
      expect(dir, "readers-stay-in-the-state-dir").toEqual(s.widgets[0].stateDir);
    for (const key of s.readKeys)
      assert(DATE_KEY.test(key), "readers-only-name-day-files", `reader asked for ${JSON.stringify(key)}`);
    // The week strip draws seven days, so the history reader is handed those
    // seven and no others: the day the clock said at spawn and the six before
    // it. Reading the whole state dir cost a 60-file parse on the GUI thread
    // for a strip that shows a week.
    for (const r of s.historyReads)
      expect(r.keys, "history-reads-only-the-week").toEqual(Model.recentKeys(localDayKey(r.at), 7));

    // ---- a hotkey reaches every monitor ------------------------------------
    //
    // An IPC call lands on exactly one instance, which relays it to the rest
    // through BarWidget.broadcast(). A click is per monitor by design, so the
    // fleet can legitimately be mixed; what must not happen is a fleet-wide
    // command leaving it mixed.
    const opens = s.widgets.map((x) => x.popupOpen);
    const mixed = opens.some((o) => o) && !opens.every((o) => o);
    if (s.mounted > 1 && p.op === "ipc") {
      // `open` and `close` broadcast idempotent setters, so they settle the
      // whole fleet whatever it started from.
      if (p.ipcCall === "open")
        assert(
          opens.every((o) => o),
          "ipc-open-opens-every-monitor",
          `popupOpen was ${JSON.stringify(opens)}`,
        );
      if (p.ipcCall === "close")
        assert(
          !opens.some((o) => o),
          "ipc-close-closes-every-monitor",
          `popupOpen was ${JSON.stringify(opens)}`,
        );
      // `toggle` has to settle the fleet too, which means one decision for the
      // fleet rather than a flip relayed to each instance. A click leaves the
      // fleet mixed, and from there a relayed flip would close the popup on the
      // monitor being watched and open it on the one that was not.
      if (p.ipcCall === "toggle")
        assert(
          !mixed,
          "ipc-toggle-settles-every-monitor",
          `popupOpen was ${JSON.stringify(opens)}`,
        );
      // `status` reports; it must not move anything.
      if (p.ipcCall === "status")
        expect(opens, "ipc-status-changes-nothing").toEqual(p.opens);
    }

    // A click belongs to the monitor it landed on. If it reached the others,
    // one keypress would open every screen's popup at once.
    if (p.op === "press" && p.pressIndex >= 0 && p.opens.length === opens.length)
      for (let i = 0; i < opens.length; i++)
        if (i !== p.pressIndex)
          expect(opens[i], "a-click-only-moves-its-own-monitor").toEqual(p.opens[i]);

    // ---- opening the popup asks the service for fresh numbers --------------
    //
    // The readers have no file watch, so an open that did not flush would draw
    // whatever the last write left behind.
    const justOpened = !p.popupOpen && s.widgets[0].popupOpen;
    if (justOpened && s.serviceLoaded)
      assert(
        s.flushCalls > p.flushCalls,
        "opening-the-popup-flushes-first",
        `flushCalls stayed at ${s.flushCalls}`,
      );
    // With no service to ask — Service.qml failed to start, or the shell has
    // not loaded it yet — the popup must still open and still re-read the day
    // files, rather than refusing to open or waiting on a flush that will never
    // come.
    if (justOpened && !s.serviceLoaded)
      assert(
        s.running.length > 0,
        "opening-without-a-service-still-reads",
        "no reader was spawned and no service was there to flush",
      );

    // ---- what the run reached ----------------------------------------------
    if (s.mounted > 1) w.collect("two-monitors");
    if (s.widgets.some((x) => x.showLabel)) w.collect("label-shown");
    if (s.widgets.some((x) => x.overGoal)) w.collect("goal-passed");
    if (s.widgets.some((x) => x.popupOpen)) w.collect("popup-open");
    if (s.widgets.some((x) => x.todayTotal === DAY_SECONDS)) w.collect("day-loaded");
    if (!s.onBar) w.collect("off-the-bar");
    if (s.widgets.some((x) => x.vertical)) w.collect("vertical-bar");
    if (s.widgets[0].selectedKey !== s.widgets[0].todayKey) w.collect("navigated-back");
    if (p.todayKey !== "" && p.todayKey !== s.widgets[0].todayKey) w.collect("midnight-crossed");
    if (p.op === "read" && s.widgets.some((x) => x.todayTotal === 0 && x.appRows === 0))
      w.collect("unparseable-day");
    if (!s.serviceLoaded) w.collect("service-missing");
  },
});
