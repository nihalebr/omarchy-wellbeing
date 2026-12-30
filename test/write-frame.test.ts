// The Service frames every record it streams to the writer as
// "<key> <bytes>\n" followed by that many bytes, and the writer reads the
// record with a byte-counted `read -N`. Process.write sends the string as
// UTF-8, and Qt's encoder silently drops a lone surrogate, which
// JSON.stringify can leave raw in a window title. If the count and the pipe
// disagree, the writer refuses the record and that day is re-queued and
// refused again on every flush. Model.utf8Frame exists to keep them equal.
import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { Model } from "./model";

const utf8 = new TextEncoder();
const utf8Strict = new TextDecoder("utf-8", { fatal: true });

// True when the string has no lone surrogate, so its UTF-8 encoding is exact
// (TextEncoder would otherwise substitute U+FFFD on its own).
function wellFormed(s: string): boolean {
  try {
    encodeURIComponent(s);
    return true;
  } catch {
    return false;
  }
}

// Raw UTF-16, lone surrogates included, mixed with ASCII and astral text so a
// trial can put a broken pair next to a valid one.
const anyText = gen.oneOf(
  gen.wtf16String({ maxLength: 40 }),
  gen.string({ charset: "unicode", maxLength: 40 }),
  gen.string({ charset: "ascii", maxLength: 40 }),
  gen.stringOf(gen.constantFrom("a", "\u00e9", "\u2014", "\u{1F600}", "\ud800", "\udc00", "\n"), { maxLength: 24 }),
);

propTest(
  "the counted length is the UTF-8 length of the text that goes on the pipe",
  property(anyText, (s, cx) => {
    cx.collect(wellFormed(s) ? "well-formed" : "lone-surrogate");
    const f = Model.utf8Frame(s);
    expect(wellFormed(f.text)).toBe(true);
    expect(f.bytes).toBe(utf8.encode(f.text).length);
    // Same length in UTF-16 units: each lone surrogate becomes one U+FFFD, so
    // nothing around it moves.
    expect(f.text.length).toBe(s.length);
    // What the pipe would have carried for the original, with every lone
    // surrogate as U+FFFD, is exactly what is now sent.
    expect(utf8.encode(f.text)).toEqual(utf8.encode(s));
  }),
);

propTest(
  "well-formed text, ASCII or not, is sent unchanged",
  property(gen.oneOf(gen.string({ charset: "unicode", maxLength: 60 }), gen.string({ charset: "ascii", maxLength: 60 })), (s) => {
    const f = Model.utf8Frame(s);
    expect(f.text).toBe(s);
    expect(f.bytes).toBe(utf8.encode(s).length);
  }),
);

// The whole frame as Service.flush builds it, encoded the way Process.write
// encodes it: the header's count must land exactly on the record's newline,
// and the body must still parse to the record.
propTest(
  "a framed record splits back into the record at exactly the counted byte",
  property(gen.array(anyText, { minLength: 1, maxLength: 4 }), (titles) => {
    const rec = { date: "2026-03-14", apps: Object.fromEntries(titles.map((t, i) => ["app" + i, { lastTitle: t }])) };
    const f = Model.utf8Frame(JSON.stringify(rec) + "\n");
    const wire = utf8.encode("2026-03-14 " + f.bytes + "\n" + f.text);
    const nl = wire.indexOf(0x0a);
    const header = new TextDecoder().decode(wire.subarray(0, nl));
    const len = Number(header.split(" ")[1]);
    const body = wire.subarray(nl + 1);
    expect(body.length).toBe(len);
    expect(body[len - 1]).toBe(0x0a);
    const back = JSON.parse(utf8Strict.decode(body));
    expect(back).toEqual(JSON.parse(f.text));
  }),
);

test("lone surrogates in a row, and at either end, are all replaced", () => {
  for (const s of ["\udc00\udc00", "a\udc00\udc00", "\ud800\ud800\udc00", "\ud800", "x\udbff", "\udfffx"]) {
    const f = Model.utf8Frame(s);
    expect(wellFormed(f.text)).toBe(true);
    expect(f.bytes).toBe(utf8.encode(f.text).length);
  }
  expect(Model.utf8Frame("\ud800\ud800\udc00").text).toBe("\ufffd\u{10000}");
  expect(Model.utf8Frame("plain").bytes).toBe(5);
});
