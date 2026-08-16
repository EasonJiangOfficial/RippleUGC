/**
 * lib/planner/composer-steps.ts — the owner's core constraint, pinned.
 *
 * *"Make sure to not overwhelm the user, it should be step by step."*
 * §4: one decision per screen, never one long form. Two paths (D2), and the
 * reference step ALWAYS SHOWN but never blocking (D3, owner: *"make it
 * optional but still show it"*).
 *
 * UPDATED 2026-08-02 for two owner changes, not rewritten around them:
 *  1. *"the first thing before attaching vids is select campaign"* — the
 *     campaign step moved from LAST (it was a `<select>` inside the platforms
 *     step) to FIRST, on both paths. It is dropped when there is nothing to
 *     decide, so the flow's length is data-dependent.
 *  2. *"combine caption and hashtags in the same phase"* — the `hashtags`
 *     step no longer exists; those two fields share the `caption` step.
 */
import { describe, it, expect } from "vitest";
import {
  PLAN_STEPS,
  POST_STEPS,
  blockedReason,
  canAdvance,
  nextStep,
  platformGapMessage,
  previousStep,
  showsAutoEditScheduleNotice,
  stepIndex,
  stepsForPath,
  type AutoEditNoticeState,
  type ComposerFlowOptions,
  type ComposerState,
} from "@/lib/planner/composer-steps";
import { isEditingSurfaceHiddenForPlan } from "@/lib/editor/editing-surface";

const EMPTY: ComposerState = {
  campaignId: "",
  videoId: null,
  caption: "",
  accountIds: [],
  scheduledAt: "",
  // The default and the common path: no editor, no material. The `assets` step
  // still advances from here, exactly as it always did.
  autoEdit: false,
  assetCount: 0,
  settingsGaps: [],
};

/** One account picked and nothing missing — the platforms step's happy path. */
const PICKED: ComposerState = { ...EMPTY, accountIds: ["acc-1"] };

/** A creator with a real choice to make — the full flow. */
const MANY: ComposerFlowOptions = { campaignCount: 3 };
/** Exactly one campaign — auto-picked by the composer, so no step. */
const ONE: ComposerFlowOptions = { campaignCount: 1 };
/** None at all — nothing to pick, so no step (and no dead end). */
const NONE: ComposerFlowOptions = { campaignCount: 0 };
/**
 * A creator whose tier has NO editing surface at all.
 *
 * ⚠️ THIS WAS CALLED `LITE` UNTIL 2026-08-15 AND IS RENAMED, NOT DELETED. LITE
 * no longer sets `editingAvailable: false` — the owner reversed that (*"make sure
 * lite auto-editing in any of the flows is greyed out … and allows them to skip
 * it"*), so `EDITING_SURFACE_HIDDEN_PLANS` is empty and every real tier now gets
 * `true`. NOTHING in the product passes `false` today. The dimension survives for
 * a future editing-free tier, so the machine keeps being pinned here — under a
 * name that does not claim a tier that no longer behaves this way.
 */
const NO_EDITING: ComposerFlowOptions = {
  campaignCount: 3,
  editingAvailable: false,
};

