// Pass 7: friendlyName / webAppHost / iconGlyph run on every app_id the
// compositor reports, and the app chooses that string. They feed the popup's
// labels and the bar tooltip, so they must always yield something printable.
import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";

// The shapes real app_ids take, plus the separators the prettifiers pick apart.
// Keep the alphabet tiny so separators and boundaries collide often.
const idChar = gen.constantFrom("a", "Z", "0", ".", "-", "_", " ");
const idChars = gen.stringOf(idChar, { maxLength: 24 });
const webish = gen.tuple(
  gen.constantFrom("chrome", "brave", "vivaldi", "msedge", "opera", "chromium", "helium"),
  gen.stringOf(gen.constantFrom("a", "z", "0", ".", "-", "_"), { maxLength: 16 }),
  gen.constantFrom("", "__-Default", "_-Profile 2", "__calendar_-Default"),
).map(([b, h, p]: string[]) => `${b}-${h}${p}`);

// Strings built to make a backtracking regex work hardest.
const ADVERSARIAL = [
  "a" + ".".repeat(40),
  "chrome-" + "a.".repeat(30) + "!",
  "chrome-" + "-".repeat(40) + ".com",
  ".".repeat(60),
  "-".repeat(60),
  "chrome-" + "a".repeat(60),
  "org." + "a.".repeat(25) + "desktop",
];

const appId = gen.oneOf(idChars, webish, gen.constantFrom(...ADVERSARIAL));

propTest(
  "every app_id resolves to a printable name and a single-glyph icon",
  { timeout: 5000 },
  property(appId, (id, cx) => {
    const host = Model.webAppHost(id as string);
    cx.collect(host ? "web-app" : "plain-id");

    const name = Model.friendlyName(id as string);
    expect(typeof name).toBe("string");
    expect(name.length).toBeGreaterThan(0);          // never a blank row label
    expect(name).not.toContain("undefined");

    const glyph = (Model as any).iconGlyph(id as string);
    expect(typeof glyph).toBe("string");
    expect(glyph.length).toBe(1);                    // exactly one Nerd Font glyph

    // A resolved host is what the Service looks up in the .desktop scan, so it
    // must be a bare lowercase hostname.
    if (host) expect(host).toMatch(/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/);
  }),
);
