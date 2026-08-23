/**
 * The Plan path's clips step.
 *
 * Owner, 2026-08-18: *"for the plan flow I still dont see the page for
 * uploading clips for auto editing, copy the same flow on v2"*.
 *
 * The Plan path has no `video` step by design — you are planning something you
 * have not shot. But raw footage headed for an editor is a different thing
 * from a finished cut, and there was no screen for it anywhere in the flow, so
 * a creator walked the whole Plan path without ever seeing the words "upload
 * clips".
 *
 * The step is DATA-DEPENDENT, exactly like `campaign`: it exists only for a
 * creator who can actually hand off. Anyone else must get today's flow,
 * unchanged — an extra step that leads nowhere is worse than no step.
 */
import { describe, expect, it } from "vitest";
import {
  COMPOSER_STEP_HINTS,
  COMPOSER_STEP_TITLES,
  blockedReason,
  canAdvance,
  nextStep,
  stepsForPath,
  type ComposerState,
} from "@/lib/planner/composer-steps";

const MANY_CAMPAIGNS = { campaignCount: 3 };
const EMPTY_STATE: ComposerState = {
  campaignId: "c1",
  videoId: null,
  caption: "",
  accountIds: [],
  scheduledAt: "",
  settingsGaps: [],
};

describe("the clips step exists only when the creator can hand off", () => {
  it("Plan gains it FIRST of the three material steps", () => {
    // ⚠️ REORDERED 2026-08-23. `reference` now follows both material steps,
    // because "this video needs a reference because it is going to an editor"
    // is only knowable after the clips step has answered who the editor is and
    // which videos carry clips. See the note above `PLAN_STEPS`.
    expect(
      stepsForPath("plan", { ...MANY_CAMPAIGNS, autoEditingAvailable: true }),
    ).toEqual([
      "campaign",
      "clips",
      "finished",
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  /**
   * ⚠️ RETARGETED 2026-08-23, NOT WEAKENED. "Today's flow" gained a step for
   * everyone — `finished`, the second material step the owner asked for:
   * *"have two separate steps … Both of them should be there though"*. What
   * this test guards is unchanged and still exact: a creator who cannot hand
   * off never sees `clips`.
   */
  it("Plan without auto editing keeps the finished step and loses ONLY clips", () => {
    expect(
      stepsForPath("plan", { ...MANY_CAMPAIGNS, autoEditingAvailable: false }),
    ).toEqual([
      "campaign",
      "finished",
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("omitting the flag entirely is the same as off — no surprise step", () => {
    expect(stepsForPath("plan", MANY_CAMPAIGNS)).toEqual(
      stepsForPath("plan", { ...MANY_CAMPAIGNS, autoEditingAvailable: false }),
    );
  });

  it("the POST path never gains it — it already has a video step", () => {
    expect(
      stepsForPath("post", { ...MANY_CAMPAIGNS, autoEditingAvailable: true }),
    ).toEqual(["campaign", "video", "caption", "platforms", "schedule"]);
  });

  it("composes with the campaign step being dropped", () => {
    expect(
      stepsForPath("plan", { campaignCount: 1, autoEditingAvailable: true }),
).toEqual([
      "clips",
      "finished",
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("the campaign leads into it, and it leads into the finished-video step", () => {
    const opts = { ...MANY_CAMPAIGNS, autoEditingAvailable: true };
    expect(nextStep("plan", "campaign", opts)).toBe("clips");
    expect(nextStep("plan", "clips", opts)).toBe("finished");
    // ⛳ AND `reference` COMES AFTER BOTH, which is what makes "required when it
    // goes to an editor" enforceable without ever sending anyone backwards.
    expect(nextStep("plan", "finished", opts)).toBe("reference");
    expect(nextStep("plan", "reference", opts)).toBe("caption");
  });
});

describe("the clips step never blocks", () => {
  it("advances with nothing uploaded — the footage usually does not exist yet", () => {
    expect(canAdvance("clips", EMPTY_STATE)).toBe(true);
    expect(blockedReason("clips", EMPTY_STATE)).toBeNull();
  });
});

describe("it has its own copy, and the copy names the editor's job", () => {
  it("titles and hints are present", () => {
    expect(COMPOSER_STEP_TITLES.clips).toBe("Clips for your editor");
    expect(COMPOSER_STEP_HINTS.clips).toContain("raw footage");
    // Owner: *"Uploading videos and clips for the editor is optional for the
    // planning flow"*. The copy has to say so, on the step itself.
    expect(COMPOSER_STEP_HINTS.clips).toContain("Optional");
    expect(COMPOSER_STEP_HINTS.clips).toContain("skip");
  });

  it("no em dashes in the user-facing copy", () => {
    expect(COMPOSER_STEP_TITLES.clips).not.toContain("—");
    expect(COMPOSER_STEP_HINTS.clips).not.toContain("—");
    expect(COMPOSER_STEP_TITLES.finished).not.toContain("—");
    expect(COMPOSER_STEP_HINTS.finished).not.toContain("—");
  });
});
