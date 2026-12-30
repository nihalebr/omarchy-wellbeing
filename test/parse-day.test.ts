// Pass 4: parseDay is the only gate between a day file on disk and the shell.
// Model.js: "A corrupt or partial file must never crash the shell, so every
// field is rebuilt defensively rather than trusted." That is the contract under
// test: whatever the bytes, the result is a usable record.
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { loadModel } from "./model";

const KEY = "2026-03-14";

const num = gen.oneOf(
  gen.int({ min: -3, max: 10 }),
  gen.constantFrom(null, undefined, "7", "abc", true, 1.5, -0, 1e21, [], {}),
);

const entry = gen.oneOf(
  gen.record({ seconds: num, opens: num, lastTitle: gen.constantFrom("", "t", 5, null), name: gen.constantFrom("", "YouTube", 9, null) }),
  gen.constantFrom(null, 5, "x", [], true),
);

const apps = gen.record({ firefox: entry, code: entry });

const bins = gen.oneOf(
  gen.array(num, { minLength: 0, maxLength: 26 }),
  gen.constantFrom(null, "nope", 5, {}),
);

const dayish = gen.record({
  date: gen.constantFrom("2026-03-14", "", 5, null, "garbage"),
  updated: gen.constantFrom("", "2026-03-14T10:00:00.000Z", 5, null),
  totalSeconds: num,
  switches: num,
  apps: gen.oneOf(apps, gen.constantFrom(null, "x", 5, [])),
  bins,
});

// Raw bytes that are not a generated object at all.
const RAW = [
  "", "   ", "null", "[]", "[1,2,3]", "{", "not json at all", "0", "true", '"a string"',
  '{"apps":{"__proto__":{"seconds":5,"opens":1,"lastTitle":"t","name":"n"}},"bins":[1]}',
  '{"apps":{"constructor":{"seconds":5,"opens":1}}}',
  '{"bins":[1,2,3]}',
];

const raw = gen.oneOf(gen.constantFrom(...RAW), dayish.map((o: unknown) => JSON.stringify(o)));

propTest(
  "parseDay turns any bytes on disk into a usable day record",
  property(raw, (text, cx) => {
    const Model = loadModel();          // fresh intrinsics per run
    cx.collect(RAW.includes(text as string) ? "raw-bytes" : "day-shaped");

    const day = Model.parseDay(text as string, KEY);   // must not throw

    expect(typeof day.date).toBe("string");
    expect(typeof day.updated).toBe("string");
    expect(Array.isArray(day.bins)).toBe(true);
    expect(day.bins.length).toBe(24);
    for (const b of day.bins) expect(Number.isInteger(b) && b >= 0).toBe(true);
    expect(Number.isInteger(day.switches)).toBe(true);
    expect(Number.isInteger(day.totalSeconds) && day.totalSeconds >= 0).toBe(true);
    expect(day.totalSeconds).toBe(Model.recomputeTotal(day));

    // Every row a reader will iterate must actually be a row.
    for (const id in day.apps) {
      const e = day.apps[id];
      expect(typeof e).toBe("object");
      expect(Number.isInteger(e.seconds) && e.seconds >= 0).toBe(true);
      expect(Number.isInteger(e.opens) && e.opens >= 0).toBe(true);
      expect(typeof e.lastTitle).toBe("string");
      expect(typeof e.name).toBe("string");
    }
  }),
);
