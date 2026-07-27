/**
 * `sanitizeAskCitations` — the single trust boundary between the untrusted
 * `TrendAskQuery.citations` Json column (and the wire payload that mirrors it)
 * and the React components that render citations.
 *
 * Regression under test (production incident, SystemAlert
 * client/render CLIENT_RENDER_CRASH on route "/inspiration",
 * "TypeError: Cannot read properties of undefined (reading 'length')"):
 * 14 of the 22 persisted `format` citations were written before
 * `exampleVideos` existed on AskFormatCitation. They read back with the key
 * absent, passed the old kind/index-only check untouched, and crashed
 * CitationCard at `citation.exampleVideos.length`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sanitizeAskCitations } from "@/lib/inspiration/ask-citations";
import type { AskFormatCitation } from "@/lib/inspiration/ask";

/** A format citation exactly as the CURRENT worker persists it. */
function currentFormatCitation(): AskFormatCitation {
  return {
    kind: "format",
    index: 1,
    formatId: "fmt1",
    name: "Talking head + b-roll",
    description: "A format",
    nicheNames: ["Fitness"],
    exampleCount: 3,
    exampleVideos: [
      {
        id: "v1",
        platform: "TIKTOK",
        postUrl: "https://www.tiktok.com/@a/video/1",
        thumbnailUrl: null,
        viewCount: 10,
      },
    ],
  };
}

describe("sanitizeAskCitations", () => {
  it("drops non-array input and entries that are not citations", () => {
    expect(sanitizeAskCitations(null)).toEqual([]);
    expect(sanitizeAskCitations("nope")).toEqual([]);
    expect(sanitizeAskCitations({ kind: "format", index: 1 })).toEqual([]);
    expect(
      sanitizeAskCitations([
        { kind: "unknown", index: 1 },
        { kind: "format" },
        null,
        7,
      ]),
    ).toEqual([]);
  });

  it("passes a well-formed citation through untouched", () => {
    const c = currentFormatCitation();
    expect(sanitizeAskCitations([c])).toEqual([c]);
  });

  it("repairs a legacy format citation persisted without exampleVideos", () => {
    // Exactly the shape found in production: every other field present, the
    // array field simply absent because the row predates it.
    const legacy: Record<string, unknown> = { ...currentFormatCitation() };
    delete legacy.exampleVideos;

    const [out] = sanitizeAskCitations([legacy]) as AskFormatCitation[];

    expect(out).toBeDefined();
    // The crash was `undefined.length` — this is the assertion that fails
    // before the fix.
    expect(Array.isArray(out.exampleVideos)).toBe(true);
    expect(out.exampleVideos).toHaveLength(0);
    // Repair must not disturb the fields that WERE persisted.
    expect(out.exampleCount).toBe(3);
    expect(out.name).toBe("Talking head + b-roll");
  });

  it("repairs a format citation whose nicheNames is missing or wrong-typed", () => {
    const broken: Record<string, unknown> = {
      ...currentFormatCitation(),
      nicheNames: "Fitness", // hand-edited row: string, not string[]
      exampleVideos: null,
    };

    const [out] = sanitizeAskCitations([broken]) as AskFormatCitation[];

    expect(out.nicheNames).toEqual([]);
    expect(out.exampleVideos).toEqual([]);
  });

  it("does not mutate the caller's input object", () => {
    const legacy: Record<string, unknown> = { ...currentFormatCitation() };
    delete legacy.exampleVideos;

    sanitizeAskCitations([legacy]);

    expect("exampleVideos" in legacy).toBe(false);
  });

  /**
   * Drift guard: ARRAY_FIELDS_BY_KIND in ask-citations.ts must cover every
   * array-typed field the AskCitation interfaces declare. Adding a `T[]` field
   * to a citation interface without listing it here re-opens the exact crash
   * this module exists to prevent, so the suite — not a user — should catch it.
   */
  it("normalizes every array field the AskCitation interfaces declare", () => {
    const askSrc = readFileSync(
      join(process.cwd(), "lib/inspiration/ask.ts"),
      "utf8",
    );
    const sanitizerSrc = readFileSync(
      join(process.cwd(), "lib/inspiration/ask-citations.ts"),
      "utf8",
    );

    for (const iface of [
      "AskVideoCitation",
      "AskCreatorCitation",
      "AskFormatCitation",
    ]) {
      const start = askSrc.indexOf(`export interface ${iface} {`);
      expect(start, `${iface} not found in ask.ts`).toBeGreaterThan(-1);
      const body = askSrc.slice(start, askSrc.indexOf("\n}", start));
      // `foo: Array<…>` or `foo: T[]` at the top level of the interface body.
      const arrayFields = [
        ...body.matchAll(/^\s{2}(\w+)\??:\s*(?:Array<|[\w.]+\[\])/gm),
      ].map((m) => m[1]);
      for (const field of arrayFields) {
        expect(
          sanitizerSrc.includes(`"${field}"`),
          `${iface}.${field} is an array field but is missing from ARRAY_FIELDS_BY_KIND`,
        ).toBe(true);
      }
    }
  });
});
