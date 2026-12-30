// The writer creates each day file under umask 077, but a default ACL on the
// state dir overrides the umask: without an explicit chmod the file comes out
// group- and world-readable, and it holds app_ids and window titles. This runs
// the real writeScript from Service.qml against a temp dir that carries such
// an ACL and checks the published file is 0600.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Model } from "./model";

const qml = readFileSync(join(import.meta.dir, "..", "Service.qml"), "utf8");
const m = qml.match(/readonly property string writeScript: (\[[\s\S]*?\])\.join\("\\n"\)/);
if (!m) throw new Error("writeScript not found in Service.qml");
const writeScript: string = (new Function("return " + m[1]) as () => string[])().join("\n");

const root = mkdtempSync(join(tmpdir(), "wellbeing-perms-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const hasSetfacl = Bun.spawnSync(["sh", "-c", "command -v setfacl"]).exitCode === 0;

test.skipIf(!hasSetfacl)("a day file is published 0600 even under a permissive default ACL", () => {
  const dir = join(root, "state");
  // The writer forces the dir itself to 0700 but leaves its default ACL alone.
  expect(Bun.spawnSync(["mkdir", "-p", dir]).exitCode).toBe(0);
  const acl = Bun.spawnSync(["setfacl", "-d", "-m", "u::rw,g::r,o::r", dir]);
  if (acl.exitCode !== 0) return; // filesystem without ACL support
  const json = JSON.stringify({ date: "2026-03-14", apps: { a: { seconds: 1 } } }) + "\n";
  const f = Model.utf8Frame(json);
  const stdin = "2026-03-14 " + f.bytes + "\n" + f.text;
  const r = Bun.spawnSync(["bash", "-c", writeScript, "wellbeing-writer", dir, "1"], {
    stdin: new TextEncoder().encode(stdin),
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, XDG_STATE_HOME: root, XDG_RUNTIME_DIR: root },
  });
  expect(r.exitCode).toBe(0);
  const out = join(dir, "2026-03-14.json");
  expect(readFileSync(out, "utf8")).toBe(json);
  expect(statSync(out).mode & 0o777).toBe(0o600);
});
