// topApps() ranks on seconds before it resolves names, and topApp() finds the
// busiest app in one pass, so neither names or icons every app. Both must
// still return exactly what the old topApps() did: every app named, iconed and
// sorted by seconds, then name. The reference below is that old function,
// run inside the same Model.js context so it shares friendlyName/iconGlyph.
//
// Bun's sort is stable, so here rows equal on both seconds and name keep their
// insertion order. QV4's sort is not stable, so on the shell those rows could
// come out in any order before this change and still can.
import { expect } from "bun:test";
import { runInContext } from "node:vm";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { loadModel } from "./model";

const REFERENCE = `
function topAppsReference(day, limit) {
  var rows = []
  var apps = day && day.apps ? day.apps : {}
  for (var id in apps) {
    var seconds = Math.max(0, apps[id].seconds || 0)
    if (seconds <= 0) continue
    rows.push({
      appId: id,
      name: apps[id].name || friendlyName(id),
      glyph: iconGlyph(id),
      seconds: seconds,
      opens: Math.max(0, apps[id].opens || 0),
      lastTitle: apps[id].lastTitle || ""
    })
  }
  rows.sort(function(a, b) { return b.seconds - a.seconds || a.name.localeCompare(b.name) })
  var max = rows.length > 0 ? rows[0].seconds : 0
  for (var i = 0; i < rows.length; i++) rows[i].fraction = max > 0 ? rows[i].seconds / max : 0
  if (limit > 0 && rows.length > limit) rows = rows.slice(0, limit)
  return rows
}`;

const Model = loadModel();
runInContext(REFERENCE, Model as unknown as object);
const reference = (Model as any).topAppsReference as typeof Model.topApps;

// Ids that collide on friendlyName ("firefox"/"org.mozilla.firefox"), web apps,
// and keys a plain object would answer from Object.prototype.
const APP_IDS = [
  "firefox", "org.mozilla.firefox", "firefox-esr", "code", "Alacritty", "alacritty",
  "chrome-mail.google.com__-Default", "brave-mail.google.com__-Default",
  "chrome-x.example.com__-Default", "org.vendor.SomeApp", "app-1", "app-2",
  "__proto__", "toString", "constructor", "hasOwnProperty", "valueOf", "",
];

const entry = gen.record({
  // A small range so many apps tie on seconds; 0 and negatives are dropped.
  seconds: gen.constantFrom(0, -3, 1, 2, 2, 3, 5, 5, 7),
  opens: gen.int({ min: 0, max: 3 }),
  lastTitle: gen.constantFrom("", "Inbox — Mail"),
  // Stamped names collide with each other and with friendlyName() output.
  name: gen.constantFrom("", "", "", "Firefox", "Mail", "mail", "Zed"),
});

const dayJson = gen.array(gen.tuple(gen.constantFrom(...APP_IDS), entry), { maxLength: 16 }).map((pairs: any[]) => {
  const apps: Record<string, unknown> = {};
  for (const [id, e] of pairs) Object.defineProperty(apps, id, { value: e, enumerable: true, configurable: true, writable: true });
  return JSON.stringify({ date: "2026-03-14", updated: "", totalSeconds: 0, switches: 0, apps, bins: [] });
});

propTest(
  "topApps(day, n) and topApp(day) return exactly the old rows",
  property(gen.tuple(dayJson, gen.int({ min: 0, max: 10 })), ([raw, n], cx) => {
    const day = Model.parseDay(raw as string, "2026-03-14");
    const all = reference(day, 0);
    cx.collect(all.length === 0 ? "empty" : all.length > 1 && all[0].seconds === all[1].seconds ? "tie-at-top" : "clear-top");

    expect(Model.topApps(day, n as number)).toEqual(reference(day, n as number));
    // Same keys in the same order, for anything that stringifies a row.
    expect(JSON.stringify(Model.topApps(day, n as number))).toBe(JSON.stringify(reference(day, n as number)));
    expect(Model.topApp(day)).toEqual(reference(day, 1)[0]);
    expect(JSON.stringify(Model.topApp(day))).toBe(JSON.stringify(reference(day, 1)[0]));
  }),
);

propTest(
  "a day where every app has the same seconds still picks the first name",
  property(gen.int({ min: 1, max: 40 }), (count) => {
    const apps: Record<string, unknown> = {};
    for (let i = 0; i < (count as number); i++) apps[`app-${(i * 7) % 40}`] = { seconds: 60, opens: 1, lastTitle: "", name: "" };
    const day = Model.parseDay(JSON.stringify({ date: "2026-03-14", apps, bins: [] }), "2026-03-14");
    expect(Model.topApp(day)).toEqual(reference(day, 1)[0]);
    for (let n = 1; n <= 10; n++) expect(Model.topApps(day, n)).toEqual(reference(day, n));
  }),
);

propTest(
  "no day, or a day with no time, has no top app",
  property(gen.constantFrom(null, undefined, {}, { apps: {} }), (day) => {
    expect(Model.topApp(day as any)).toBeUndefined();
    expect(Model.topApps(day as any, 8)).toEqual([]);
  }),
);
