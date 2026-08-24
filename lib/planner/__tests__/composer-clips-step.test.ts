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
  it("Plan gains it as its ONLY material step", () => {
    // ⚠️ REORDERED 2026-08-23, AND THEN CORRECTED. Owner: *"the editing step
    // should be after the set reference vdieo step in the plan flow"* — the
    // reference is the target the editor cuts TOWARD, so it is chosen first and
    // the material is dispatched second. The gate ("required when it goes to an
    // editor") stays on `clips`, the LAST step that settles its inputs. These
    // expectations described the intermediate order and were left behind by
    // that correction. See the note above `PLAN_TAIL`.
    expect(
      stepsForPath("plan", { ...MANY_CAMPAIGNS, autoEditingAvailable: true }),
    ).toEqual([
      "campaign",
      "reference",
      "clips",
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
  it("Plan without auto editing loses ONLY clips", () => {
    expect(
      stepsForPath("plan", { ...MANY_CAMPAIGNS, autoEditingAvailable: false }),
    ).toEqual([
      "campaign",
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
    // ⛳ IT DOES GAIN `reference` (2026-08-23, owner: *"the rerfernce video
    // attachment should be in both posting flows"*) — but never `clips`, which
    // is the whole point of this assertion.
    ).toEqual([
      "campaign",
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("composes with the campaign step being dropped", () => {
    expect(
      stepsForPath("plan", { campaignCount: 1, autoEditingAvailable: true }),
).toEqual([
      "reference",
      "clips",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("the reference leads into it, and it leads into the caption step", () => {
    const opts = { ...MANY_CAMPAIGNS, autoEditingAvailable: true };
    expect(nextStep("plan", "campaign", opts)).toBe("reference");
    // ⛳ `reference` FIRST: the editor must be given a target before the
    // footage. The gate still fires on `clips`, the later of the two.
    expect(nextStep("plan", "reference", opts)).toBe("clips");
    expect(nextStep("plan", "clips", opts)).toBe("caption");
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
    expect(COMPOSER_STEP_TITLES.videos).not.toContain("—");
    expect(COMPOSER_STEP_HINTS.videos).not.toContain("—");
  });
});
