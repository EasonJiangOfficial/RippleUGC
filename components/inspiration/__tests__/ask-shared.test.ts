/**
 * `buildAskSuggestions` — the pure builder behind the Ask console's
 * contextual suggestion chips (campaign-level, niche-level, general).
 *
 * Pins the cap/ordering rule documented in ask-shared.tsx's module doc:
 *  - ASK_SUGGESTIONS_CAP = 5 total chips.
 *  - GENERAL_ASK_SUGGESTIONS (2 items) are always the last two slots.
 *  - The remaining 3 slots are a round-robin interleave of campaign chips
 *    then niche chips (campaign[0], niche[0], campaign[1], niche[1], ...).
 *  - Each campaign/niche contributes exactly ONE chip, phrasing alternating
 *    by its own index within its tier ("most popular vids" for even, "best
 *    hooks" for odd) — never two chips for the same entity.
 *  - Blank/whitespace-only names are dropped before indexing.
 *  - No campaigns and no niches -> exactly the general chips, never empty.
 */
import { describe, it, expect } from "vitest";
import {
  buildAskSuggestions,
  GENERAL_ASK_SUGGESTIONS,
  ASK_SUGGESTIONS_CAP,
} from "@/components/inspiration/ask-shared";

describe("buildAskSuggestions", () => {
  it("pins the cap and the general list", () => {
    expect(ASK_SUGGESTIONS_CAP).toBe(5);
    expect(GENERAL_ASK_SUGGESTIONS).toEqual([
      "What are the trending formats this week?",
      "What are the trending hooks right now?",
    ]);
  });

  it("returns exactly the general chips when there are no campaigns and no niches", () => {
    expect(buildAskSuggestions({})).toEqual(GENERAL_ASK_SUGGESTIONS);
    expect(buildAskSuggestions({ campaigns: [], niches: [] })).toEqual(
      GENERAL_ASK_SUGGESTIONS,
    );
  });

  it("never returns an empty row even with no args at all", () => {
    expect(buildAskSuggestions({}).length).toBeGreaterThan(0);
  });

  it("campaign-only: alternates phrasing by index, appends the general chips", () => {
    const result = buildAskSuggestions({
      campaigns: [{ name: "Phrasly" }, { name: "Higgsfield" }],
    });
    expect(result).toEqual([
      "What are the most popular vids for Phrasly right now?",
      "What are the best hooks for Higgsfield right now?",
      ...GENERAL_ASK_SUGGESTIONS,
    ]);
  });

  it("niche-only: same alternating phrasing, appends the general chips", () => {
    const result = buildAskSuggestions({
      niches: [{ name: "Skincare" }, { name: "Fitness" }],
    });
    expect(result).toEqual([
      "What are the most popular vids for Skincare right now?",
      "What are the best hooks for Fitness right now?",
      ...GENERAL_ASK_SUGGESTIONS,
    ]);
  });

  it("both: round-robin interleaves campaign then niche before the general chips", () => {
    const result = buildAskSuggestions({
      campaigns: [{ name: "Phrasly" }, { name: "Higgsfield" }],
      niches: [{ name: "Skincare" }, { name: "Fitness" }],
    });
    // personalSlots = 5 - 2 = 3, so only the first 3 interleaved entries
    // survive: campaign[0], niche[0], campaign[1] — niche[1] is cut by the
    // cap, proving general chips are never crowded out.
    expect(result).toEqual([
      "What are the most popular vids for Phrasly right now?",
      "What are the most popular vids for Skincare right now?",
      "What are the best hooks for Higgsfield right now?",
      ...GENERAL_ASK_SUGGESTIONS,
    ]);
    expect(result).toHaveLength(5);
  });

  it("blank or whitespace-only names are skipped and never shift another entity's phrasing", () => {
    const result = buildAskSuggestions({
      campaigns: [{ name: "   " }, { name: "Phrasly" }, { name: "" }],
    });
    // "Phrasly" becomes index 0 among the SURVIVING names (blanks dropped
    // before indexing), so it gets the even-index "most popular vids"
    // phrasing, not "best hooks", and no chip ever reads "for   right now?".
    expect(result).toEqual([
      "What are the most popular vids for Phrasly right now?",
      ...GENERAL_ASK_SUGGESTIONS,
    ]);
    for (const chip of result) {
      expect(chip).not.toMatch(/for\s+right now\?/);
    }
  });

  it("over-cap: a creator with many campaigns and niches still sees only 5 chips, always ending in the general pair", () => {
    const campaigns = Array.from({ length: 12 }, (_, i) => ({
      name: `Campaign ${i}`,
    }));
    const niches = Array.from({ length: 8 }, (_, i) => ({
      name: `Niche ${i}`,
    }));
    const result = buildAskSuggestions({ campaigns, niches });

    expect(result).toHaveLength(5);
    expect(result.slice(-2)).toEqual(GENERAL_ASK_SUGGESTIONS);

    // Never 2 chips for the same campaign/niche name (no entity gets both
    // the "most popular vids" and the "best hooks" phrasing).
    const personal = result.slice(0, 3);
    const namesSeen = personal.map((s) =>
      s.replace(/^What are the (most popular vids|best hooks) for /, "").replace(
        / right now\?$/,
        "",
      ),
    );
    expect(new Set(namesSeen).size).toBe(namesSeen.length);

    // A mix, not one tier crowding the other out — since campaign[0] comes
    // first in the round-robin, the first 3 personal slots are exactly
    // campaign[0], niche[0], campaign[1].
    expect(personal).toEqual([
      "What are the most popular vids for Campaign 0 right now?",
      "What are the most popular vids for Niche 0 right now?",
      "What are the best hooks for Campaign 1 right now?",
    ]);
  });

  it("clamps a name longer than 40 chars (with a trailing ellipsis) instead of letting it blow out the chip row", () => {
    const longName =
      "Summer Skincare Refresh — Extremely Long Campaign Name For Wrap Testing";
    expect(longName.length).toBeGreaterThan(40);

    const result = buildAskSuggestions({ campaigns: [{ name: longName }] });
    const [chip] = result;

    expect(chip.startsWith("What are the most popular vids for ")).toBe(true);
    expect(chip.endsWith("… right now?")).toBe(true);
    // The clamped name portion itself never exceeds 40 chars.
    const clampedName = chip
      .replace("What are the most popular vids for ", "")
      .replace(" right now?", "");
    expect(clampedName.length).toBeLessThanOrEqual(40);
  });

  it("a single campaign with no niches still shows a 3-chip row (1 personal + 2 general)", () => {
    const result = buildAskSuggestions({ campaigns: [{ name: "Phrasly" }] });
    expect(result).toEqual([
      "What are the most popular vids for Phrasly right now?",
      ...GENERAL_ASK_SUGGESTIONS,
    ]);
  });
});
