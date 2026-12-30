// The write retry backoff, end to end against the real Service.qml under the
// faked shell (test/shell/). A writer that keeps failing rewrites every queued
// day on each attempt, so the flush timer spaces its retries out: 15 s doubling
// to a 5 minute cap. One success brings the 15 s cadence back, and no key ever
// leaves the queue unwritten.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";
import { ShellHarness, type Snap } from "./shell/host";

propTest(
  "retry gaps double from one flush tick to a 20 tick (5 min) cap",
  property(gen.int({ min: -3, max: 10000 }), (n) => {
    const skips = Model.writeRetrySkips(n);
    if (n <= 0) expect(skips).toBe(0);
    else expect(skips).toBe(Math.min(2 ** Math.min(n - 1, 30), Model.WRITE_RETRY_MAX_TICKS) - 1);
    expect(skips).toBeGreaterThanOrEqual(0);
    expect(skips).toBeLessThan(Model.WRITE_RETRY_MAX_TICKS);
  }),
);

describe("Service.qml under a failing writer", () => {
  let h: ShellHarness;
  const writes = (s: Snap) => s.spawns["wellbeing-write"] ?? 0;

  beforeAll(async () => {
    h = new ShellHarness();
    await h.start();
    await h.send({ op: "enable" });
    await h.send({ op: "settle", kind: "wellbeing-maint", code: 0 });
    await h.send({ op: "settle", kind: "wellbeing-replay", code: 0 });
    // No file yet for today: the service starts the day empty.
    await h.send({ op: "answer", ok: false });
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  // Credit some time so today is dirty, then fire flush ticks until a writer
  // spawns, settling each with `code`. Returns how many ticks each took.
  async function ticksPerAttempt(attempts: number, code: number): Promise<number[]> {
    const gaps: number[] = [];
    for (let a = 0; a < attempts; a++) {
      await h.send({ op: "focus", appId: "firefox", title: "doc" });
      await h.send({ op: "fire", role: "sample" });
      await h.send({ op: "tick", seconds: 5 });
      await h.send({ op: "fire", role: "sample" });
      const before = writes((await h.send({ op: "observe" })).snap);
      let ticks = 0;
      for (;;) {
        ticks++;
        const s = (await h.send({ op: "fire", role: "flush" })).snap;
        if (writes(s) > before) break;
        expect(ticks).toBeLessThanOrEqual(Model.WRITE_RETRY_MAX_TICKS);
      }
      gaps.push(ticks);
      const done = (await h.send({ op: "settle", kind: "wellbeing-write", code })).snap;
      if (code !== 0) {
        // A failed write re-queues what it was sent.
        expect(done.dirtyKeys).toContain(done.todayKey);
        expect(done.lastWriteFailed).toBe(true);
      } else {
        expect(done.persistedToday).toBe(done.todayTotal);
      }
    }
    return gaps;
  }

  test("failed writes space out to the cap, and one success restores the 15 s cadence", async () => {
    expect(await ticksPerAttempt(2, 0)).toEqual([1, 1]);

    // Every attempt after a failure waits twice as long, up to 20 ticks.
    expect(await ticksPerAttempt(8, 1)).toEqual([1, 1, 2, 4, 8, 16, 20, 20]);
    let s = (await h.send({ op: "observe" })).snap;
    expect(s.writeFailures).toBe(8);
    expect(s.flushTicksToSkip).toBe(19);
    // Nothing was dropped: today is still queued after eight failures.
    expect(s.dirtyKeys).toContain(s.todayKey);

    const status = JSON.parse((await h.send({ op: "ipc", name: "status" })).reply);
    expect(status.writeFailures).toBe(8);
    expect(status.writeRetryWithinSeconds).toBe(300);

    // The `flush` IPC (the popup calls it on open) bypasses the backoff, and
    // its success clears it, so the very next tick writes again.
    s = (await h.send({ op: "ipc", name: "flush" })).snap;
    expect(s.writeRunning).toBe(true);
    s = (await h.send({ op: "settle", kind: "wellbeing-write", code: 0 })).snap;
    expect(s.writeFailures).toBe(0);
    expect(s.flushTicksToSkip).toBe(0);
    expect(s.persistedToday).toBe(s.todayTotal);
    expect(await ticksPerAttempt(3, 0)).toEqual([1, 1, 1]);
  }, 60_000);

  test("going idle writes straight away during a backoff", async () => {
    await ticksPerAttempt(4, 1);
    let s = (await h.send({ op: "observe" })).snap;
    expect(s.flushTicksToSkip).toBe(7);
    await h.send({ op: "focus", appId: "kitty", title: "shell" });
    await h.send({ op: "fire", role: "sample" });
    await h.send({ op: "tick", seconds: 5 });
    s = (await h.send({ op: "idle", value: true })).snap;
    expect(s.writeRunning).toBe(true);
    s = (await h.send({ op: "settle", kind: "wellbeing-write", code: 0 })).snap;
    expect(s.flushTicksToSkip).toBe(0);
    expect(s.dirtyKeys).toEqual([]);
    await h.send({ op: "idle", value: false });
  }, 60_000);

  test("shutdown still writes the payload during a backoff", async () => {
    await ticksPerAttempt(5, 1);
    let s = (await h.send({ op: "observe" })).snap;
    expect(s.flushTicksToSkip).toBe(15);
    const before = s.shutdownPayloads;
    await h.send({ op: "disable" });
    s = (await h.send({ op: "observe" })).snap;
    expect(s.shutdownPayloads).toBe(before + 1);
  }, 60_000);
});
