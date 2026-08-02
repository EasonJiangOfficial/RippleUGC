/**
 * lib/planner/composer-steps.ts — the owner's core constraint, pinned.
 *
 * *"Make sure to not overwhelm the user, it should be step by step."*
 * §4: one decision per screen, never one long form. Two paths (D2), and the
 * reference step ALWAYS SHOWN but never blocking (D3, owner: *"make it
 * optional but still show it"*).
 */
import { describe, it, expect } from "vitest";
import {
  PLAN_STEPS,
  POST_STEPS,
  blockedReason,
  canAdvance,
  nextStep,
  previousStep,
  stepIndex,
  stepsForPath,
  type ComposerState,
} from "@/lib/planner/composer-steps";

const EMPTY: ComposerState = {
  videoId: null,
  caption: "",
  accountIds: [],
  scheduledAt: "",
};

describe("the two paths", () => {
  it("Post is video → caption → hashtags → platforms → schedule", () => {
    expect(POST_STEPS).toEqual([
      "video",
      "caption",
      "hashtags",
      "platforms",
      "schedule",
    ]);
  });

  it("Plan swaps the video step for a reference step, same length", () => {
    expect(PLAN_STEPS).toEqual([
      "reference",
      "caption",
      "hashtags",
      "platforms",
      "schedule",
    ]);
    expect(PLAN_STEPS.length).toBe(POST_STEPS.length);
  });

  it("Plan ALWAYS shows the reference step — it is never conditionally hidden", () => {
    expect(stepsForPath("plan")[0]).toBe("reference");
  });

  it("neither path is a single screen — that is the whole point", () => {
    expect(stepsForPath("post").length).toBeGreaterThan(1);
    expect(stepsForPath("plan").length).toBeGreaterThan(1);
  });
});

describe("canAdvance", () => {
  it("blocks the video step until a file is uploaded", () => {
    expect(canAdvance("video", EMPTY)).toBe(false);
    expect(canAdvance("video", { ...EMPTY, videoId: "v1" })).toBe(true);
  });

  it("NEVER blocks the reference step — optional, by decision", () => {
    expect(canAdvance("reference", EMPTY)).toBe(true);
  });

  it("never blocks on an empty caption or empty hashtags", () => {
    expect(canAdvance("caption", EMPTY)).toBe(true);
    expect(canAdvance("hashtags", EMPTY)).toBe(true);
  });

  it("blocks platforms until at least one account is picked", () => {
    // A post with zero targets can never publish — the planner already has to
    // warn about exactly this shape ("targetless draft presenting as
    // SCHEDULED"), so the composer must not be able to create one.
    expect(canAdvance("platforms", EMPTY)).toBe(false);
    expect(canAdvance("platforms", { ...EMPTY, accountIds: ["a"] })).toBe(true);
  });

  it("blocks schedule until a time is chosen", () => {
    expect(canAdvance("schedule", EMPTY)).toBe(false);
    expect(
      canAdvance("schedule", { ...EMPTY, scheduledAt: "2026-09-01T10:00" }),
    ).toBe(true);
  });
});

describe("blockedReason", () => {
  it("explains every block in the user's terms", () => {
    expect(blockedReason("video", EMPTY)).toBe("Upload a video to continue.");
    expect(blockedReason("platforms", EMPTY)).toBe("Pick at least one account.");
    expect(blockedReason("schedule", EMPTY)).toBe("Pick a date and time.");
  });

  it("is null whenever the step can advance", () => {
    expect(blockedReason("reference", EMPTY)).toBeNull();
    expect(blockedReason("caption", EMPTY)).toBeNull();
    expect(blockedReason("video", { ...EMPTY, videoId: "v1" })).toBeNull();
  });
});

describe("navigation", () => {
  it("walks forward to the end and stops", () => {
    expect(nextStep("post", "video")).toBe("caption");
    expect(nextStep("post", "schedule")).toBeNull();
    expect(nextStep("plan", "reference")).toBe("caption");
  });

  it("walks backward to the start and stops", () => {
    expect(previousStep("post", "caption")).toBe("video");
    expect(previousStep("post", "video")).toBeNull();
    expect(previousStep("plan", "reference")).toBeNull();
  });

  it("indexes a step within its own path", () => {
    expect(stepIndex("post", "platforms")).toBe(3);
    expect(stepIndex("plan", "platforms")).toBe(3);
    // "video" does not exist on the Plan path.
    expect(stepIndex("plan", "video")).toBe(-1);
  });
});
