// bin/omarchy-wellbeing: --list reads every day file through one jq, and the
// day view formats rows with builtins instead of a subshell per row. These
// pin the output to what the per-file / per-row version printed.
//
// Every run gets its own HOME *and* XDG_STATE_HOME under a fresh temp dir, so
// nothing here can see or touch the real ~/.local/state/omarchy/wellbeing.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";

const SCRIPT = process.env.WELLBEING_CLI ?? join(import.meta.dir, "..", "bin", "omarchy-wellbeing");
const ROOT = mkdtempSync(join(tmpdir(), "wellbeing-cli-"));
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

let homes = 0;
function makeHome(files: Record<string, string | Uint8Array>) {
  const home = join(ROOT, `home${homes++}`);
  const state = join(home, "state");
  const dir = join(state, "omarchy", "wellbeing");
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return { home, state, dir };
}

function run(h: { home: string; state: string }, args: string[], stdin?: string) {
  const r = Bun.spawnSync(["bash", SCRIPT, ...args], {
    env: { ...process.env, HOME: h.home, XDG_STATE_HOME: h.state },
    stdin: stdin === undefined ? "ignore" : new TextEncoder().encode(stdin),
  });
  return { out: r.stdout.toString(), err: r.stderr.toString(), code: r.exitCode };
}

test("--list totals every kind of day file the way the per-file reader did", () => {
  const h = makeHome({
    "2026-03-01.json": '{"apps":{"firefox":{"seconds":3725.9},"b":{"seconds":61}},"switches":4}',
    "2026-03-02.json": '{"apps":',                                  // truncated
    "2026-03-03.json": "",                                          // empty
    "2026-03-04.json": '{\n "apps": {"a": {"seconds": 4000}}\n}\n', // pretty-printed
    "2026-03-05.json": '{"apps":{"a\u001eb":{"seconds":5}}}',       // raw RS: invalid JSON
    "2026-03-06.json": '{"apps":{"a":{"seconds":-50},"b":{"seconds":20}}}',
    "2026-03-07.json": '{"apps":{"a":{"seconds":4}}}\u0000',        // NUL, dropped as bash did
    "2026-03-08.json": "[1,2]",
    "2026-03-09.json": '{"apps":{"a":{"seconds":"300"}}}',
    "odd\u001ename.json": '{"apps":{"a":{"seconds":7}}}',
    "odd\tname.json": '{"apps":{"a":{"seconds":8}}}',
  });
  mkdirSync(join(h.dir, "2026-03-10.json"));
  symlinkSync("2026-03-01.json", join(h.dir, "2026-03-11.json"));
  Bun.spawnSync(["mkfifo", join(h.dir, "2026-03-12.json")]);

  const r = run(h, ["--list"]);
  expect(r.code).toBe(0);
  expect(r.out).toBe(
    [
      "2026-03-01  1h 03m",
      "2026-03-02  0s",
      "2026-03-03  0s",
      "2026-03-04  1h 06m",
      "2026-03-05  0s",
      "2026-03-06  0s",
      "2026-03-07  4s",
      "2026-03-08  0s",
      "2026-03-09  0s",
      "odd\u001ename  7s",
      "odd\tname  8s",
      "",
    ].join("\n"),
  );
});

test("--list on an empty or missing state dir", () => {
  const empty = makeHome({});
  expect(run(empty, ["--list"])).toEqual({ out: "", err: "", code: 0 });
  const missing = { home: join(ROOT, "nohome"), state: join(ROOT, "nohome", "state") };
  const r = run(missing, ["--list"]);
  expect(r.code).toBe(0);
  expect(r.out).toBe(`No data yet (${missing.state}/omarchy/wellbeing)\n`);
});

