// Pass 5 (model layer): sequences of credit / open / save / load against the
// real Model.js day-record API. `save` is what Service.pendingRecords does
// (JSON.stringify of the record) and `load` is what todayLoader does
// (Model.parseDay of the file text), so a trial is a session being written out
// and read back any number of times — "a shell restart mid-day must not lose
// the morning".
//
// concurrency stays 1: Model.js is synchronous and pure. The real overlap
// (a credit landing mid-write) lives in Service.qml, which needs Quickshell to
// run and so is out of reach from here.
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { loadModel } from "./model";

const KEY = "2026-03-14";
const APP_IDS = ["firefox", "code", "chrome-youtube.com__-Default"];

type Act =
  | { op: "credit"; appId: string; seconds: number; hour: number }
  | { op: "open"; appId: string }
  | { op: "save" }
  | { op: "load" };

interface Snap { total: number; recomputed: number; binSum: number; switches: number; rows: number }
interface App { M: ReturnType<typeof loadModel>; day: any; disk: string | null }
// Only what the record cannot tell us: what the test has credited, and what it
// believes reached "disk".
interface State { inMemory: number; onDisk: number | null }

const session = host<App, Act, null, Snap>({
  open: () => {
    const M = loadModel();
    return { M, day: M.emptyDay(KEY), disk: null };
  },
  act: (app, a) => {
    if (a.op === "credit") app.M.creditDay(app.day, a.appId, "", a.seconds, a.hour);
    else if (a.op === "open") app.M.registerOpen(app.day, a.appId);
    else if (a.op === "save") app.disk = JSON.stringify(app.day);
    else app.day = app.M.parseDay(app.disk === null ? "" : app.disk, KEY);
    return null;
  },
  observe: (app) => ({
    total: app.day.totalSeconds,
    recomputed: app.M.recomputeTotal(app.day),
    binSum: app.day.bins.reduce((n: number, b: number) => n + b, 0),
    switches: app.day.switches,
    rows: Object.keys(app.day.apps).length,
  }),
});

export default test<Act, State, { session: typeof session }>({
  id: "day-lifecycle",
  maxSteps: 12,
  hosts: { session },
  state: () => ({ inMemory: 0, onDisk: null }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "save" }),
      choice<Act>({ op: "load" }),
    ];
    for (const id of APP_IDS) {
      out.push(choice<Act>({ op: "credit", appId: id, seconds: 1 + (w.step % 5), hour: w.step % 24 }, 3));
      out.push(choice<Act>({ op: "open", appId: id }));
    }
    return out;
  },
  act(w, a) {
    if (a.op === "credit") w.state.inMemory += a.seconds;
    else if (a.op === "save") w.state.onDisk = w.state.inMemory;
    else if (a.op === "load") w.state.inMemory = w.state.onDisk === null ? 0 : w.state.onDisk;
    w.hosts.session.send(a);
  },
  check(w) {
    const s = w.snapshots.session;
    // Every second the test credited since the last load is still counted.
    expect(s.total, "total-matches-credits").toEqual(w.state.inMemory);
    // The headline total always agrees with the per-app rows behind it.
    expect(s.recomputed, "total-agrees-with-rows").toEqual(s.total);
    // The timeline never holds more than the day's total.
    assert(s.binSum <= s.total, "bins-within-total", `bins ${s.binSum} > total ${s.total}`);
  },
});