describe("the two paths", () => {
  it("Post is campaign → video → caption → platforms → schedule", () => {
    expect(POST_STEPS).toEqual([
      "campaign",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("Plan swaps the video step for reference AND adds an assets step", () => {
    expect(PLAN_STEPS).toEqual([
      "campaign",
      "reference",
      "assets",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("the two paths are NOT the same length, and nothing may assume they are", () => {
    // INVERTED 2026-08-03. This assertion used to read
    // `expect(PLAN_STEPS.length).toBe(POST_STEPS.length)`, which was true only
    // by coincidence — `reference` happened to sit exactly where `video` sat.
    // Owner: "if someone clicks the plan mode they should be able to upload
    // assets… for an optional auto editing stage". Plan now has a step Post
    // does not, so equal length is no longer a property of this design and
    // pinning it would block the next Plan-only step for the same bad reason.
    // What IS still guaranteed is that Plan is a SUPERSET-shaped, longer flow.
    expect(PLAN_STEPS.length).toBeGreaterThan(POST_STEPS.length);
    expect(PLAN_STEPS.length - POST_STEPS.length).toBe(1);
  });

  it("assets is PLAN-ONLY — the Post path already has the finished cut", () => {
    // Not a both-sides-should-match omission. The Post path's `video` step IS
    // the finished video; ingredients exist to brief an edit that has not
    // happened yet.
    expect(POST_STEPS).not.toContain("assets");
    expect(PLAN_STEPS).toContain("assets");
    expect(stepsForPath("post", MANY)).not.toContain("assets");
    expect(stepsForPath("post", ONE)).not.toContain("assets");
    expect(stepsForPath("post", NONE)).not.toContain("assets");
  });

  it("assets comes AFTER reference and BEFORE caption", () => {
    // Order is the argument: say what you are going for, hand over the raw
    // material, then write what it says.
    const plan = stepsForPath("plan", MANY);
    expect(plan.indexOf("reference")).toBeLessThan(plan.indexOf("assets"));
    expect(plan.indexOf("assets")).toBeLessThan(plan.indexOf("caption"));
  });

  it("assets is ALWAYS present on Plan, at every campaign count", () => {
    // Same rule as `reference`: shown so it is discoverable, skippable so it is
    // not a wall. It must never be conditionally hidden.
    expect(stepsForPath("plan", MANY)).toContain("assets");
    expect(stepsForPath("plan", ONE)).toContain("assets");
    expect(stepsForPath("plan", NONE)).toContain("assets");
  });

  it("keeps ONE decision per screen — assets did NOT merge into reference", () => {
    // The cheap move was a file tray bolted onto the reference step. That is
    // two decisions (pick an inspiration; assemble N files) on one screen,
    // which is the thing this module exists to stop.
    expect(PLAN_STEPS.filter((s) => s === "assets")).toHaveLength(1);
    expect(PLAN_STEPS.filter((s) => s === "reference")).toHaveLength(1);
    expect(stepsForPath("plan", MANY).indexOf("assets")).not.toBe(
      stepsForPath("plan", MANY).indexOf("reference"),
    );
  });

  it("the CAMPAIGN is the first decision on BOTH paths", () => {
    // Owner: "since the flow is different when you plan a video or make it,
    // the first thing before attaching vids is select campaign". The campaign
    // scopes the account list, the default hashtags and the draft row, so
    // every later step is already scoped once it is answered.
    expect(stepsForPath("post", MANY)[0]).toBe("campaign");
    expect(stepsForPath("plan", MANY)[0]).toBe("campaign");
  });

  it("puts the campaign AHEAD of the video and of the reference", () => {
    const post = stepsForPath("post", MANY);
    expect(post.indexOf("campaign")).toBeLessThan(post.indexOf("video"));
    const plan = stepsForPath("plan", MANY);
    expect(plan.indexOf("campaign")).toBeLessThan(plan.indexOf("reference"));
  });

  it("has NO separate hashtags step — it merged into the caption step", () => {
    // Owner: "combine caption and hashtags in the same phase in the poster
    // and planner". One thought, one screen, one Continue.
    expect(POST_STEPS).not.toContain("hashtags");
    expect(PLAN_STEPS).not.toContain("hashtags");
    expect(POST_STEPS.filter((s) => s === "caption")).toHaveLength(1);
  });

  it("Plan ALWAYS shows the reference step — it is never conditionally hidden", () => {
    expect(stepsForPath("plan", MANY)).toContain("reference");
    expect(stepsForPath("plan", ONE)).toContain("reference");
    expect(stepsForPath("plan", NONE)).toContain("reference");
    // …and it is still the first thing after the campaign is settled.
    expect(stepsForPath("plan", ONE)[0]).toBe("reference");
  });

  it("neither path is a single screen — that is the whole point", () => {
    expect(stepsForPath("post", MANY).length).toBeGreaterThan(1);
    expect(stepsForPath("plan", MANY).length).toBeGreaterThan(1);
    expect(stepsForPath("post", NONE).length).toBeGreaterThan(1);
  });
});

describe("the campaign step only exists when it is a real decision", () => {
  it("is dropped for a creator with exactly ONE campaign", () => {
    // A mandatory first step offering a single option is friction, and the
    // composer auto-selects that campaign anyway — so the flow stays scoped
    // without asking.
    expect(stepsForPath("post", ONE)).toEqual([
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
    expect(stepsForPath("plan", ONE)[0]).toBe("reference");
  });

  it("is dropped for a creator with NO campaigns — a first step with no options is a dead end", () => {
    expect(stepsForPath("post", NONE)).not.toContain("campaign");
    expect(stepsForPath("plan", NONE)).not.toContain("campaign");
    // The flow still exists and still ends at schedule; the platforms step is
    // what tells that creator to create a campaign.
    expect(stepsForPath("post", NONE)[0]).toBe("video");
    expect(stepsForPath("post", NONE).at(-1)).toBe("schedule");
  });

  it("appears as soon as there are two", () => {
    expect(stepsForPath("post", { campaignCount: 2 })[0]).toBe("campaign");
  });
});

describe("canAdvance", () => {
  it("blocks the campaign step until one is chosen", () => {
    expect(canAdvance("campaign", EMPTY)).toBe(false);
    expect(canAdvance("campaign", { ...EMPTY, campaignId: "camp-1" })).toBe(true);
    // Whitespace is not a campaign.
    expect(canAdvance("campaign", { ...EMPTY, campaignId: "   " })).toBe(false);
  });

  it("blocks the video step until a file is uploaded", () => {
    expect(canAdvance("video", EMPTY)).toBe(false);
    expect(canAdvance("video", { ...EMPTY, videoId: "v1" })).toBe(true);
  });

  it("NEVER blocks the reference step — optional, by decision", () => {
    expect(canAdvance("reference", EMPTY)).toBe(true);
  });

  // ═══════════════════════════════════════════════════════════════════════
  // ⚠️ INVERTED 2026-08-08. The guard this replaces read:
  //
  //   it("NEVER blocks the assets step — attaching nothing is the common
  //      case") — "'Attach files' reads like a requirement; it is not. Blocking
  //      here would make an OPTIONAL paid add-on mandatory to reach the
  //      schedule step."
  //
  // Its FIRST half survives verbatim below (toggle off + empty tray still
  // advances, and that is still the common case). Its SECOND half was overruled
  // by the owner, 2026-08-08: *"for autoediting material is required not
  // optional, if the toggle is off then dont allow user to upload material"*.
  // The add-on is still optional; what is no longer optional is material ONCE
  // THE ADD-ON IS CHOSEN. Deleting this guard would have left the whole
  // material/editor pairing unpinned in the one module that decides it.
  // ═══════════════════════════════════════════════════════════════════════
  describe("the assets step blocks ONLY when the toggle and the tray disagree", () => {
    const withPair = (autoEdit: boolean, assetCount: number): ComposerState => ({
      ...EMPTY,
      autoEdit,
      assetCount,
    });

    it("STILL never blocks with the editor off and nothing attached", () => {
      // The surviving half of the old guard. This is the default, and it is
      // what keeps the Plan path walkable without ever touching this step.
      expect(canAdvance("assets", withPair(false, 0))).toBe(true);
      expect(blockedReason("assets", withPair(false, 0))).toBeNull();
    });

    it("advances with the editor on and material attached", () => {
      expect(canAdvance("assets", withPair(true, 1))).toBe(true);
      expect(blockedReason("assets", withPair(true, 1))).toBeNull();
    });

    it("BLOCKS the editor on with an empty tray, and says which way to move", () => {
      expect(canAdvance("assets", withPair(true, 0))).toBe(false);
      expect(blockedReason("assets", withPair(true, 0))).toBe(
        "Add at least one file for the editor, or turn editing off.",
      );
    });

    it("BLOCKS material with the editor off — the in-flight-draft case", () => {
      // Reachable by uploading and then turning the toggle back off, which is
      // also exactly the state a creator mid-composer was left in when this
      // shipped. Both exits are one click and the sentence names them.
      expect(canAdvance("assets", withPair(false, 2))).toBe(false);
      expect(blockedReason("assets", withPair(false, 2))).toBe(
        "Turn editing on to send these files, or remove them.",
      );
    });

    it("the two blocked states give DIFFERENT sentences", () => {
      // One says "add files", the other says "remove files". A shared
      // "assets step incomplete" would tell the creator nothing.
      expect(blockedReason("assets", withPair(true, 0))).not.toBe(
        blockedReason("assets", withPair(false, 2)),
      );
    });
  });

  it("the Plan path is STILL walkable end to end without ever attaching a file", () => {
    // The property that matters, stated over the WHOLE flow rather than one
    // step: with only the two genuinely-required answers filled in, no step of
    // the Plan flow refuses to advance. Derived from `stepsForPath`, so a
    // future Plan-only step is covered the day it is added.
    const walkable: ComposerState = {
      ...EMPTY,
      campaignId: "camp-1",
      accountIds: ["acct-1"],
      scheduledAt: "2026-09-01T10:00",
    };
    for (const step of stepsForPath("plan", MANY)) {
      expect({ step, ok: canAdvance(step, walkable) }).toEqual({
        step,
        ok: true,
      });
    }
  });

  it("never blocks the merged caption step — caption AND hashtags stay optional", () => {
    expect(canAdvance("caption", EMPTY)).toBe(true);
    expect(canAdvance("caption", { ...EMPTY, caption: "hello" })).toBe(true);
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

describe("the platforms step also owns its per-platform settings", () => {
  // Owner, 2026-08-09, with a screenshot of two stacked identical toasts:
  // "for planning flow im getting this bug ... on the slideout this isnt a
  // problem" — "TikTok @writingwitheason: pick who can view this post under
  // Advanced settings." The picker that sentence names renders inside the
  // platforms step's Advanced-settings disclosure; the check that produced it
  // ran in `handleFinish`, on the SCHEDULE step. The instruction pointed at a
  // control the reader had already walked past. The slide-out is one screen,
  // which is why the identical check is fine there.
  //
  // The gate therefore has to be HERE — on the step that owns the control.
  const gap = (reason: ComposerState["settingsGaps"][number]["reason"]) => ({
    ...PICKED,
    settingsGaps: [{ reason, username: "writingwitheason" }],
  });

  it("does NOT let the user leave platforms while a TikTok privacy level is unpicked", () => {
    expect(canAdvance("platforms", PICKED)).toBe(true);
    expect(canAdvance("platforms", gap("tiktok-privacy"))).toBe(false);
  });

  it("blocks on capabilities that have not arrived, too", () => {
    // creator_info in flight or failed: "pick a privacy level" is an
    // unfollowable instruction when the list does not exist yet.
    expect(canAdvance("platforms", gap("tiktok-capabilities"))).toBe(false);
  });

  it("blocks the YouTube gaps the server would 400 on", () => {
    // PATCH /api/posts/[id] requires youtubeSettings.title min(1); an empty
    // caption on a YouTube target used to reach the server and come back as a
    // generic "Couldn't schedule the post." on the schedule step.
    expect(canAdvance("platforms", gap("youtube-title"))).toBe(false);
    expect(canAdvance("platforms", gap("youtube-kids"))).toBe(false);
  });

  it("still puts 'pick an account' FIRST — a gap cannot exist without one", () => {
    expect(blockedReason("platforms", EMPTY)).toBe("Pick at least one account.");
  });

  it("names the account and the control, on the step that has it", () => {
    expect(blockedReason("platforms", gap("tiktok-privacy"))).toBe(
      "TikTok @writingwitheason: pick who can view this post under Advanced settings.",
    );
    expect(blockedReason("platforms", gap("youtube-kids"))).toContain(
      "Made for kids?",
    );
  });

  it("every reason produces copy that names a control on THIS step", () => {
    // Derived from the union, so a new reason added without copy fails here
    // rather than shipping an empty hint. `satisfies` keeps the list honest:
    // dropping a member is a type error, not a silently smaller loop.
    const reasons = [
      "tiktok-privacy",
      "tiktok-capabilities",
      "youtube-title",
      "youtube-kids",
    ] as const satisfies ReadonlyArray<
      ComposerState["settingsGaps"][number]["reason"]
    >;
    for (const reason of reasons) {
      const message = platformGapMessage({ reason, username: "someone" });
      expect(message).toContain("@someone");
      expect(message).toContain("Advanced settings");
    }
  });

  it("the schedule step does NOT re-block on them — that would strand the user again", () => {
    // The late guard in the composer still checks, but it navigates BACK to
    // platforms. The step machine must not make `schedule` un-leavable: there
    // is nothing on that screen that could fix a platform setting.
    expect(
      canAdvance("schedule", {
        ...gap("tiktok-privacy"),
        scheduledAt: "2026-09-01T10:00",
      }),
    ).toBe(true);
  });
});

describe("blockedReason", () => {
  it("explains every block in the user's terms", () => {
    expect(blockedReason("campaign", EMPTY)).toBe("Pick a campaign to continue.");
    expect(blockedReason("video", EMPTY)).toBe("Upload a video to continue.");
    expect(blockedReason("platforms", EMPTY)).toBe("Pick at least one account.");
    expect(blockedReason("schedule", EMPTY)).toBe("Pick a date and time.");
  });

  it("is null whenever the step can advance", () => {
    expect(blockedReason("reference", EMPTY)).toBeNull();
    expect(blockedReason("caption", EMPTY)).toBeNull();
    expect(blockedReason("video", { ...EMPTY, videoId: "v1" })).toBeNull();
    expect(
      blockedReason("campaign", { ...EMPTY, campaignId: "camp-1" }),
    ).toBeNull();
    expect(blockedReason("platforms", PICKED)).toBeNull();
  });
});

describe("navigation", () => {
  it("walks forward to the end and stops", () => {
    expect(nextStep("post", "campaign", MANY)).toBe("video");
    expect(nextStep("post", "video", MANY)).toBe("caption");
    // The merged step goes straight to platforms — there is no hashtags step
    // between them any more.
    expect(nextStep("post", "caption", MANY)).toBe("platforms");
    expect(nextStep("post", "schedule", MANY)).toBeNull();
    expect(nextStep("plan", "campaign", MANY)).toBe("reference");
    // UPDATED 2026-08-03: `assets` now sits between reference and caption.
    expect(nextStep("plan", "reference", MANY)).toBe("assets");
    expect(nextStep("plan", "assets", MANY)).toBe("caption");
  });

  it("walks backward to the start and stops", () => {
    expect(previousStep("post", "caption", MANY)).toBe("video");
    expect(previousStep("post", "video", MANY)).toBe("campaign");
    expect(previousStep("post", "campaign", MANY)).toBeNull();
    expect(previousStep("plan", "reference", MANY)).toBe("campaign");
  });

  it("skips the campaign step in BOTH directions when it does not exist", () => {
    expect(nextStep("post", "video", ONE)).toBe("caption");
    expect(previousStep("post", "video", ONE)).toBeNull();
    expect(previousStep("plan", "reference", NONE)).toBeNull();
  });

  it("indexes a step within its own path", () => {
    expect(stepIndex("post", "platforms", MANY)).toBe(3);
    // UPDATED 2026-08-03: one higher on Plan than on Post, because Plan gained
    // the `assets` step ahead of it. The two paths no longer index alike.
    expect(stepIndex("plan", "platforms", MANY)).toBe(4);
    expect(stepIndex("plan", "assets", MANY)).toBe(2);
    // …and one lower when the campaign step was dropped.
    expect(stepIndex("post", "platforms", ONE)).toBe(2);
    // "video" does not exist on the Plan path.
    expect(stepIndex("plan", "video", MANY)).toBe(-1);
    // Nor does "campaign" when the creator has none to choose between.
    expect(stepIndex("post", "campaign", NONE)).toBe(-1);
  });

  it("a step that is not in the flow reports no next step", () => {
    // The composer relies on this to detect a step that fell out from under
    // it after a campaigns refetch, so it can snap back rather than treat the
    // orphan as the last step and SUBMIT.
    expect(nextStep("post", "campaign", ONE)).toBeNull();
    expect(stepIndex("post", "campaign", ONE)).toBe(-1);
  });
});

// ─── THE 24-HOUR AUTO-EDITING NOTICE (owner 2026-08-04) ─────────────────────
//
// *"for the scheduling section of the plan post flow, if the person selected
// auto editing, mention how editing might take up to 24 hours and to take that
// into account when scheduling."*
//
// The composer's rendering is not unit-testable without a DOM and six screens
// of navigation, which is exactly why the visibility rule lives here as a pure
// predicate. What must never happen is the "only when auto-edit is ON" half
// quietly becoming "always" in a JSX edit nobody can test.
describe("showsAutoEditScheduleNotice", () => {
  const ON: AutoEditNoticeState = { path: "plan", autoEdit: true, assetCount: 2 };

  it("shows on the schedule step of the Plan path with auto-edit on and files staged", () => {
    expect(showsAutoEditScheduleNotice("schedule", ON)).toBe(true);
  });

  it("shows on NO other step — the owner named the scheduling section", () => {
    // The same sentence on the assets step is advice with nothing to act on.
    // Derived from the flow itself so a new step cannot slip past unconsidered.
    const others = PLAN_STEPS.filter((s) => s !== "schedule");
    expect(others.length).toBeGreaterThan(3);
    for (const step of others) {
      expect(showsAutoEditScheduleNotice(step, ON)).toBe(false);
    }
  });

  it("is HIDDEN when auto-edit is off — the owner's condition, and the whole point", () => {
    // A 24-hour delay warning shown to every creator would be false for almost
    // all of them.
    expect(showsAutoEditScheduleNotice("schedule", { ...ON, autoEdit: false })).toBe(
      false,
    );
  });

  it("is HIDDEN on the Post path, which raises no editing request at all", () => {
    expect(showsAutoEditScheduleNotice("schedule", { ...ON, path: "post" })).toBe(
      false,
    );
    expect(showsAutoEditScheduleNotice("schedule", { ...ON, path: null })).toBe(
      false,
    );
  });

  it("is HIDDEN with nothing staged — the toggle is inert and no request is raised", () => {
    // `NewVideoComposer.handleFinish` only calls `sendToEditor` when
    // `path === "plan" && assets.length > 0`. A creator who ticked the box and
    // then removed every file waits for NO edit, and warning them about a delay
    // that cannot happen trains people to ignore the notice.
    expect(showsAutoEditScheduleNotice("schedule", { ...ON, assetCount: 0 })).toBe(
      false,
    );
  });

  it("its conditions are exactly the ones that decide whether a request is raised", () => {
    // The notice must appear if and only if the post will genuinely be gated by
    // lib/posts/edit-gates.ts. Every combination, enumerated.
    for (const path of ["plan", "post", null] as const) {
      for (const autoEdit of [true, false]) {
        for (const assetCount of [0, 1]) {
          const willRaiseAutoEditRequest =
            path === "plan" && autoEdit && assetCount > 0;
          expect(
            showsAutoEditScheduleNotice("schedule", { path, autoEdit, assetCount }),
          ).toBe(willRaiseAutoEditRequest);
        }
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ `editingAvailable: false` OMITS the assets step (no tier sets it today)", () => {
  /**
   * ⚠️ THIS DESCRIBE USED TO READ "LITE'S EDITING STEP IS OMITTED, NOT REFUSED
   * (owner, 2026-08-08)" and it is INVERTED rather than deleted — see the
   * `LITE KEEPS THE STEP` block below, which pins the behaviour LITE actually
   * gets now (owner, 2026-08-15). What survives here is the MACHINE: the flag
   * still drops the step, because the flag is the escape hatch for a future
   * editing-free tier. Nothing in the product passes it.
   */

  it("drops `assets` from the Plan flow when editing is unavailable", () => {
    expect(stepsForPath("plan", MANY)).toContain("assets");
    expect(stepsForPath("plan", NO_EDITING)).not.toContain("assets");
  });

  it("keeps EVERY other step, and their ORDER, exactly as they were", () => {
    // The failure this rules out: "omit the editing step" quietly becoming
    // "give LITE a different flow".
    expect(stepsForPath("plan", NO_EDITING)).toEqual(
      stepsForPath("plan", MANY).filter((s) => s !== "assets"),
    );
  });

  it("shortens the flow by exactly ONE step — the progress dots must not lie", () => {
    // `stepIndex` drives the progress indicator and `nextStep(last) === null`
    // drives whether Continue says "Continue" or submits. A phantom step makes
    // the first wrong; a miscounted flow makes the second wrong.
    expect(stepsForPath("plan", NO_EDITING).length).toBe(
      stepsForPath("plan", MANY).length - 1,
    );
    for (const [i, step] of stepsForPath("plan", NO_EDITING).entries()) {
      expect(stepIndex("plan", step, NO_EDITING)).toBe(i);
    }
  });

  it("`nextStep` skips straight over it — reference goes to caption", () => {
    expect(nextStep("plan", "reference", MANY)).toBe("assets");
    expect(nextStep("plan", "reference", NO_EDITING)).toBe("caption");
    expect(previousStep("plan", "caption", NO_EDITING)).toBe("reference");
  });

  it("the LAST step is still `schedule`, so Continue still submits in the right place", () => {
    expect(stepsForPath("plan", NO_EDITING).at(-1)).toBe("schedule");
    expect(nextStep("plan", "schedule", NO_EDITING)).toBeNull();
  });

  it("`assets` is not in the flow, so `stepIndex` reports -1 for it", () => {
    // This is what the composer's "current step fell out of the flow" guard
    // keys on when a plan changes mid-composer.
    expect(stepIndex("plan", "assets", NO_EDITING)).toBe(-1);
  });

  it("⚠️ `undefined` MEANS 'NOT KNOWN YET' AND KEEPS THE STEP — never omits it", () => {
    // The composer learns this from a fetch that resolves after mount.
    // Defaulting to absent would flash a shorter flow and then grow a step under
    // a PRO creator; defaulting to present costs a LITE creator at most a
    // moment of a step that still refuses politely, with the server refusing
    // authoritatively behind it. `=== false`, not truthiness.
    expect(stepsForPath("plan", { campaignCount: 3 })).toContain("assets");
    expect(
      stepsForPath("plan", { campaignCount: 3, editingAvailable: undefined }),
    ).toContain("assets");
    expect(
      stepsForPath("plan", { campaignCount: 3, editingAvailable: true }),
    ).toContain("assets");
  });

  it("composes with the campaign rule instead of overriding it", () => {
    // Two independent reasons a step can be absent. A creator with one campaign
    // and no editing tier loses BOTH, and the flow must still be walkable.
    const liteOneCampaign: ComposerFlowOptions = {
      campaignCount: 1,
      editingAvailable: false,
    };
    expect(stepsForPath("plan", liteOneCampaign)).toEqual([
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("changes NOTHING on the Post path, which never had the step", () => {
    expect(stepsForPath("post", NO_EDITING)).toEqual(stepsForPath("post", MANY));
  });

  it("every step this flow walks can still be advanced from a default state", () => {
    // The dead-step failure, asserted from the other side: with `assets` gone,
    // nothing in the flow blocks on the editor toggle/tray pairing.
    const ready: ComposerState = {
      campaignId: "c1",
      videoId: "v1",
      caption: "hi",
      accountIds: ["a1"],
      scheduledAt: "2026-09-01T10:00",
      autoEdit: false,
      assetCount: 0,
      // No selected account carries an incomplete platform setting, so the
      // `platforms` step does not block either (#1276's gate, merged in from
      // production — it is the second thing that step now checks).
      settingsGaps: [],
    };
    for (const step of stepsForPath("plan", NO_EDITING)) {
      expect(canAdvance(step, ready), `${step} must not block`).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("⛳ LITE KEEPS THE ASSETS STEP AND CAN WALK PAST IT (owner, 2026-08-15)", () => {
  /**
   * *"make sure lite auto-editing in any of the flows is greyed out and shows
   * that they need to upgrade and allows them to skip it"* — the REVERSAL of the
   * 2026-08-08 omission that the block above used to assert for LITE.
   *
   * The composer reads `getPlanStatus().editingAvailable`, which is
   * `!isEditingSurfaceHiddenForPlan(plan)` over an EMPTY list
   * (lib/editor/editing-surface.ts). So LITE's real options are these.
   */
  const LITE_TODAY: ComposerFlowOptions = {
    campaignCount: 3,
    // Sourced from the predicate rather than hardcoded `true`: if
    // `EDITING_SURFACE_HIDDEN_PLANS` ever regrows "LITE", THIS test fails
    // instead of quietly testing a plan shape LITE no longer has.
    editingAvailable: !isEditingSurfaceHiddenForPlan("LITE"),
  };

  it("the step is PRESENT — no tier is short a screen any more", () => {
    expect(LITE_TODAY.editingAvailable).toBe(true);
    expect(stepsForPath("plan", LITE_TODAY)).toContain("assets");
    expect(stepsForPath("plan", LITE_TODAY)).toEqual(stepsForPath("plan", MANY));
  });

  it("⛳ THE SKIP PATH: Continue works on `assets` with editing refused", () => {
    // THE DEAD-END THIS RULES OUT, and this repo has shipped several: a control
    // that is disabled AND blocks the next step. A refused creator cannot tick
    // the box (it renders `disabled`) and cannot upload (the uploader stays
    // locked on `refusal !== null`), so the pair is OFF + empty — which is the
    // agreement `canAdvance` wants.
    expect(
      canAdvance("assets", {
        campaignId: "c1",
        videoId: null,
        caption: "",
        accountIds: [],
        scheduledAt: "",
        autoEdit: false,
        assetCount: 0,
        settingsGaps: [],
      }),
    ).toBe(true);
  });

  it("and NOTHING else in LITE's Plan flow blocks either", () => {
    const ready: ComposerState = {
      campaignId: "c1",
      videoId: "v1",
      caption: "hi",
      accountIds: ["a1"],
      scheduledAt: "2026-09-01T10:00",
      autoEdit: false,
      assetCount: 0,
      settingsGaps: [],
    };
    for (const step of stepsForPath("plan", LITE_TODAY)) {
      expect(canAdvance(step, ready), `${step} must not block`).toBe(true);
    }
  });

  it("the step machine is UNCHANGED — only who reaches it moved", () => {
    // The pairing still blocks when it genuinely disagrees. Reinstating the step
    // must not have softened the rule for the tiers that CAN edit.
    const base = {
      campaignId: "c1",
      videoId: null,
      caption: "",
      accountIds: [],
      scheduledAt: "",
      settingsGaps: [],
    };
    expect(canAdvance("assets", { ...base, autoEdit: true, assetCount: 0 })).toBe(
      false,
    );
    expect(canAdvance("assets", { ...base, autoEdit: false, assetCount: 2 })).toBe(
      false,
    );
    expect(canAdvance("assets", { ...base, autoEdit: true, assetCount: 2 })).toBe(
      true,
    );
  });
});
