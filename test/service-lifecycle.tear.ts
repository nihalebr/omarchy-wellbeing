// Pass 3 (service layer): the real Service.qml, loaded by a faked Omarchy
// shell, driven through startup orderings, write-queue orderings, config
// reloads, idle stretches and the midnight rollover.
//
// The plugin does not start tracking the moment it is enabled. It walks a gate:
//
//   enabled -> maintenance sweep -> shutdown-payload replay -> dirReady
//           -> today's file read back -> todayLoaded -> credits and writes
//
// Each arrow is an external command or file read that can land late, out of
// order, or not at all, and the user can enable, disable, go idle and
// reconfigure the plugin part-way through. Everything the plugin reaches for,
// including processes, file reads and writes, the focused window, the idle
// monitor and the clock, is answered by test/shell/harness.qml only when this
// test says so, so an ordering that fails here is one that replays exactly.
//
// Pass 1 covered the gate, pass 2 the write queue and config reloads. Pass 3
// adds the two things that move the clock out from under all of it: an idle
// stretch, where counting must stop and must not backfill when input returns,
// and midnight, where the plugin settles up the day that ended and then holds
// the new one back until its file has been read.
//
// concurrency stays 1 on purpose. The shell runs the plugin in one QML event
// loop, so two of its handlers never run at once; what varies in the field is
// the order events arrive in, which is exactly what a step sequence explores.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { ShellHarness, type ProcKind, type Snap } from "./shell/host";
import { Model } from "./model";

const APPS = ["firefox", "code"];
// The title is stored in the day record and so rides in every write. One app's
// title carries multi-byte and astral characters and a lone surrogate, so each
// write's byte-counted framing is checked against text that is not ASCII.
const TITLES: Record<string, string> = { code: "code \u2014 caf\u00e9 \u{1F600} \ud800 window" };

// Arguments to the reset IPC call. Only a bare YYYY-MM-DD, "today" and
// "yesterday" are meant to work; the rest must be refused outright, because
// whatever this call accepts is handed to a command that deletes files.
const RESET_ARGS = [
  "today",
  "yesterday",
  "2026-03-13",
  "2026-02-30",
  "",
  "*",
  "../../../etc/passwd",
  "2026-03-14; rm -rf /",
  "$(whoami)",
  "2026-03-14\n2026-03-15",
] as const;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

