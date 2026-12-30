// Drives harness.qml, which loads the real Service.qml under a faked Omarchy
// shell. One QML process per trial, talking over the shared loopback channel in
// channel.ts: tear sends a command, the harness carries it out and answers with
// the plugin's state at rest. Nothing here interprets plugin behaviour — it
// only moves commands and snapshots.
import { fileURLToPath } from "node:url";
import { Channel } from "./channel";

const HARNESS = fileURLToPath(new URL("./harness.qml", import.meta.url));

export type Cmd =
  | { op: "enable" }
  | { op: "disable" }
  | { op: "settle"; kind: ProcKind; code: number; out?: string }
  | { op: "answer"; ok: boolean; body?: string }
  | { op: "fire"; role: TimerRole }
  | { op: "tick"; seconds: number }
  | { op: "focus"; appId: string; title?: string }
  | { op: "idle"; value: boolean }
  | { op: "config"; json: string }
  | { op: "ipc"; name: string; arg?: string }
  | { op: "observe" }
  | { op: "quit" };

export type ProcKind =
  | "wellbeing-maint"
  | "wellbeing-replay"
  | "wellbeing-write"
  | "wellbeing-webapp-scan";

export type TimerRole = "sample" | "flush" | "readyFallback" | "webAppScan";

export interface Snap {
  enabled: boolean;
  instances: number;
  destructions: number;
  timers: number;
  timerRoles: string[];
  /** Timers still alive although the instance that declared them is gone. */
  orphanedTimers: number;
  /** Orphaned timers that are also still armed. */
  orphanedRunningTimers: number;
  ready: boolean;
  todayLoaded: boolean;
  dirReady: boolean;
  dirRejected: boolean;
  tracking: boolean;
  /** The idle monitor's own state, which gates counting. */
  idle: boolean;
  todayKey: string;
  stateDir: string;
  todayTotal: number;
  sampleSeconds: number;
  idleTimeoutSeconds: number;
  historyDays: number;
  dirtyKeys: string[];
  trackedDays: string[];
  writeRunning: boolean;
  writeAgain: boolean;
  writingKeys: string[];
  lastWriteFailed: boolean;
  /** Writes that have failed in a row; 0 after any success. */
  writeFailures: number;
  /** Flush timer ticks the retry backoff will let pass before trying again. */
  flushTicksToSkip: number;
  spawns: Record<string, number>;
  running: string[];
  detached: Record<string, number>;
  /** The day key handed to each reset command, as it reached argv. */
  detachedResetKeys: string[];
  fileReads: number;
  fileWrites: number;
  pendingRead: string;
  shutdownPayloads: number;
  touchesBeforeReady: number;
  /** Write commands whose stdin was not exactly the declared number of well-framed
   *  records followed by a closed pipe, plus writes that reached no open stdin. */
  writeMismatches: number;
  /** Today's total as the last successful write recorded it; null if none. */
  persistedToday: number | null;
  /** Seconds the plugin holds for each day it has touched. */
  dayTotals: Record<string, number>;
  /** What the last successful write recorded for each of those days. */
  persistedDays: Record<string, number | null>;
  busNow: number;
  lastSampleAt: number;
}

export interface Reply {
  reply: string;
  snap: Snap;
}

/** One QML process plus the channel to it. */
export class ShellHarness {
  private readonly channel = new Channel<Cmd & { id?: number }, Snap>(HARNESS);

  async start(): Promise<void> {
    await this.channel.start();
    // The first command also proves the harness came up and loaded Service.qml.
    await this.send({ op: "observe" });
  }

  send(cmd: Cmd): Promise<Reply> {
    return this.channel.send(cmd);
  }

  /** Whatever the plugin logged — a refused state dir, a failed write. */
  logs(): string[] {
    return this.channel.logs();
  }

  async stop(): Promise<void> {
    await this.channel.stop();
  }
}
