// app_id comes straight off the Wayland toplevel, so the application picks that
// string, and a day file can hold any key. Model.js keys its per-app map by it.
// A plain object would answer those lookups with a member of Object.prototype,
// which split the day's accounting and wrote the focused window's title onto
// the engine's Object.prototype. Every such map is now prototype-less.
//
// Each run gets a FRESH Model.js context, so a run that damaged a built-in
// prototype could not hide inside another run.
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { loadModel, plainObjectIn } from "./model";

const KEY = "2026-03-14";

const APP_IDS = [
  "firefox",            // an ordinary app, so collisions with the rest happen
  "__proto__",
  "constructor",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "propertyIsEnumerable",
];

const credit = gen.record({
  op: gen.constantFrom("credit"),
  appId: gen.constantFrom(...APP_IDS),
  title: gen.constantFrom("", "Vault — 1Password"),
  seconds: gen.int({ min: 1, max: 10 }),
  hour: gen.int({ min: 0, max: 23 }),
});
const open = gen.record({ op: gen.constantFrom("open"), appId: gen.constantFrom(...APP_IDS) });

const ops = gen.array(gen.oneOf(credit, open), { minLength: 1, maxLength: 6 });

propTest(
  "a day record stays consistent whatever app_id an application reports",
  property(ops, (list, cx) => {
    const Model = loadModel();
    const day = Model.emptyDay(KEY);

    for (const o of list) {
      if (o.op === "credit") Model.creditDay(day, o.appId, o.title, o.seconds, o.hour);
      else Model.registerOpen(day, o.appId);
    }
    cx.collect(list.some((o: any) => o.appId === "firefox") ? "has-ordinary" : "all-hostile");

    // The headline number the bar and the popup both show.
    expect(day.totalSeconds).toBe(Model.recomputeTotal(day));
    // It is still the sum of what the breakdown lists.
    const rows = Model.topApps(day, 0);
    expect(rows.reduce((n, r) => n + r.seconds, 0)).toBe(day.totalSeconds);
    // Every row is printable: a real name and one glyph, never a function.
    for (const r of rows) {
      expect(typeof r.name).toBe("string");
      expect(r.name.length).toBeGreaterThan(0);
      expect(r.glyph.length).toBe(1);
      expect(r.glyph).not.toBe("\u0000");
    }
    // And nothing was written onto that engine's shared Object.prototype,
    // where every other QML component in the shell would see it.
    const bystander = plainObjectIn(Model);
    expect(bystander.lastTitle).toBeUndefined();
    expect(bystander.seconds).toBeUndefined();
    expect(bystander.opens).toBeUndefined();
  }),
);

propTest(
  "a day file keyed by a built-in name still reads back as ordinary rows",
  property(gen.constantFrom(...APP_IDS), gen.int({ min: 1, max: 9 }), (appId, seconds) => {
    const Model = loadModel();
    const raw = JSON.stringify({
      apps: {
        [appId as string]: { seconds, opens: 1, lastTitle: "x", name: "" },
        firefox: { seconds, opens: 1, lastTitle: "y", name: "" },
      },
    });

    const day = Model.parseDay(raw, KEY);

    expect(Object.getPrototypeOf(day.apps)).toBeNull();
    expect(day.totalSeconds).toBe(Model.recomputeTotal(day));
    for (const r of Model.topApps(day, 0)) {
      expect(typeof r.name).toBe("string");
      expect(r.name.length).toBeGreaterThan(0);
      expect(r.glyph).not.toBe("\u0000");
    }
    expect(plainObjectIn(Model).lastTitle).toBeUndefined();
  }),
);