// The plugin reads its settings off the live bar layout, so a reload is a new
// shell.json. The schema in manifest.json bounds every value; these are the
// in-range, out-of-range and structurally broken shapes a reload can take.
function dayBefore(key: string): string {
  const t = Date.parse(key + "T00:00:00Z") - 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

const CONFIGS = {
  plain: '{"bar":{"layout":{"left":[],"center":[],"right":[{"id":"nihalebr.wellbeing"}]}}}',
  fast: '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":2,"idleTimeoutSeconds":30,"historyDays":7}]}}}',
  slow: '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":30,"idleTimeoutSeconds":1800,"historyDays":400}]}}}',
  // Every value out of range or the wrong type.
  nonsense:
    '{"bar":{"layout":{"right":[{"id":"nihalebr.wellbeing","sampleSeconds":"banana","idleTimeoutSeconds":99999,"historyDays":-5,"showLabel":null}]}}}',
  // A section that is not a list, and one that is null.
  broken: '{"bar":{"layout":{"right":"not-a-list","left":null}}}',
  // The widget taken off the bar, and a config with no bar at all.
  unlisted: '{"bar":{"layout":{"left":[],"center":[],"right":[]}}}',
  bare: "{}",
  // Moved to another section, which is where the plugin has to find itself.
  moved: '{"bar":{"layout":{"left":[{"id":"nihalebr.wellbeing","sampleSeconds":12}],"right":[]}}}',
} as const;

type ConfigName = keyof typeof CONFIGS;

// A day file with a morning already in it: 2400s of firefox and 1200s of code,
// plus 600s credited to the screensaver by some earlier build. Model.parseDay
// recomputes the total from the rows and Service.stripIgnored drops the
// screensaver, so a load of this file must leave exactly 3600 seconds.
const MORNING_SECONDS = 3600;
const morningFor = (dayKey: string) =>
  JSON.stringify({
    date: dayKey,
    updated: dayKey + "T08:30:00.000Z",
    totalSeconds: 4200,
    switches: 7,
    apps: {
      firefox: { seconds: 2400, opens: 4, lastTitle: "a tab", name: "" },
      code: { seconds: 1200, opens: 3, lastTitle: "a file", name: "" },
      "org.omarchy.screensaver": { seconds: 600, opens: 1, lastTitle: "", name: "" },
    },
    bins: [0, 0, 0, 0, 0, 0, 0, 0, 1800, 1800, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  });

type Act =
  | { op: "enable" }
  | { op: "disable" }
  // The maintenance sweep's verdict: 0 = the dir is ours and swept,
  // 3 = it is a symlink or not ours, so the plugin must stay off it.
  | { op: "maint"; code: number }
  | { op: "replay" }
  // Today's file came back, or could not be read (no file yet, unreadable).
  | { op: "load"; ok: boolean; prior: boolean }
  // One sampling interval of the user actually using a window.
  | { op: "use"; appId: string; seconds: number }
  // Time passing with no sample: a gap, a stretch away from the machine, or
  // the run-up to midnight.
  | { op: "wait"; seconds: number; why: "gap" | "to-midnight" | "across-midnight" }
  | { op: "idle"; value: boolean }
  | { op: "flush" }
  | { op: "write"; code: number }
  | { op: "webapps" }
  // The plugin's IPC entry points, as `qs ipc call` reaches them.
  | { op: "ipc"; call: "status" | "flush" | "dir" }
  // `reset` is the only one that takes an argument, and the only one that
  // deletes anything, so what it accepts matters.
  | { op: "reset"; day: string }
  // The shell's belt-and-braces timer: if the sweep, the replay or the file
  // read stall, it brings the service up anyway so the bar and IPC are not
  // stuck loading. It deliberately does NOT declare today's file read, so it
  // opens the one window where `ready` is true and `todayLoaded` is false.
  | { op: "stall" }
  | { op: "config"; name: ConfigName };

// What the step about to run started from, so `check` can judge what that step
// did, plus a high-water mark the snapshot cannot provide.
interface State {
  instance: number;
  resetAccepted: boolean;
  resetDays: string[];
  // Labels earned while judging a reply. `collect` is only callable from
  // `check`, and `check` cannot write state, so a reply stages its labels here
  // and the next `act` clears them.
  pending: string[];
  trackedHigh: number;
  // The most this instance could legitimately be holding: every second the
  // test let the clock run while the session was not idle, plus whatever came
  // off disk. The plugin cannot have counted more than that, whatever it does
  // with the time, so this bounds counting from above without restating the
  // rules it counts by.
  allowance: number;
  prev: {
    op: string;
    total: number;
    idle: boolean;
    ready: boolean;
    loaded: boolean;
    dayKey: string;
    instance: number;
    seconds: number;
    resets: number;
    resetKeys: number;
    // The write retry backoff as this step found it, and the exit code a
    // `write` step settles the writer with.
    code: number;
    failures: number;
    skip: number;
    writeSpawns: number;
  };
}

const sumDays = (totals: Record<string, number>) =>
  Object.values(totals).reduce((n, s) => n + s, 0);

const service = host<ShellHarness, Act, string, Snap>({
  open: async () => {
    const h = new ShellHarness();
    await h.start();
    return h;
  },
  act: async (h, a) => {
    switch (a.op) {
      case "enable":
        return (await h.send({ op: "enable" })).reply;
      case "disable":
        return (await h.send({ op: "disable" })).reply;
      case "maint":
        return (await h.send({ op: "settle", kind: "wellbeing-maint", code: a.code })).reply;
      case "replay":
        return (await h.send({ op: "settle", kind: "wellbeing-replay", code: 0 })).reply;
      case "load": {
        const key = (await h.send({ op: "observe" })).snap.todayKey;
        return (await h.send({ op: "answer", ok: a.ok, body: a.prior ? morningFor(key) : "" })).reply;
      }
      case "flush":
        return (await h.send({ op: "fire", role: "flush" })).reply;
      case "write":
        return (await h.send({ op: "settle", kind: "wellbeing-write", code: a.code })).reply;
      case "webapps":
        // The scan reports "host<TAB>name" for each installed web app.
        return (
          await h.send({
            op: "settle",
            kind: "wellbeing-webapp-scan",
            code: 0,
            out: "youtube.com\tYouTube\ngithub.com\tGitHub\n",
          })
        ).reply;
      case "stall":
        return (await h.send({ op: "fire", role: "readyFallback" })).reply;
      case "ipc":
        return (await h.send({ op: "ipc", name: a.call })).reply;
      case "reset":
        return (await h.send({ op: "ipc", name: "reset", arg: a.day })).reply;
      case "config":
        return (await h.send({ op: "config", json: CONFIGS[a.name] })).reply;
      case "idle":
        return (await h.send({ op: "idle", value: a.value })).reply;
      case "wait":
        return (await h.send({ op: "tick", seconds: a.seconds })).reply;
      case "use": {
        // Focus a window, let one sampling interval pass, and let the sample
        // timer fire: the three things that together make the plugin credit
        // time, and the shortest sequence that can credit it too early.
        //
        // The first sample settles whatever was already outstanding. A sample
        // credits the time since the previous one, so without this the
        // interval would arrive on top of any gap a preceding `wait` left,
        // and what this step itself counted could not be told apart from what
        // it inherited. The total after settling is reported back as the
        // baseline to measure this step against.
        await h.send({ op: "focus", appId: a.appId, title: TITLES[a.appId] ?? a.appId + " window" });
        const settled = await h.send({ op: "fire", role: "sample" });
        await h.send({ op: "tick", seconds: a.seconds });
        await h.send({ op: "fire", role: "sample" });
        return String(settled.snap.todayTotal);
      }
    }
  },
  observe: async (h) => (await h.send({ op: "observe" })).snap,
  close: async (h) => {
    await h.stop();
  },
});

export default test<Act, State, { service: typeof service }>({
  id: "service-lifecycle",
  maxSteps: 30,
  hosts: { service },
  // Thresholds sit well under the shares a 200-run pass reports, so they catch
  // the test going vacuous (a changed weight, a gate that stops opening)
  // without failing on ordinary variation.
  cover: {
    "queue-drained": 4,
    "credit-during-write": 2,
    "write-requeued": 2,
    "write-again": 1,
    "clamped-settings": 30,
    "dir-refused": 5,
    "idle-stretch": 4,
    "returned-from-idle": 10,
    "midnight-crossed": 3,
    "reset-accepted": 4,
    "reset-refused": 4,
    "status-after-load": 4,
    "disable-with-timers": 4,
    "write-backoff-skipped": 0.5,
  },
  state: () => ({
    instance: -1,
    resetAccepted: false,
    resetDays: [],
    pending: [],
    trackedHigh: 0,
    allowance: 0,
    prev: {
      op: "",
      total: 0,
      idle: false,
      ready: false,
      loaded: false,
      dayKey: "",
      instance: -1,
      seconds: 0,
      resets: 0,
      resetKeys: 0,
      code: 0,
      failures: 0,
      skip: 0,
      writeSpawns: 0,
    },
  }),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.service;
    const out: Choice<Act>[] = [];

    if (!s.enabled) {
      out.push(choice<Act>({ op: "enable" }, 4));
      return out;
    }

    out.push(choice<Act>({ op: "disable" }));
    // Weighted up while a writer is in flight: crediting time against a day
    // whose write is already on the wire is the ordering that has to hold, and
    // the window it happens in is only as wide as the writer's own run.
    for (const appId of APPS)
      out.push(
        choice<Act>({ op: "use", appId, seconds: Math.max(1, s.sampleSeconds) }, s.writeRunning ? 4 : 2),
      );
    // Weighted up: a flush arriving while a writer runs, and the flush that
    // picks the work back up after one fails, are the orderings under test.
    // It also has to be likely enough that the queue sometimes drains fully.
    // Weighted up again after a failure, so that runs of failed writes reach
    // the ticks the retry backoff lets pass.
    out.push(choice<Act>({ op: "flush" }, s.writeFailures > 0 ? 14 : 7));
    for (const name of Object.keys(CONFIGS) as ConfigName[])
      out.push(choice<Act>({ op: "config", name }));

    // Going away from the machine and coming back.
    out.push(choice<Act>({ op: "idle", value: !s.idle }, s.idle ? 3 : 2));
    // Two gap lengths, either side of the ceiling the plugin puts on a single
    // credit (2.5 sampling intervals). A long gap it refuses to account for
    // outright; a short one it could account for and must still not credit
    // when the session was idle through it. Only the short one can show a
    // backfill, so a test with just the long one is blind to it.
    // Weighted up while idle, because that is the state the gap matters in:
    // a sample resets the clock it is measured from, so a `use` during an
    // idle stretch wipes the very gap that returning from idle must not
    // credit. Without this the return path is reached often and almost never
    // with anything outstanding to backfill.
    out.push(choice<Act>({ op: "wait", seconds: 3, why: "gap" }, s.idle ? 8 : 2));
    out.push(choice<Act>({ op: "wait", seconds: 300, why: "gap" }, 1));

    // The run-up to midnight and the crossing itself. The first lands the
    // clock so that the next sampling interval straddles midnight, which is
    // the case the plugin files under the day the interval started in; the
    // second jumps over midnight with no sample in between.
    const secondsToMidnight = Math.floor((DAY_MS - (s.busNow % DAY_MS)) / 1000);
    const runUp = secondsToMidnight - Math.max(1, s.sampleSeconds) + 1;
    if (runUp > 0) out.push(choice<Act>({ op: "wait", seconds: runUp, why: "to-midnight" }, 2));
    out.push(choice<Act>({ op: "wait", seconds: secondsToMidnight + 1, why: "across-midnight" }, 1));

    // Answer whatever the plugin is actually waiting on. Offering a reply to
    // something that is not pending only burns a step.
    const running = (k: ProcKind) => s.running.includes(k);
    if (running("wellbeing-maint")) {
      out.push(choice<Act>({ op: "maint", code: 0 }, 5));
      out.push(choice<Act>({ op: "maint", code: 3 }));
    }
    if (running("wellbeing-replay")) out.push(choice<Act>({ op: "replay" }, 3));
    if (running("wellbeing-write")) {
      out.push(choice<Act>({ op: "write", code: 0 }, 13));
      // Weighted up once a write has failed: the retry backoff only shows
      // after failures in a row, and an outage is a run of them.
      out.push(choice<Act>({ op: "write", code: 1 }, s.writeFailures > 0 ? 10 : 5));
    }
    if (running("wellbeing-webapp-scan")) out.push(choice<Act>({ op: "webapps" }, 2));
    if (s.pendingRead !== "") {
      out.push(choice<Act>({ op: "load", ok: true, prior: false }, 2));
      out.push(choice<Act>({ op: "load", ok: true, prior: true }, 3));
      out.push(choice<Act>({ op: "load", ok: false, prior: false }));
    }
    if (!s.ready) out.push(choice<Act>({ op: "stall" }, 2));

    // A status reply is only worth cross-checking once the day is loaded and
    // there is something for it to disagree with, so it is weighted for that.
    for (const call of ["status", "flush", "dir"] as const)
      out.push(choice<Act>({ op: "ipc", call }, call === "status" && s.todayLoaded ? 8 : 1));
    // What the user can type after `qs ipc call nihalebr.wellbeing reset`: the
    // two words the plugin understands, a literal key, a date that does not
    // exist, and arguments that try to get out of the date format altogether.
    for (const day of RESET_ARGS) out.push(choice<Act>({ op: "reset", day }));

    return out;
  },
  act(w, a) {
    const s = w.snapshots.service;
    const tracked = sumDays(s.dayTotals);
    if (w.state.pending.length > 0) w.state.pending = [];

    if (s.instances !== w.state.instance) {
      // A fresh instance starts from an empty record.
      w.state.instance = s.instances;
      w.state.trackedHigh = tracked;
      w.state.allowance = tracked;
      w.state.resetAccepted = false;
      w.state.resetDays = [];
    } else if (w.state.resetAccepted) {
      // A reset is the user asking for a day to be thrown away, so the floor
      // under the recorded total moves down with it. Rebased on the step after
      // the accepted reset, and `check` stands the monotonic assertion down for
      // that one step only, so every other step still has to hold its ground.
      //
      // `allowance` is deliberately left alone: it is how much waking time has
      // gone by, which a delete does not undo. Clamping it to the surviving
      // total made the ceiling too low and failed a correct plugin.
      w.state.trackedHigh = tracked;
      w.state.resetAccepted = false;
    } else if (tracked > w.state.trackedHigh) {
      w.state.trackedHigh = tracked;
    }

    // Time only becomes countable when the clock runs with the session awake.
    if ((a.op === "use" || a.op === "wait") && !s.idle) w.state.allowance += a.seconds;
    // A loaded day file brings its own seconds with it.
    if (a.op === "load" && a.ok && a.prior) w.state.allowance += MORNING_SECONDS;

    // Remember what this step is starting from, so `check` can judge it.
    w.state.prev = {
      op: a.op,
      total: s.todayTotal,
      idle: s.idle,
      ready: s.ready,
      loaded: s.todayLoaded,
      dayKey: s.todayKey,
      instance: s.instances,
      seconds: a.op === "use" || a.op === "wait" ? a.seconds : 0,
      resets: s.detached["wellbeing-reset"] ?? 0,
      resetKeys: s.detachedResetKeys.length,
      code: a.op === "write" ? a.code : 0,
      failures: s.writeFailures,
      skip: s.flushTicksToSkip,
      writeSpawns: s.spawns["wellbeing-write"] ?? 0,
    };

    w.hosts.service.send(a);
  },
  reply(w, sent, reply) {
    // `status` is the plugin's own account of itself, which is what anyone
    // debugging it reads. It is computed from the state this step started
    // from, and nothing about a status call changes that state, so it has to
    // match it exactly.
    if (sent.action.op === "ipc" && sent.action.call === "status") {
      const before = w.snapshots.service;
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = JSON.parse(String(reply)) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
      assert(parsed !== null, "ipc-status-is-json", `status returned ${String(reply).slice(0, 80)}`);
      if (parsed) {
        if (before.todayLoaded) w.state.pending.push("status-after-load");
        expect(parsed.ready, "ipc-status-ready-agrees").toEqual(before.ready);
        expect(parsed.idle, "ipc-status-idle-agrees").toEqual(before.idle);
        expect(parsed.todayKey, "ipc-status-day-agrees").toEqual(before.todayKey);
        expect(parsed.todayTotalSeconds, "ipc-status-total-agrees").toEqual(before.todayTotal);
        expect(parsed.sampleSeconds, "ipc-status-interval-agrees").toEqual(before.sampleSeconds);
        expect(parsed.stateDir, "ipc-status-dir-agrees").toEqual(before.stateDir);
      }
    }

    if (sent.action.op === "ipc" && sent.action.call === "dir")
      expect(String(reply), "ipc-dir-is-the-state-dir").toEqual(w.snapshots.service.stateDir);

    // Only a real date may reach the delete command. Anything else is refused
    // before one is built.
    if (sent.action.op === "reset") {
      const accepted = String(reply) === "ok";
      // An empty argument means today, the same as "today" (Service.qml:447).
      const legal =
        DATE_KEY.test(sent.action.day) ||
        sent.action.day === "today" ||
        sent.action.day === "yesterday" ||
        sent.action.day === "";
      if (!legal) {
        w.state.pending.push("reset-refused");
        expect(String(reply), "reset-refuses-what-is-not-a-date").toEqual("bad-date");
      }
      if (accepted) {
        w.state.pending.push("reset-accepted");
        w.state.resetAccepted = true;
        // The plugin is not asked to keep a day the user deleted, so the
        // rollover assertions step around it from here on.
        const today = w.state.prev.dayKey;
        const gone = sent.action.day === "yesterday" ? dayBefore(today)
          : sent.action.day === "today" || sent.action.day === "" ? today
          : sent.action.day;
        if (!w.state.resetDays.includes(gone)) w.state.resetDays.push(gone);
      }
    }
    // `use` reports the total once the outstanding gap has been settled, which
    // is the baseline this step's own interval is measured against.
    if (sent.action.op === "use") {
      const settled = parseInt(String(reply), 10);
      if (Number.isFinite(settled)) w.state.prev.total = settled;
    }
  },
  check(w) {
    // Labels staged while judging this step's reply. `check` is read-only, so
    // `act` clears the list on the way into the next step.
    for (const label of w.state.pending) w.collect(label);

    const s = w.snapshots.service;
    const p = w.state.prev;
    const tracked = sumDays(s.dayTotals);
    // Only compare against the previous step when it was the same instance; a
    // disable and a fresh enable share nothing.
    const sameRun = s.enabled && s.instances === p.instance;
    const sameDay = sameRun && s.todayKey === p.dayKey;

    // ---- the startup gate

    // The sweep decides whether the state dir may be touched at all. Until it
    // has, no writer is spawned, no day file is read, and no detached command
    // is handed the dir.
    assert(
      s.touchesBeforeReady === 0,
      "nothing-before-verified-dir",
      `${s.touchesBeforeReady} read(s)/write(s) reached the state dir before the maintenance sweep verified it`,
    );

    // Today's record is off limits until the file behind it has been read back.
    // After midnight that applies again to the new day, which is why the
    // rollover clears todayLoaded.
    if (!s.todayLoaded) expect(s.todayTotal, "no-credit-before-load").toEqual(0);

    // ---- the write queue

    // The plugin tells its writer how many records to expect on argv, then
    // streams exactly that many on stdin, each framed by its UTF-8 byte count,
    // and closes the pipe. A second dispatch onto a writer that is already
    // running would leave the stream short, a byte count that disagrees with
    // the pipe would make the writer refuse the record, and an unclosed stdin
    // would leave a short writer waiting rather than failing.
    expect(s.writeMismatches, "write-stdin-framed-and-closed").toEqual(0);

    // `writingKeys` is the list of keys handed to the running writer, and the
    // list a failed write re-queues from. Left behind with no writer running,
    // it would re-queue those keys the next time any write failed.
    if (!s.writeRunning) expect(s.writingKeys.length, "no-queue-without-writer").toEqual(0);

    // Every second the plugin holds, for every day it holds one for, is either
    // already written or still queued to be. A key dropped from `dirty`
    // without being written, or re-queued and then forgotten, leaves memory
    // ahead of disk with nothing left to flush. The day midnight just ended is
    // the one most at risk, which is why this covers every day, not only
    // today.
    //
    // Not asserted when the sweep refused the dir: the plugin then drops
    // pending writes on purpose rather than respawn a doomed writer.
    if (s.enabled && !s.dirRejected) {
      for (const [key, held] of Object.entries(s.dayTotals)) {
        // A day whose file has not been read back yet holds nothing worth
        // writing, and the plugin deliberately keeps it out of the queue.
        if (key === s.todayKey && !s.todayLoaded) continue;
        const queued = s.dirtyKeys.includes(key) || s.writingKeys.includes(key);
        const onDisk = (s.persistedDays[key] ?? 0) === held;
        assert(
          queued || onDisk,
          "credited-time-is-written-or-queued",
          `${key} holds ${held}s, disk holds ${s.persistedDays[key]}s, and nothing is queued`,
        );
        if (onDisk && !queued && held > 0) w.collect("queue-drained");
      }
    }

    // ---- the write retry backoff

    // A failed write pushes the timer's next attempt out (15 s doubling to a
    // 5 minute cap) and a successful one, from any path, brings the 15 s
    // cadence straight back. The queue itself is untouched by any of this;
    // `credited-time-is-written-or-queued` above holds through the backoff.
    const cap = Model.writeRetrySkips(s.writeFailures);
    assert(
      s.flushTicksToSkip >= 0 && s.flushTicksToSkip <= cap && cap < Model.WRITE_RETRY_MAX_TICKS,
      "write-backoff-within-cap",
      `skipping ${s.flushTicksToSkip} flush ticks after ${s.writeFailures} failure(s), cap ${cap}`,
    );
    if (sameRun && p.op === "write" && p.code === 0) {
      expect(s.writeFailures, "a-successful-write-clears-the-failure-count").toEqual(0);
      expect(s.flushTicksToSkip, "a-successful-write-restores-the-cadence").toEqual(0);
    }
    if (sameRun && p.op === "write" && p.code !== 0) {
      expect(s.writeFailures, "a-failed-write-is-counted").toEqual(p.failures + 1);
      expect(s.flushTicksToSkip, "a-failed-write-backs-off").toEqual(Model.writeRetrySkips(p.failures + 1));
    }
    // A flush tick inside the backoff window only counts down. It spawns no
    // writer and queues no follow-up.
    if (sameRun && p.op === "flush" && p.skip > 0) {
      w.collect("write-backoff-skipped");
      expect(s.flushTicksToSkip, "a-backed-off-tick-counts-down").toEqual(p.skip - 1);
      expect(s.spawns["wellbeing-write"] ?? 0, "a-backed-off-tick-spawns-nothing").toEqual(p.writeSpawns);
    }

    if (s.enabled && s.writeRunning && s.dirtyKeys.length > 0) w.collect("credit-during-write");
    if (s.lastWriteFailed) w.collect("write-requeued");
    if (s.writeAgain) w.collect("write-again");
    if (s.dirRejected) w.collect("dir-refused");

    // ---- counting

    // A sampling interval of real use adds exactly that many seconds on top of
    // whatever was already settled. This is the positive side of the gate
    // assertions: time is not merely never over-counted, it is actually
    // counted.
    if (sameDay && p.op === "use" && p.ready && p.loaded && !p.idle)
      expect(s.todayTotal, "a-sampling-interval-is-credited").toEqual(p.total + p.seconds);

    // Nothing is counted while the session is idle, however long the clock
    // runs on.
    if (sameDay && p.op === "use" && p.idle)
      expect(s.todayTotal, "no-credit-while-idle").toEqual(p.total);

    // Crossing the idle line credits nothing in either direction. Going away
    // drops the part-finished chunk rather than guessing at it, and coming
    // back does not backfill the stretch that just passed. The bound below
    // cannot see this on its own: a single long gap while awake buys enough
    // slack to hide a few seconds of backfill, so the transition needs
    // checking where it happens.
    if (sameDay && p.op === "idle") {
      // Returning from idle with a gap outstanding is the case that matters;
      // the threshold keeps the weights above from drifting away from it.
      if (p.idle) w.collect("returned-from-idle");
      expect(s.todayTotal, "idle-transitions-credit-nothing").toEqual(p.total);
    }

    // Over the whole run, the plugin cannot hold more than the waking time
    // that has passed. This is the loose backstop against gross over-counting:
    // a chunk credited twice, or one too long to account for counted anyway.
    if (s.enabled && s.instances === w.state.instance)
      assert(
        tracked <= w.state.allowance,
        "counted-time-never-exceeds-waking-time",
        `the plugin holds ${tracked}s but only ${w.state.allowance}s of waking time has passed`,
      );

    if (s.idle) w.collect("idle-stretch");

    // ---- the midnight rollover

    if (sameRun && s.todayKey !== p.dayKey) {
      w.collect("midnight-crossed");
      // The day that just ended keeps what it had. creditElapsed files each
      // chunk under the date of its own timestamp, so a sample straddling
      // midnight belongs to the day it started in and must still be there.
      // A day the user deleted, with nothing counted since, has no record to
      // keep. Time counted after the delete is held to the same rule as any.
      const deletedAndEmpty = w.state.resetDays.includes(p.dayKey) && p.total === 0;
      assert(
        s.dayTotals[p.dayKey] !== undefined || deletedAndEmpty,
        "ended-day-survives-rollover",
        `${p.dayKey} vanished from the record when the day changed`,
      );
      assert(
        (s.dayTotals[p.dayKey] ?? 0) >= p.total,
        "ended-day-keeps-its-seconds",
        `${p.dayKey} held ${p.total}s before midnight and ${s.dayTotals[p.dayKey]}s after`,
      );
    }

    // ---- what disabling leaves behind

    // A disabled plugin leaves none of its timers behind. The harness walks the
    // service's own children, which is every Timer the plugin declares and the
    // only kind it creates (Service.qml declares four and calls no object
    // factory). A timer parented to something outside the service would escape
    // this walk, and QML exposes no way to enumerate another object's children,
    // so that one case is checked by reading the code rather than here.
    // Every timer the plugin drives has to be one the harness found and
    // stopped. If a future edit parents one somewhere other than the service,
    // the walk stops finding it, it runs on real wall-clock time, and the
    // assertion below that it was cleaned up would quietly stop meaning
    // anything. This is what keeps that from happening unnoticed.
    if (s.enabled && s.instances === p.instance)
      expect(s.timerRoles, "the-four-declared-timers-are-held").toEqual([
        "flush",
        "readyFallback",
        "sample",
        "webAppScan",
      ]);

    if (!s.enabled) {
      if (p.op === "disable") w.collect("disable-with-timers");
      expect(s.orphanedTimers, "disable-leaves-no-timers").toEqual(0);
      expect(s.orphanedRunningTimers, "disable-leaves-no-armed-timers").toEqual(0);
    }

    // ---- the reset command

    // Whatever the IPC caller typed, the command that deletes files is only
    // ever handed a plain date. This is the assertion that the argument never
    // reaches a command line unvalidated; the reply assertion above covers the
    // answer the caller gets.
    for (const key of s.detachedResetKeys)
      assert(
        DATE_KEY.test(key),
        "reset-argv-carries-only-a-date",
        `a reset command was handed ${JSON.stringify(key)}`,
      );

    // When the sweep refused the dir the plugin stays off it entirely, deletes
    // included.
    if (s.dirRejected && p.op === "reset" && sameRun)
      expect(s.detachedResetKeys.length, "no-reset-after-dir-refused").toEqual(p.resetKeys);

    // ---- config reloads

    // manifest.json bounds every setting. Whatever the live config says, and
    // whether or not the widget is even on the bar, the values the plugin runs
    // on stay inside those bounds.
    if (s.enabled) {
      assert(
        s.sampleSeconds >= 2 && s.sampleSeconds <= 30,
        "sample-interval-within-schema",
        `sampleSeconds is ${s.sampleSeconds}, outside 2..30`,
      );
      assert(
        s.idleTimeoutSeconds >= 30 && s.idleTimeoutSeconds <= 1800,
        "idle-timeout-within-schema",
        `idleTimeoutSeconds is ${s.idleTimeoutSeconds}, outside 30..1800`,
      );
      assert(
        s.historyDays >= 7 && s.historyDays <= 400,
        "history-window-within-schema",
        `historyDays is ${s.historyDays}, outside 7..400`,
      );
      // The nonsense config asks for sampleSeconds "banana", idleTimeout
      // 99999 and historyDays -5; these are what the plugin clamped them to.
      if (s.idleTimeoutSeconds === 1800 || s.historyDays === 7) w.collect("clamped-settings");
    }

    // A load of the morning file lands exactly the seconds its rows add up to,
    // with the screensaver's dropped.
    if (s.enabled && s.todayLoaded)
      assert(
        s.todayTotal !== MORNING_SECONDS + 600,
        "ignored-apps-dropped-on-load",
        "the screensaver's seconds survived the load",
      );

    // Tracked time only ever grows while an instance lives. A reload, a layout
    // change, an idle stretch and midnight all leave it alone, and midnight is
    // why this counts every day rather than today's figure.
    if (s.enabled && s.instances === w.state.instance)
      // An accepted reset is a deliberate delete, so the floor moves down with
      // it for this step alone. `resetAccepted` is set in `reply` and cleared by
      // the next `act`, so the exemption cannot stretch past one step.
      assert(
        tracked >= w.state.trackedHigh || w.state.resetAccepted,
        "tracked-time-never-drops",
        `tracked time fell from ${w.state.trackedHigh}s to ${tracked}s`,
      );
  },
});
