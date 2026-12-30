// The channel between a tear host and a QML harness process.
//
// One QML process per trial. tear sends a command, the harness carries it out
// and answers with the command's reply plus a snapshot of the plugin at rest.
// Nothing here interprets plugin behaviour — it only builds the engine, starts
// the process, and moves commands and snapshots over a loopback HTTP channel.
//
// host.ts (Service.qml) and widget-host.ts (BarWidget.qml) both sit on this.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const QML_MODULES = fileURLToPath(new URL("./qmlmods", import.meta.url));
const ENGINE_DIR = fileURLToPath(new URL("./engine", import.meta.url));
const ENGINE = `${ENGINE_DIR}/build/tear-wellbeing-host`;

/** Builds the test engine host on first use. See engine/main.cpp for why the
 *  stock `qml` tool will not do. */
export function ensureEngine(): void {
  if (existsSync(ENGINE)) return;
  const conf = Bun.spawnSync(["cmake", "-S", ENGINE_DIR, "-B", `${ENGINE_DIR}/build`, "-DCMAKE_BUILD_TYPE=Release"]);
  const build = conf.success
    ? Bun.spawnSync(["cmake", "--build", `${ENGINE_DIR}/build`, "-j4"])
    : conf;
  if (!existsSync(ENGINE))
    throw new Error(
      "could not build the test QML engine host (needs cmake and Qt6 Gui/Qml development files):\n" +
        new TextDecoder().decode(build.stderr ?? new Uint8Array()),
    );
}

export interface Answer<S> {
  reply: string;
  snap: S;
}

interface Waiter<S> {
  resolve: (r: Answer<S>) => void;
  reject: (e: Error) => void;
}

/** One QML process plus the channel to it. `C` is the harness's command union
 *  and `S` its snapshot shape. */
export class Channel<C extends { op: string }, S> {
  private server: ReturnType<typeof Bun.serve> | null = null;
  private proc: Bun.Subprocess | null = null;
  private queued: (C & { id: number })[] = [];
  private pollers: ((c: unknown) => void)[] = [];
  private waiting = new Map<number, Waiter<S>>();
  private nextId = 1;
  private diagnostics: string[] = [];
  private dead = false;

  /** @param harness absolute path to the harness .qml this channel drives. */
  constructor(private readonly harness: string) {}

  async start(): Promise<void> {
    ensureEngine();
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      idleTimeout: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/next") {
          const cmd = this.queued.shift();
          if (cmd) return Response.json(cmd);
          // Hold the poll open until a command arrives, so the harness is not
          // spinning while tear decides what to do next.
          const held = await new Promise<unknown>((resolve) => {
            const t = setTimeout(() => resolve(null), 5000);
            this.pollers.push((c) => {
              clearTimeout(t);
              resolve(c);
            });
          });
          return held === null ? new Response(null, { status: 204 }) : Response.json(held);
        }
        if (path === "/result") {
          const body = (await req.json()) as
            | { id: number; ok: true; reply: string; snap: S }
            | { id: number; ok: false; error: string };
          const w = this.waiting.get(body.id);
          this.waiting.delete(body.id);
          if (w) {
            if (body.ok) w.resolve({ reply: body.reply, snap: body.snap });
            else w.reject(new Error(`harness: ${body.error}`));
          }
          return new Response("ack");
        }
        return new Response("?", { status: 404 });
      },
    });

    const url = `http://127.0.0.1:${this.server.port}`;
    this.proc = Bun.spawn([ENGINE, QML_MODULES, this.harness, url], {
      env: {
        ...process.env,
        QT_FORCE_STDERR_LOGGING: "1",
        QT_QPA_PLATFORM: "offscreen",
        // The plugin files time under the local day, so the day key and the
        // hourly bins depend on the zone. Pinned, or a trial would replay
        // differently on a machine in another one.
        TZ: "UTC",
      },
      stdout: "ignore",
      stderr: "pipe",
    });
    this.drainDiagnostics();
  }

  /** The plugin's own console output, which a failure report can quote. */
  private async drainDiagnostics(): Promise<void> {
    const stream = (this.proc as { stderr: ReadableStream }).stderr;
    const reader = stream.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const line of dec.decode(value).split("\n")) {
          const t = line.trim();
          if (t) this.diagnostics.push(t);
        }
      }
    } catch {
      // The process went away; whatever was collected still stands.
    }
  }

  send(cmd: C): Promise<Answer<S>> {
    if (this.dead) return Promise.reject(new Error("harness: process is gone"));
    const id = this.nextId++;
    const full = { ...cmd, id };
    return new Promise<Answer<S>>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      const poller = this.pollers.shift();
      if (poller) poller(full);
      else this.queued.push(full);
      setTimeout(() => {
        if (this.waiting.delete(id))
          reject(new Error(`harness: no answer to ${cmd.op} within 15s${this.tail()}`));
      }, 15000);
    });
  }

  private tail(): string {
    const last = this.diagnostics.slice(-6);
    return last.length ? `\n  qml: ${last.join("\n  qml: ")}` : "";
  }

  /** Whatever the plugin logged — a refused state dir, a failed write. */
  logs(): string[] {
    return this.diagnostics.slice();
  }

  async stop(): Promise<void> {
    try {
      await this.send({ op: "quit" } as unknown as C);
    } catch {
      // Already gone.
    }
    this.dead = true;
    this.proc?.kill();
    await this.proc?.exited;
    this.server?.stop(true);
  }
}
