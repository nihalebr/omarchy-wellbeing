// Pass 3: the day-key arithmetic behind the midnight rollover (Service
// onTodayKeyChanged), the 7-day strip (recentKeys) and "Today/Yesterday".
// These run in the user's local timezone, so DST is in scope.
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";

// Valid keys only, derived the way the service derives them.
const key = gen.int({ min: 0, max: 1200 }).map((d: number) => Model.shiftKey("2024-01-01", d));
const delta = gen.int({ min: -400, max: 400 });

propTest(
  "a day key survives dateKey(keyToDate(key))",
  property(key, (k) => {
    expect(Model.dateKey(Model.keyToDate(k))).toBe(k);
  }),
);

propTest(
  "daysBetween inverts shiftKey",
  property(key, delta, (k, n, cx) => {
    cx.collect(n === 0 ? "same-day" : n > 0 ? "forward" : "back");
    expect(Model.daysBetween(k, Model.shiftKey(k, n))).toBe(n);
  }),
);

propTest(
  "the week strip is 7 consecutive days ending today",
  property(key, (k) => {
    const keys = Model.recentKeys(k, 7);
    expect(keys.length).toBe(7);
    expect(keys[6]).toBe(k);
    expect(new Set(keys).size).toBe(7);
    for (let i = 1; i < keys.length; i++) {
      expect(Model.daysBetween(keys[i - 1], keys[i])).toBe(1);
    }
  }),
);
