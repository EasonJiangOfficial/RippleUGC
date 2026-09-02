/**
 * `buildAskSuggestions` — the pure builder behind the Ask console's QUESTION
 * starter chips.
 *
 * ⚠️ CUT FROM FIVE CHIPS TO TWO ON 2026-09-02. Owner: *"Only choose four
 * options to keep"*, on the `ASK THE AGENT` panel. Four starters total, split
 * two writes (`buildAskActionSuggestions`) and two questions (here), so the
 * panel still shows both kinds of thing the agent can do.
 *
 * Pins the cap/ordering rule documented in ask-shared.tsx's module doc:
 *  - ASK_SUGGESTIONS_CAP = 2 question chips.
 *  - Slot 1 is the creator's FIRST niche, phrased "most popular vids".
 *  - GENERAL_ASK_SUGGESTIONS backfills from the front, so "trending hooks"
 *    ALWAYS renders and "trending formats" appears ONLY as the degrade
 *    backfill for a creator with no niche (a 3-chip panel with an empty grid
 *    cell is a worse first impression than a chip from the same nine).
 *  - CAMPAIGNS ARE NOT AN INPUT. A niche is a research question; a UGC Deal is
 *    data the creator already owns. The deal-scoped question chip was one of
 *    the five that were cut.
 *  - Blank/whitespace-only names are dropped, so no chip reads "for right now?".
 */
import { describe, it, expect } from "vitest";
import {
  buildAskSuggestions,
  GENERAL_ASK_SUGGESTIONS,
  ASK_SUGGESTIONS_CAP,
} from "@/components/inspiration/ask-shared";

describe("buildAskSuggestions", () => {
  it("pins the cap and the general list, hooks first", () => {
    expect(ASK_SUGGESTIONS_CAP).toBe(2);
    expect(GENERAL_ASK_SUGGESTIONS).toEqual([
      "What are the trending hooks right now?",
      "What are the trending formats this week?",
    ]);
  });

  it("never returns more than two chips, whatever it is given", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ name: `Niche ${i}` }));
    expect(buildAskSuggestions({}).length).toBe(ASK_SUGGESTIONS_CAP);
    expect(buildAskSuggestions({ niches: many }).length).toBe(
      ASK_SUGGESTIONS_CAP,
    );
  });

  it("backfills to a full two-chip row when there is no niche, so the panel never goes ragged", () => {
    expect(buildAskSuggestions({})).toEqual(GENERAL_ASK_SUGGESTIONS);
    expect(buildAskSuggestions({ niches: [] })).toEqual(
      GENERAL_ASK_SUGGESTIONS,
    );
  });

  it("puts the creator's first niche in slot 1 and 'trending hooks' in slot 2", () => {
    expect(
      buildAskSuggestions({ niches: [{ name: "Study" }, { name: "Fitness" }] }),
    ).toEqual([
      "What are the most popular vids for Study right now?",
      "What are the trending hooks right now?",
    ]);
  });

  it("gives one niche exactly ONE chip — never a second phrasing of the same name", () => {
    const result = buildAskSuggestions({ niches: [{ name: "Study" }] });
    expect(result.filter((c) => c.includes("Study"))).toHaveLength(1);
    expect(result.some((c) => c.startsWith("What are the best hooks for"))).toBe(
      false,
    );
  });

  it("blank or whitespace-only names are skipped, and never produce 'for right now?'", () => {
    const result = buildAskSuggestions({
      niches: [{ name: "   " }, { name: "Study" }, { name: "" }],
    });
    expect(result).toEqual([
      "What are the most popular vids for Study right now?",
      "What are the trending hooks right now?",
    ]);
    for (const chip of result) {
      expect(chip).not.toMatch(/for\s+right now\?/);
    }
  });

  /**
   * REPLACES a test that pinned the OPPOSITE behavior — that a name longer
   * than 40 chars was clamped, with a trailing "…", inside the returned
   * sentence. That was the bug, not the contract: `AskPanel` submits the
   * builder's string verbatim as the real question, so clicking the chip
   * literally asked the research agent about a mangled name. Long names are
   * now clamped for DISPLAY ONLY, in CSS, by `AskStarterChip` (full text in
   * `title`). The builder is pure text and must hand back the whole name.
   */
  it("puts the FULL niche name in the question, however long — display clamping is CSS-only", () => {
    const longName =
      "Study With Me And Late Night Revision — Extremely Long Niche Name For Wrap Testing";
    expect(longName.length).toBeGreaterThan(40);

    const [chip] = buildAskSuggestions({ niches: [{ name: longName }] });

    expect(chip).toBe(`What are the most popular vids for ${longName} right now?`);
    expect(chip).not.toContain("…");
    expect(chip).toContain(longName);
  });
});
