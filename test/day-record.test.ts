// Pass 1: the day record the Service builds in memory must survive the trip
// through disk, because the panel always reads days back from the JSON file.
// Model.js says so itself (the `name` field: "must survive the round-trip or
// the panel — which always reads from disk — loses it").
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";

const KEY = "2026-03-14";

// app_ids a stock Omarchy session actually produces, including one web app.
const APP_IDS = ["firefox", "Alacritty", "code", "chrome-youtube.com__-Default"];
const TITLES = ["", "main.rs", "Inbox"];

const credit = gen.record({
  op: gen.constantFrom("credit"),
  appId: gen.constantFrom(...APP_IDS),
  title: gen.constantFrom(...TITLES),
  seconds: gen.int({ min: 1, max: 10 }),   // one sample tick's worth
  hour: gen.int({ min: 0, max: 23 }),
});
const open = gen.record({
  op: gen.constantFrom("open"),
  appId: gen.constantFrom(...APP_IDS),
});

// What Service.stampWebAppName does once the .desktop scan resolves a host.
const stamp = gen.record({
  op: gen.constantFrom("stamp"),
  appId: gen.constantFrom(...APP_IDS),
  name: gen.constantFrom("YouTube", "Gmail"),
});

const ops = gen.array(gen.oneOf(credit, open, stamp), { minLength: 0, maxLength: 8 });

function build(list: any[]) {
  const day = Model.emptyDay(KEY);
  for (const o of list) {
    if (o.op === "credit") Model.creditDay(day, o.appId, o.title, o.seconds, o.hour);
    else if (o.op === "open") Model.registerOpen(day, o.appId);
    else if (day.apps[o.appId]) day.apps[o.appId].name = o.name;
  }
  return day;
}

propTest(
  "a day record survives the JSON round-trip the panel reads it back through",
  property(ops, (list, cx) => {
    const day = build(list);
    cx.collect(Object.keys(day.apps).length === 0 ? "no-apps" : "has-apps");

    const parsed = Model.parseDay(JSON.stringify(day), KEY);

    expect(parsed.totalSeconds).toBe(day.totalSeconds);
    expect(parsed.switches).toBe(day.switches);
    expect(parsed.bins).toEqual(day.bins);
    for (const [id, entry] of Object.entries(day.apps)) {
      if (entry.seconds <= 0 && !entry.opens) continue;  // parseDay drops these by design
      expect(parsed.apps[id]).toEqual(entry);
    }
  }),
);

propTest(
  "totalSeconds always equals the sum of the per-app seconds",
  property(ops, (list) => {
    const day = build(list);
    expect(day.totalSeconds).toBe(Model.recomputeTotal(day));
  }),
);
