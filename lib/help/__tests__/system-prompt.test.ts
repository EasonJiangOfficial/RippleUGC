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

  it("states the 2026-10-23 editing and credit-pack rules, with no plan credit clauses", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("No Ripple editors unless an editor is assigned. No credit packs.");
    expect(HELP_SYSTEM_PROMPT).toContain("Ripple's editors, with monthly editing included.");
    expect(HELP_SYSTEM_PROMPT).toContain("Ripple's editors with more monthly editing, and the AI research agent.");
    expect(HELP_SYSTEM_PROMPT).toContain("Plans include no credits. Pro and Max can buy credit packs");
    expect(HELP_SYSTEM_PROMPT).toContain("edited videos.");
    expect(HELP_SYSTEM_PROMPT).toContain("no credit card needed");
    expect(HELP_SYSTEM_PROMPT).not.toContain("What credits buy");
    expect(HELP_SYSTEM_PROMPT).not.toMatch(/credits\/month/);
    // Route paths (/campaigns) stay; the prose says "UGC deal(s)".
    expect(HELP_SYSTEM_PROMPT.replace(/\/campaigns\S*/g, "")).not.toMatch(/campaign/i);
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
  // 2026-10-23 ruling: Lite is $29 ($24/mo yearly) with 1 deal / 5 a day, Pro
  // posts 20 a day, and the old Lite subscribers keep 3 deals / 40 a day.
  it("quotes the current Lite $29 / Pro $69 / Max $99 prices and caps, not V2 or V1 ones", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("**Lite Plan** ($29/mo, or $24/mo billed yearly");
    expect(HELP_SYSTEM_PROMPT).toContain("$69/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("$99/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("Lite 5,");
    expect(HELP_SYSTEM_PROMPT).toContain("Pro 20");
    expect(HELP_SYSTEM_PROMPT).toContain("Max 40");
    expect(HELP_SYSTEM_PROMPT).toContain("keep their price and the old Lite limits: 3 UGC deals, 40 posts/day");
    // Retired V2 list prices and caps must not be stated as current.
    expect(HELP_SYSTEM_PROMPT).not.toContain("$149/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$349/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("Pro 60");
    expect(HELP_SYSTEM_PROMPT).not.toContain("Max 100");
    // Retired V1 list prices must not be stated as current. ($29 is Lite's
    // real price again since the 2026-10-23 ruling.)
    expect(HELP_SYSTEM_PROMPT).not.toContain("$19/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$39/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("30 posts/day");
  });

// SPEC CHANGE 2026-10-23: Lite is on sale again and FREE is not a choice, so
// the trial's end offers Max, Pro or Lite (as /pricing/decide does).
it("the trial's end offers Max, Pro or Lite, never Free", () => {
  expect(HELP_SYSTEM_PROMPT).toContain("keep Max, step down to Pro, or step down to Lite");
  expect(HELP_SYSTEM_PROMPT).not.toContain("drop to Free");
});
