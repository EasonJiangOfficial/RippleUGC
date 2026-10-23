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
   *
   * 2026-08: the citation interfaces gained an `extends AskCitationWindowMarker`
   * clause (the out-of-window label added for the "trending 2mo ago under a
   * this-week answer" report). The old locator matched the literal string
   * `export interface X {` and so stopped finding them ENTIRELY — a drift guard
   * that silently scans nothing is worse than none. Fixed rather than relaxed,
   * and STRENGTHENED while here: it now follows the `extends` chain, so an
   * array field added to a SHARED base interface is covered too, and it asserts
   * it actually found array fields so it can never go vacuous again.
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

    /** `{ body, bases }` of `export interface <name> [extends A, B] { … }`. */
    function readInterface(name: string): { body: string; bases: string[] } {
      const header = new RegExp(
        `export interface ${name}(?:\\s+extends\\s+([^{]+?))?\\s*\\{`,
      ).exec(askSrc);
      expect(header, `${name} not found in ask.ts`).not.toBeNull();
      const start = header!.index;
      const bases = (header![1] ?? "")
        .split(",")
        .map((b) => b.trim())
        .filter(Boolean);
      return { body: askSrc.slice(start, askSrc.indexOf("\n}", start)), bases };
    }

    /** Array-typed fields declared by an interface AND everything it extends. */
    function arrayFieldsOf(name: string, seen = new Set<string>()): string[] {
      if (seen.has(name)) return [];
      seen.add(name);
      const { body, bases } = readInterface(name);
      // `foo: Array<…>` or `foo: T[]` at the top level of the interface body.
      const own = [
        ...body.matchAll(/^\s{2}(\w+)\??:\s*(?:Array<|[\w.]+\[\])/gm),
      ].map((m) => m[1]!);
      return [...own, ...bases.flatMap((b) => arrayFieldsOf(b, seen))];
    }

    let checked = 0;
    for (const iface of [
      "AskVideoCitation",
      "AskCreatorCitation",
      "AskFormatCitation",
    ]) {
      for (const field of arrayFieldsOf(iface)) {
        checked++;
        expect(
          sanitizerSrc.includes(`"${field}"`),
          `${iface}.${field} is an array field but is missing from ARRAY_FIELDS_BY_KIND`,
        ).toBe(true);
      }
    }
    // Non-vacuous: AskFormatCitation really does declare `nicheNames` and
    // `exampleVideos`, so a locator that finds nothing fails here rather than
    // passing quietly.
    expect(checked).toBeGreaterThanOrEqual(2);
  });
});
