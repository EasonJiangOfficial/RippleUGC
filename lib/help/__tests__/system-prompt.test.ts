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

  // ⚠️ INVERTED, NOT DELETED (2026-08-15). Was "states the trial is full Max
  // access for 7 days", asserting the prompt promised "7 days of full Max
  // access". Owner ruling: the trial is 5 posted videos with no time limit,
  // and the prompt copy was rewritten to say exactly that — so this now pins
  // the NEW claim, and also proves a reintroduced "7 days" fails here rather
  // than silently drifting back in.
  it("states the trial is 5 free posted videos with no time limit, not a day-based window", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("5 free posted videos");
    expect(HELP_SYSTEM_PROMPT).toContain("NO time limit");
    expect(HELP_SYSTEM_PROMPT).not.toContain("7 days of full Max access");
    expect(HELP_SYSTEM_PROMPT).not.toContain("7 days");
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
});

  it("quotes current V2 prices and daily caps, not retired V1 Pro $29 / Max $49", () => {
    expect(HELP_SYSTEM_PROMPT).toContain("Lite Plan");
    expect(HELP_SYSTEM_PROMPT).toContain("$49/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("$149/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("$349/mo");
    expect(HELP_SYSTEM_PROMPT).toContain("Lite 40");
    expect(HELP_SYSTEM_PROMPT).toContain("Pro 60");
    expect(HELP_SYSTEM_PROMPT).toContain("Max 100");
    // Retired V1 list prices must not be stated as current.
    expect(HELP_SYSTEM_PROMPT).not.toContain("$29/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$19/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("$39/mo");
    expect(HELP_SYSTEM_PROMPT).not.toContain("10 posts/day");
    expect(HELP_SYSTEM_PROMPT).not.toContain("30 posts/day");
  });