test("day view and --bars rows", () => {
  const h = makeHome({
    "2026-03-01.json": JSON.stringify({
      switches: 9,
      apps: {
        "firefox": { seconds: 7300 },
        "org.example.my-cool__app": { seconds: 3600, name: "" },
        "chrome-web.whatsapp.com__-Default": { seconds: 125 },
        "x.café-über": { seconds: 61 },
        "glob.*star*": { seconds: 59 },
        "lead.  two  spaces ": { seconds: 30 },
        "named": { seconds: 1, name: "Explicit Name" },
        "": { seconds: 2 },
        "zero": { seconds: 0 },
      },
    }),
  });
  const plain = run(h, ["2026-03-01"]);
  expect(plain.code).toBe(0);
  expect(plain.out).toBe(
    "\u001b[1m2026-03-01\u001b[0m   3h 06m screen time   ·   8 apps   ·   9 switches\n\n" +
      "  Firefox                  2h 01m\n" +
      "  My Cool App              1h 00m\n" +
      "  web.whatsapp.com             2m\n" +
      "  Café Über                  1m\n" +
      "  *star*                      59s\n" +
      "  Two Spaces                  30s\n" +
      "  Desktop                      2s\n" +
      "  Explicit Name                1s\n",
  );
  const bars = run(h, ["2026-03-01", "--bars"]);
  expect(bars.code).toBe(0);
  expect(bars.out.split("\n").slice(2)).toEqual([
    "  Firefox                  2h 01m ########################",
    "  My Cool App              1h 00m sssssssssss".replace(/s/g, "#"),
    "  web.whatsapp.com             2m #",
    "  Café Über                  1m #",
    "  *star*                      59s #",
    "  Two Spaces                  30s #",
    "  Desktop                      2s #",
    "  Explicit Name                1s #",
    "",
  ]);
});

// test/cli-reference.bash holds the per-row helpers as they were before the
// builtin rewrite; the script's versions must agree with them on every input.
const REFERENCE = join(import.meta.dir, "cli-reference.bash");

// Source the script's functions (everything before the dispatch at the bottom),
// then answer NUL-separated inputs with "new\0reference\0" pairs.
function compare(fn: "fmt" | "name", inputs: string[]) {
  const h = makeHome({});
  const body =
    `source <(sed '/^case "\${1:-}" in$/,$d' "$1")\nsource "$2"\n` +
    `while IFS= read -r -d '' x; do\n` +
    (fn === "fmt"
      ? `  fmt_dur_to got "$x" 2>/dev/null; want=$(ref_fmt_dur "$x" 2>/dev/null) || :\n`
      : `  pretty_name got "$x"; want=$(ref_pretty_name "$x")\n`) +
    `  printf '%s\\0%s\\0' "$got" "$want"\ndone`;
  const r = Bun.spawnSync(["bash", "-c", body, "harness", SCRIPT, REFERENCE], {
    env: { ...process.env, HOME: h.home, XDG_STATE_HOME: h.state },
    stdin: new TextEncoder().encode(inputs.map((s) => s + "\0").join("")),
  });
  expect(r.exitCode).toBe(0);
  const parts = r.stdout.toString().split("\0").slice(0, -1);
  expect(parts.length).toBe(inputs.length * 2);
  for (let i = 0; i < inputs.length; i++)
    expect([inputs[i], parts[2 * i]]).toEqual([inputs[i], parts[2 * i + 1]]);
}

const idChar = gen.constantFrom("a", "Z", "q", "é", "ß", "İ", ".", "-", "_", " ", "*", "\\", "0", "~", "\u00a0");
const webish = gen.tuple(
  gen.constantFrom("chrome", "brave", "vivaldi", "msedge", "helium", "firefox", "org.mozilla.firefox", ""),
  gen.constantFrom("", "-"),
  gen.stringOf(gen.constantFrom("a", "z", "0", ".", "-", "_"), { maxLength: 12 }),
  gen.constantFrom("", "__-Default", "_-Profile_2", "-Default"),
).map(([b, d, h, p]: string[]) => `${b}${d}${h}${p}`);
const appId = gen.oneOf(gen.stringOf(idChar, { maxLength: 20 }), webish);

propTest(
  "pretty_name (builtins) names every app id the way the awk version did",
  { timeout: 20000 },
  property(gen.array(appId, { minLength: 1, maxLength: 40 }), (ids) => compare("name", ids as string[])),
);

const seconds = gen.oneOf(
  gen.int({ min: -100000, max: 400000 }).map(String),
  gen.int({ min: 0, max: 99999 }).map((n: number) => `${n}.${n % 10}`),
  gen.constantFrom(
    "0", "-0", "59", "60", "3599", "3600", "86399", "999999999999999999", "-999999999999999999",
    "9223372036854775807", "1e+20", "1.5e+300", "null", "", "08", "-1",
  ),
);

propTest(
  "fmt_dur_to formats every value the way fmt_dur did",
  { timeout: 20000 },
  property(gen.array(seconds, { minLength: 1, maxLength: 40 }), (xs) => compare("fmt", xs as string[])),
);
