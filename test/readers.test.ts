// Pass 6: what the popup and the bar read.
//   parseHistoryDump — the 7-day strip, fed by BarWidget's history Process,
//                      which emits "===<key>===\n<file bytes>\n" per day file.
//   topApps          — the "most used" list and its usage meters.
//   formatDuration   — every number shown anywhere.
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";

const APP_IDS = ["firefox", "code", "chrome-youtube.com__-Default", "Alacritty"];

const credits = gen.array(
  gen.record({
    appId: gen.constantFrom(...APP_IDS),
    seconds: gen.int({ min: 1, max: 20 }),
    hour: gen.int({ min: 0, max: 23 }),
  }),
  { minLength: 0, maxLength: 8 },
);

function dayFrom(key: string, list: any[]) {
  const day = Model.emptyDay(key);
  for (const c of list) Model.creditDay(day, c.appId, "", c.seconds, c.hour);
  return day;
}

propTest(
  "the week strip reads back the total of every day file in the dump",
  property(gen.array(credits, { minLength: 1, maxLength: 4 }), (perDay) => {
    const keys = Model.recentKeys("2026-03-14", perDay.length);
    const days = keys.map((k, i) => dayFrom(k, perDay[i]));
    // Exactly what the history Process prints.
    const dump = days.map((d) => `===${d.date}===\n${JSON.stringify(d)}\n`).join("");

    const parsed = Model.parseHistoryDump(dump);

    expect(Object.keys(parsed).sort()).toEqual([...keys].sort());
    for (const d of days) expect(parsed[d.date]).toBe(d.totalSeconds);
  }),
);

propTest(
  "topApps is a sorted, fairly scaled view of the day's rows",
  property(credits, gen.int({ min: 0, max: 5 }), (list, limit) => {
    const day = dayFrom("2026-03-14", list);
    const rows = Model.topApps(day, limit);

    if (limit > 0) expect(rows.length).toBeLessThanOrEqual(limit);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i - 1].seconds).toBeGreaterThanOrEqual(rows[i].seconds);
    }
    for (const r of rows) {
      expect(r.seconds).toBeGreaterThan(0);          // zero rows are not listed
      expect(r.fraction).toBeGreaterThan(0);
      expect(r.fraction).toBeLessThanOrEqual(1);     // the meters never overflow
      expect(typeof r.name).toBe("string");
      expect(r.name.length).toBeGreaterThan(0);      // never a blank label
    }
    if (rows.length > 0) expect(rows[0].fraction).toBe(1);
    // An unlimited view accounts for the whole day.
    if (limit === 0) {
      expect(rows.reduce((n, r) => n + r.seconds, 0)).toBe(day.totalSeconds);
    }
  }),
);

propTest(
  "formatDuration always renders a sane label",
  property(gen.int({ min: 0, max: 200000 }), gen.bool(), (s, compact) => {
    const out = Model.formatDuration(s, compact);
    expect(out).not.toContain("NaN");
    expect(out).not.toContain("-");
    expect(out).not.toContain("undefined");
    expect(out.length).toBeGreaterThan(0);
    expect(out).toMatch(/^(\d+h( \d+m)?|\d+m|\d+s)$/);
  }),
);
