// The faked shell in test/shell/qmlmods stands in for types the Omarchy shell
// owns. One of them, Ui/BarWidget.qml, is the base type BarWidget.qml extends,
// and the widget reads its settings through that base's `setting()`. If the
// shell gains a property or a function there and the stub does not, the widget
// could start relying on something the model test silently resolves to
// undefined, and test/widget-render.tear.ts would be checking the stub rather
// than the plugin.
//
// So when the shell is installed on this machine, check that every member the
// real base declares exists in the stub. This is a drift alarm, not a parser:
// it compares declared names, which is enough to notice an addition.
//
// Skipped when the shell is not installed, so the suite still runs on a machine
// that only has the plugin checked out.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REAL = "/usr/share/omarchy/shell/Ui/BarWidget.qml";
const STUB = fileURLToPath(new URL("./shell/qmlmods/qs/Ui/BarWidget.qml", import.meta.url));

/** Declared property and function names, in declaration order. A `readonly
 *  property` and a plain one both count; the type is not compared, because the
 *  stub deliberately narrows `QtObject bar` and friends to what it can build. */
function members(src: string): { properties: string[]; functions: string[] } {
  const properties: string[] = [];
  const functions: string[] = [];
  for (const line of src.split("\n")) {
    const t = line.trim();
    const prop = /^(?:readonly\s+|required\s+|default\s+)*property\s+\S+\s+([A-Za-z_]\w*)/.exec(t);
    if (prop) properties.push(prop[1]);
    const fn = /^function\s+([A-Za-z_]\w*)\s*\(/.exec(t);
    if (fn) functions.push(fn[1]);
  }
  return { properties: properties.sort(), functions: functions.sort() };
}

describe.skipIf(!existsSync(REAL))("the BarWidget base stub tracks the installed shell", () => {
  test("declares every property the real base does", () => {
    const real = members(readFileSync(REAL, "utf8"));
    const stub = members(readFileSync(STUB, "utf8"));
    const missing = real.properties.filter((name) => !stub.properties.includes(name));
    expect(missing).toEqual([]);
  });

  test("declares every function the real base does", () => {
    const real = members(readFileSync(REAL, "utf8"));
    const stub = members(readFileSync(STUB, "utf8"));
    const missing = real.functions.filter((name) => !stub.functions.includes(name));
    expect(missing).toEqual([]);
  });

  test("resolves a setting the way the real base does", () => {
    // The one piece of behaviour the stub reimplements rather than narrows, so
    // it is pinned against the real source text: a missing or null value falls
    // back, anything else is returned as it stands.
    const real = readFileSync(REAL, "utf8");
    const stub = readFileSync(STUB, "utf8");
    const rule = /value === undefined \|\| value === null \? fallback : value/;
    expect(rule.test(real)).toBe(true);
    expect(rule.test(stub)).toBe(true);
  });
});
