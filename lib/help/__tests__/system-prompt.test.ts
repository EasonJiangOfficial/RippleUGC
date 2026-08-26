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

  it("states the trial is five free posts with NO time limit", () => {
    // ⚠️ UPDATED FOR THE OWNER RULING (2026-08-15). The support bot was the
    // worst of the contradictions: it told live users about a 7-day trial the
    // product had retired, so its answers actively misinformed.
    expect(HELP_SYSTEM_PROMPT).toContain("5 free posts on full Max access");
    expect(HELP_SYSTEM_PROMPT).toContain("THERE IS NO TIME LIMIT");
    expect(HELP_SYSTEM_PROMPT).not.toContain("7 days of full Max access");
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
