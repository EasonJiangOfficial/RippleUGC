import { describe, expect, it } from "vitest";
import { HELP_SYSTEM_PROMPT } from "@/lib/help/system-prompt";

/**
 * The help-bot system prompt is the bot's entire knowledge base. Prose isn't
 * meaningfully unit-testable, but we CAN lock in that the current feature set
 * is present and that the previously-stale facts are gone — so the prompt can't
 * silently regress back to the old Free/Pro-only, IG+TikTok-only content.
 */
describe("HELP_SYSTEM_PROMPT", () => {
  it("covers all three connectable platforms", () => {
    for (const platform of ["Instagram", "TikTok", "YouTube"]) {
      expect(HELP_SYSTEM_PROMPT).toContain(platform);
    }
  });

  it("describes the Free / Pro / Max plan tiers (not the old Free/Pro-only set)", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("Free Plan");
    expect(HELP_SYSTEM_PROMPT).toContain("Pro Plan");
    expect(HELP_SYSTEM_PROMPT).toContain("Max Plan");
    // Old stale facts must be gone.
    expect(HELP_SYSTEM_PROMPT).not.toContain("full Pro access");
    expect(HELP_SYSTEM_PROMPT).not.toContain("up to 5 campaigns");
    expect(HELP_SYSTEM_PROMPT).not.toContain("30 uploads/day");
  });

  it("states the trial is full Max access for 7 days", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("7 days of full Max access");
  });

  it("says Ripple has no credits and uses UGC deals, not campaigns, in plan copy", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("Ripple has no credits.");
    expect(HELP_SYSTEM_PROMPT).not.toMatch(/credits\/month|credits buy|costs \d+ credits/i);
    expect(HELP_SYSTEM_PROMPT).toContain("**UGC deals** (/campaigns)");
    expect(HELP_SYSTEM_PROMPT).toContain("The trial includes 5 edited videos.");
  });

  it("names the current marquee features", () => {
    for (const feature of [
      "Auto Poster",
      "Portfolio Maker",
      "research agent",
      "pay cycle",
      "reminder",
    ]) {
      expect(HELP_SYSTEM_PROMPT.toLowerCase()).toContain(feature.toLowerCase());
    }
  });

  it("documents the creative phases and drag-between-phases planner behavior", () => {
    for (const phase of ["Not Started", "Filming", "Editing", "Posted"]) {
      expect(HELP_SYSTEM_PROMPT).toContain(phase);
    }
    expect(HELP_SYSTEM_PROMPT.toLowerCase()).toContain("drag");
  });

  it("keeps the concise-answer instruction and Feedback-tab fallback", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("2-3 sentences");
    expect(HELP_SYSTEM_PROMPT).toContain("Feedback tab");
  });

  it("says the research agent can remove and detach, not only add", () => {
    expect(HELP_SYSTEM_PROMPT).toMatch(/clear EMPTY rows/i);
    expect(HELP_SYSTEM_PROMPT).toMatch(/EXISTING rows/i);
    expect(HELP_SYSTEM_PROMPT).toMatch(/Add is not the only planner write/i);
    expect(HELP_SYSTEM_PROMPT).toMatch(/confirm card/i);
    expect(HELP_SYSTEM_PROMPT).toMatch(/Never say the research agent can only propose new rows/i);
  });
});

  // ⬅️ SPEC CHANGE 2026-10-21 (owner: "revert the prices to the previous
  // versions" — "Old plans exactly"): Pro $69 / Max $99 with 10 / 40 posts a
  // day. The V2 prices ($149 / $349) and caps (60 / 100) must not be quoted.
  // "10 posts/day" was a retired-V1 marker here; it is Pro's real cap again.
  it("quotes the restored Pro $69 / Max $99 prices and caps, not V2 or V1 ones", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("Lite Plan");
    expect(HELP_SYSTEM_PROMPT).toContain("$49/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("$69/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("$99/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("Lite 40");
    expect(HELP_SYSTEM_PROMPT).toContain("Pro 10");
    expect(HELP_SYSTEM_PROMPT).toContain("Max 40");
    // Retired V2 list prices and caps must not be stated as current.
    expect(HELP_SYSTEM_PROMPT).not.toContain("$149/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$349/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("Pro 60");
    expect(HELP_SYSTEM_PROMPT).not.toContain("Max 100");
    // Retired V1 list prices must not be stated as current.
    expect(HELP_SYSTEM_PROMPT).not.toContain("$29/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$19/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$39/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("30 posts/day");
  });
