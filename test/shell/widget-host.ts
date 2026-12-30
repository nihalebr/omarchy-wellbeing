// Drives widget-harness.qml, which loads the real BarWidget.qml under a faked
// Omarchy bar host. Same channel as host.ts; what differs is the command set
// and the snapshot, because the widget is a reader with rendered state rather
// than a tracker with a write queue.
import { fileURLToPath } from "node:url";
import { Channel } from "./channel";

const HARNESS = fileURLToPath(new URL("./widget-harness.qml", import.meta.url));

export type Cmd =
  /** Create `count` widget instances, one per monitor, as the bar host does. */
  | { op: "mount"; count: number }
  | { op: "unmount" }
  /** Finish the oldest running reader of a kind. */
  | { op: "settle"; kind: ReadKind; code: number; out?: string }
  /** Finish every running reader of a kind, in spawn order. */
  | { op: "settleAll"; kind: ReadKind; code: number; out?: string }
  | { op: "fire"; index: number; role: TimerRole }
  /** Click the bar pill. `button` is a Qt.MouseButton. */
  | { op: "press"; index: number; button: number }
  | { op: "key"; index: number; name: KeyName; dx?: number }
  | { op: "ipc"; name: "toggle" | "open" | "close" | "status"; arg?: string }
  /** Replace the live shell.json, which is how a reload reaches the bar. */
  | { op: "config"; json: string }
  | { op: "screen"; width: number; height: number }
  /** Flip the bar between horizontal and vertical. */
  | { op: "vertical"; value: boolean }
  /** Whether `bar.shell.serviceFor` finds the tracking service at all. */
  | { op: "service"; value: boolean }
  | { op: "tick"; seconds: number }
  | { op: "observe" }
  | { op: "quit" };

/** The widget's own argv[3] labels for the three readers it spawns. */
export type ReadKind = "wellbeing-today" | "wellbeing-day" | "wellbeing-history";

/** 30s disk poll, 400ms post-flush re-read, 12s popup refresh. */
export type TimerRole = "poll" | "settle" | "popupTick";

export type KeyName = "close" | "move" | "activate" | "today";

/** One widget instance: what it resolved from the config, and what it draws. */
export interface WidgetSnap {
  showLabel: boolean;
  goalMinutes: number;
  historyDays: number;
  vertical: boolean;

  /** The glyph the widget declares for the bar. */
  barGlyph: string;
  /** Where it resolved its day files to. */
  stateDir: string;

  /** The string actually on the bar. */
  pillText: string;
  /** Whether the pill was told to draw itself as urgent. */
  pillActive: boolean;
  pillHasContent: boolean;
  pillTooltip: string;
  implicitWidth: number;

  todayKey: string;
  todayTotal: number;
  overGoal: boolean;
  /** A day record the widget could not parse must still be an empty day. */
  todayDataIsNull: boolean;
  todayDataKey: string;
  appRows: number;

  popupOpen: boolean;
  /** The panel's own `open`, which must agree with `popupOpen`. */
  panelOpen: boolean;
  panelContentWidth: number;
  panelContentHeight: number;
  selectedKey: string;

  timerRoles: string[];
}

export interface Snap {
  mounted: number;
  mounts: number;
  unmounts: number;
  /** Which bar section the live config puts the widget in, "" if off the bar. */
  section: string;
  onBar: boolean;
  /** The keys the layout entry carries, as the bar host would pass them. */
  settingsKeys: string[];
  widgets: WidgetSnap[];
  ipcHandlers: number;
  clocks: number;
  /** Timers still alive although the instance that declared them is gone. */
  orphanedTimers: number;
  orphanedRunningTimers: number;
  spawns: Record<string, number>;
  running: string[];
  /** Every day key a reader was pointed at, in spawn order. */
  readKeys: string[];
  /** The day keys each history read was handed, and the fake clock (epoch ms)
   *  when it was spawned. */
  historyReads: { at: number; keys: string[] }[];
  /** Every state dir a reader was pointed at. */
  readDirs: string[];
  /** The widget is a pure reader: these must stay at zero. */
  fileWrites: number;
  fileReads: number;
  detached: number;
  /** Times the widget asked the service to flush before drawing. */
  flushCalls: number;
  /** Whether the tracking service is reachable through the bar at all. */
  serviceLoaded: boolean;
  busNow: number;
}

export interface Reply {
  reply: string;
  snap: Snap;
}

/** One QML process plus the channel to it. */
export class WidgetHarness {
  private readonly channel = new Channel<Cmd & { id?: number }, Snap>(HARNESS);

  async start(): Promise<void> {
    await this.channel.start();
    // The first command also proves the harness came up and loaded
    // BarWidget.qml.
    await this.send({ op: "observe" });
  }

  send(cmd: Cmd): Promise<Reply> {
    return this.channel.send(cmd);
  }

  logs(): string[] {
    return this.channel.logs();
  }

  async stop(): Promise<void> {
    await this.channel.stop();
  }
}
