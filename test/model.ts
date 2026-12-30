// Loads the plugin's real Model.js (a QML JS resource: top-level `var` and
// `function`, no exports) into a fresh VM context and hands back its functions.
// Nothing is re-implemented here — the tests drive the same file the shell
// loads. `tear test` runs with the test file's folder as the working directory,
// so the path is resolved from this module's own URL.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

const MODEL_PATH = fileURLToPath(new URL("../Model.js", import.meta.url));

export interface AppEntry { seconds: number; opens: number; lastTitle: string; name: string }
export interface Day {
  date: string; updated: string; totalSeconds: number; switches: number;
  apps: Record<string, AppEntry>; bins: number[];
}

interface ModelApi {
  emptyMap(): Record<string, unknown>;
  lookupTable(entries: Record<string, unknown>): Record<string, unknown>;
  emptyDay(dateKey: string): Day;
  parseDay(raw: string, dateKey: string): Day;
  recomputeTotal(day: Day): number;
  creditDay(day: Day, appId: string, title: string, seconds: number, hour: number): Day;
  registerOpen(day: Day, appId: string): Day;
  topApps(day: Day, limit: number): { appId: string; name: string; glyph: string; seconds: number; fraction: number }[];
  topApp(day: Day): { appId: string; name: string; glyph: string; seconds: number; fraction: number } | undefined;
  peakBin(day: Day): number;
  dateKey(d?: Date): string;
  keyToDate(key: string): Date;
  shiftKey(key: string, deltaDays: number): string;
  daysBetween(fromKey: string, toKey: string): number;
  recentKeys(todayKey: string, count: number): string[];
  dayLabel(key: string, todayKey: string): string;
  formatDuration(seconds: number, compact?: boolean): string;
  friendlyName(appId: string): string;
  iconGlyph(appId: string): string;
  webAppHost(appId: string): string;
  parseHistoryDump(raw: string): Record<string, number>;
  stateDirFrom(home: string, xdg: string): string;
  utf8Frame(s: string): { text: string; bytes: number };
  writeRetrySkips(failures: number): number;
  WRITE_RETRY_MAX_TICKS: number;
}

const SRC = readFileSync(MODEL_PATH, "utf8");

/** A fresh, isolated copy of Model.js — its own intrinsics, so a test that
 *  damages a built-in prototype cannot leak into another test or another run. */
export function loadModel(): ModelApi {
  const ctx = createContext({});
  runInContext(SRC, ctx, { filename: MODEL_PATH });
  return ctx as unknown as ModelApi;
}

/** A plain `{}` created inside a model's own context, for checking that
 *  nothing was written onto that engine's Object.prototype. */
export function plainObjectIn(model: ModelApi): Record<string, unknown> {
  return runInContext("({})", model as unknown as object) as Record<string, unknown>;
}

export const Model = loadModel();
