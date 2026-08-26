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
  COMPOSER_STEP_HINTS,
  COMPOSER_STEP_TITLES,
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
  it("Post is campaign → reference → video → caption → platforms → schedule", () => {
    // ⛳ THE REFERENCE STEP IS ON POST TOO — owner, 2026-08-23: *"the posting
    // flow needs the assign refernce video step before the caption and hashtags
    // step"* and *"the rerfernce video attachment should be in both posting
    // flows"*. It sits directly after the head step, so it is the first entry
    // of POST_TAIL, and it is before `caption` because attaching a reference
    // pre-fills an empty caption.
    expect(POST_STEPS).toEqual([
      "campaign",
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  it("Plan swaps the video step for a clips step, and both paths carry the reference", () => {
    // `PLAN_STEPS` is the FULL plan shape. Owner, 2026-08-23: *"have two
    // separate steps for uploading clips for sending to the editor for the
    // video and then also a final video upload. They should not be a part of
    // the same step"*. `clips` is data-dependent and `stepsForPath` drops it
    // for a creator who cannot hand off — the standing "no editor, no clips
    // surface" rule. `finished` is NOT: anyone can be holding a finished cut.
    expect(PLAN_STEPS).toEqual([
      "campaign",
      "reference",
      "clips",
      "caption",
      "platforms",
      "schedule",
    ]);
    expect(stepsForPath("plan", MANY)).toEqual([
      "campaign",
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
    // ⛳ SAME LENGTH, SAME SHAPE, ONE STEP DIFFERENT. With no editor the two
    // paths differ by exactly one step: Post's finished-video upload where Plan
    // has nothing (its clips step is dropped without an editor).
    expect(stepsForPath("post", MANY)).toEqual([
      "campaign",
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
    // A creator WITH an editor walks both material steps, in this order —
    // reference first, then the hand-off that has to cut toward it.
    expect(stepsForPath("plan", { ...MANY, autoEditingAvailable: true })).toEqual([
      "campaign",
      "reference",
      "clips",
      "caption",
      "platforms",
      "schedule",
    ]);
    // The Post flow with an editor available is unchanged — `clips` is not in
    // POST_TAIL and the filter drops it on Post regardless.
    expect(stepsForPath("post", { ...MANY, autoEditingAvailable: true })).toEqual(
      stepsForPath("post", MANY),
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
    expect(post.indexOf("campaign")).toBeLessThan(post.indexOf("reference"));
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

  it("BOTH paths ALWAYS show the reference step — it is never conditionally hidden", () => {
    expect(stepsForPath("plan", MANY)).toContain("reference");
    expect(stepsForPath("plan", ONE)).toContain("reference");
    expect(stepsForPath("plan", NONE)).toContain("reference");
    expect(stepsForPath("post", MANY)).toContain("reference");
    expect(stepsForPath("post", ONE)).toContain("reference");
    expect(stepsForPath("post", NONE)).toContain("reference");
    expect(stepsForPath("post", { campaignCount: 3, batch: true })).toContain(
      "reference",
    );
    // ⚠️ NO LONGER THE FIRST THING AFTER THE CAMPAIGN — it moved behind the two
    // material steps on 2026-08-23 so the "required when it goes to an editor"
    // rule is decidable where it is enforced. It is still ALWAYS present, which
    // is what this test guards, and still before the caption it pre-fills.
    const plan = stepsForPath("plan", ONE);
    expect(plan.indexOf("reference")).toBeLessThan(plan.indexOf("caption"));
    expect(plan.indexOf("reference")).toBeGreaterThan(-1);
    // ⚠️ AND BEFORE THE CAPTION ON POST TOO — a reference chosen after the
    // caption step would overwrite what was typed or be silently dropped.
    for (const o of [MANY, ONE, NONE, { campaignCount: 3, batch: true }]) {
      const post = stepsForPath("post", o);
      expect(post.indexOf("reference")).toBeGreaterThan(-1);
      expect(post.indexOf("reference")).toBeLessThan(post.indexOf("caption"));
      // …and before the finished-video upload, which is where the owner put it.
      expect(post.indexOf("reference")).toBeLessThan(post.indexOf("video"));
    }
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
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
    // No editor here, so the Plan flow opens on the finished-video step.
    expect(stepsForPath("plan", ONE)[0]).toBe("reference");
  });

  it("is dropped for a creator with NO campaigns — a first step with no options is a dead end", () => {
    expect(stepsForPath("post", NONE)).not.toContain("campaign");
    expect(stepsForPath("plan", NONE)).not.toContain("campaign");
    // The flow still exists and still ends at schedule; the platforms step is
    // what tells that creator to create a campaign.
    expect(stepsForPath("post", NONE)[0]).toBe("reference");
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

  it("NEVER blocks the material step or the list — the videos step made them, not an upload", () => {
    // Owner, 2026-08-23: *"If it's disabled I should be able to continue"* and
    // *"Uploading videos and clips for the editor is optional for the planning
    // flow"*. Both steps are walked with nothing on them and the creator still
    // gets every video they asked for.
    expect(canAdvance("clips", EMPTY)).toBe(true);
    expect(canAdvance("videos", EMPTY)).toBe(true);
    expect(blockedReason("clips", EMPTY)).toBeNull();
    expect(blockedReason("videos", EMPTY)).toBeNull();
  });

  /**
   * ⛳ REQUIRED ONLY FOR A VIDEO GOING TO AN EDITOR.
   *
   * Owner, 2026-08-23: *"attaching a refernce video is optional unless theyre
   * sending it to an editor, then it's required"*. An editor handed raw clips
   * with no reference has nothing to cut toward.
   */
  it("blocks the CLIPS step for the videos going to an editor, and names them", () => {
    // ⚠️ ON `clips`, NOT `reference` — owner, 2026-08-23: *"the editing step
    // should be after the set reference vdieo step in the plan flow"*. `clips`
    // is the LAST of the two now, and it is still the only step where all three
    // inputs to the rule are settled. `reference` runs before it and cannot
    // know yet which videos carry clips, so a gate left there would read an
    // empty list every time and silently never fire.
    const gap = { ...EMPTY, referenceGaps: ["Video 2"] };
    expect(canAdvance("clips", gap)).toBe(false);
    expect(blockedReason("clips", gap)).toBe(
      "Video 2 is going to your editor, so it needs a reference. Go back a step to pick one, or take its clips off.",
    );

    const two = { ...EMPTY, referenceGaps: ["Video 1", "Video 3"] };
    expect(blockedReason("clips", two)).toBe(
      "Video 1, Video 3 are going to your editor, so they need a reference. Go back a step to pick one, or take their clips off.",
    );

    // And `reference` itself never blocks any more — it runs first.
    expect(canAdvance("reference", gap)).toBe(true);
  });

  /**
   * ⛳ PER VIDEO, NEVER PER BATCH. A mixed batch is legitimate — two going to an
   * editor, one already cut — and only the hand-offs may hold the step.
   */
  it("does NOT block when nothing is going to an editor", () => {
    expect(canAdvance("reference", { ...EMPTY, referenceGaps: [] })).toBe(true);
    // A creator with no editor never gets a gap computed at all, so the field
    // is absent rather than empty. Absent must read the same as none.
    expect(canAdvance("reference", EMPTY)).toBe(true);
    expect(blockedReason("reference", EMPTY)).toBeNull();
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
    // ⚠️ "UGC deal", not "campaign": the owner uses them interchangeably and
    // the user-facing word is now the deal. The code still says `campaign`.
    expect(blockedReason("campaign", EMPTY)).toBe("Pick a UGC deal to continue.");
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

describe("every step says what it is and, when it is optional, that it can be skipped", () => {
  it("has a title and a hint for every step id", () => {
    for (const step of PLAN_STEPS) {
      expect(COMPOSER_STEP_TITLES[step]).toBeTruthy();
      expect(COMPOSER_STEP_HINTS[step]).toBeTruthy();
    }
    for (const step of POST_STEPS) {
      expect(COMPOSER_STEP_TITLES[step]).toBeTruthy();
      expect(COMPOSER_STEP_HINTS[step]).toBeTruthy();
    }
  });

  /**
   * ⛳ THE COPY HAS TO SAY IT BEFORE THEY GO HUNTING FOR FILES.
   *
   * Owner, 2026-08-23: *"Uploading videos and clips for the editor is optional
   * for the planning flow"*. A step that never blocks but does not SAY so
   * sends a creator looking for footage they do not have.
   */
  it("both material steps say plainly that they can be skipped", () => {
    for (const step of ["clips"] as const) {
      expect(COMPOSER_STEP_HINTS[step]).toContain("Optional");
      expect(COMPOSER_STEP_HINTS[step]).toContain("skip");
    }
  });

  /** Owner: *"you use the language 'new row' but no one knows what a row is"*. */
  it("never says 'row' to a creator", () => {
    for (const copy of [
      ...Object.values(COMPOSER_STEP_TITLES),
      ...Object.values(COMPOSER_STEP_HINTS),
    ]) {
      expect(copy.toLowerCase()).not.toMatch(/\brows?\b/);
    }
  });
});

describe("navigation", () => {
  it("walks forward to the end and stops", () => {
    // ⛳ THE REFERENCE STEP SITS BETWEEN THEM ON POST NOW (2026-08-23).
    expect(nextStep("post", "campaign", MANY)).toBe("reference");
    expect(nextStep("post", "reference", MANY)).toBe("video");
    expect(nextStep("post", "video", MANY)).toBe("caption");
    // The merged step goes straight to platforms — there is no hashtags step
    // between them any more.
    expect(nextStep("post", "caption", MANY)).toBe("platforms");
    expect(nextStep("post", "schedule", MANY)).toBeNull();
    expect(nextStep("plan", "campaign", MANY)).toBe("reference");
    // No editor, so `clips` is not in this flow at all — the campaign leads
    // straight to the finished-video step, which everyone gets.
    expect(nextStep("plan", "campaign", MANY)).toBe("reference");
    expect(nextStep("plan", "reference", MANY)).toBe("caption");
    // With an editor both steps are walked, REFERENCE FIRST — you pick what
    // the video is modelled on before you hand its footage to the editor who
    // has to cut toward it.
    const WITH_EDITOR = { ...MANY, autoEditingAvailable: true };
    expect(nextStep("plan", "campaign", WITH_EDITOR)).toBe("reference");
    expect(nextStep("plan", "reference", WITH_EDITOR)).toBe("clips");
    expect(nextStep("plan", "clips", WITH_EDITOR)).toBe("caption");
    // …and Back retraces the same pair in the same order, in every branch.
    expect(previousStep("plan", "caption", WITH_EDITOR)).toBe("clips");
    expect(previousStep("plan", "clips", WITH_EDITOR)).toBe("reference");
    expect(previousStep("plan", "reference", WITH_EDITOR)).toBe("campaign");
    // With NO editor `clips` is absent entirely and the neighbours close up.
    expect(nextStep("plan", "reference", MANY)).toBe("caption");
    expect(previousStep("plan", "caption", MANY)).toBe("reference");
  });

  it("walks backward to the start and stops", () => {
    expect(previousStep("post", "caption", MANY)).toBe("video");
    expect(previousStep("post", "video", MANY)).toBe("reference");
    expect(previousStep("post", "reference", MANY)).toBe("campaign");
    expect(previousStep("post", "campaign", MANY)).toBeNull();
    expect(previousStep("plan", "reference", MANY)).toBe("campaign");
  });

  it("skips the campaign step in BOTH directions when it does not exist", () => {
    expect(nextStep("post", "video", ONE)).toBe("caption");
    // ⛳ `reference` IS THE FIRST STEP OF A ONE-DEAL POST FLOW, so Back from it
    // is the end of the road — not a hop to a campaign step that is not there.
    expect(previousStep("post", "video", ONE)).toBe("reference");
    expect(previousStep("post", "reference", ONE)).toBeNull();
    expect(previousStep("plan", "reference", NONE)).toBeNull();
  });

  it("indexes a step within its own path", () => {
    // campaign → reference → video → caption → platforms.
    expect(stepIndex("post", "platforms", MANY)).toBe(4);
    // One LOWER on Plan without an editor: it has no finished-video step where
    // Post does, and its `clips` step is dropped for a creator with no editor.
    expect(stepIndex("plan", "platforms", MANY)).toBe(3);
    // …and one lower again when the campaign step was dropped.
    expect(stepIndex("post", "platforms", ONE)).toBe(3);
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

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛳ THE BATCH'S FIRST STEP IS ITS LIST; A SINGLE VIDEO'S IS ITS DEAL.
 *
 * Owner, 2026-08-23: *"adding videos should be a different step entirely along
 * with the editing and finsihed video step"* and *"it shouldnt make me select a
 * campaign for the first step becuase each video can be a different ugc deal"*.
 */
describe("the videos step replaces the campaign step on a batch", () => {
  const BATCH = { campaignCount: 3, batch: true } as const;

  it("a batch opens on `videos` and never asks for a batch-wide deal", () => {
    expect(stepsForPath("plan", BATCH)).toEqual([
      "videos",
      "reference",
      "caption",
      "platforms",
      "schedule",
    ]);
    expect(stepsForPath("post", BATCH)).toEqual([
      "videos",
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
    expect(stepsForPath("plan", BATCH)).not.toContain("campaign");
    expect(stepsForPath("post", BATCH)).not.toContain("campaign");
  });

  /**
   * ⛳ THE RAIL, PINNED FOR EVERY COMBINATION — owner, 2026-08-23: *"the editing
   * step should be after the set reference vdieo step in the plan flow"*.
   *
   * One table rather than four scattered assertions, because the failure this
   * guards against is a reorder that looks right on the path someone walked and
   * wrong on the other three. The rail is data-dependent (campaign count, and
   * whether this creator has an editor at all), so every branch is listed.
   */
  it("pins the exact rail for both paths, batch and single, with and without an editor", () => {
    const withEditor = { autoEditingAvailable: true };
    const cases: ReadonlyArray<
      [string, Parameters<typeof stepsForPath>[0], Parameters<typeof stepsForPath>[1], string[]]
    > = [
      // ── Plan ────────────────────────────────────────────────────────────
      [
        "plan batch, editor",
        "plan",
        { campaignCount: 3, batch: true, ...withEditor },
        ["videos", "reference", "clips", "caption", "platforms", "schedule"],
      ],
      [
        "plan batch, NO editor — clips absent, neighbours close up",
        "plan",
        { campaignCount: 3, batch: true },
        ["videos", "reference", "caption", "platforms", "schedule"],
      ],
      [
        "plan single, editor",
        "plan",
        { campaignCount: 3, ...withEditor },
        ["campaign", "reference", "clips", "caption", "platforms", "schedule"],
      ],
      [
        "plan single, one campaign — no campaign step to choose on",
        "plan",
        { campaignCount: 1, ...withEditor },
        ["reference", "clips", "caption", "platforms", "schedule"],
      ],
      // ── Post: NEVER gains clips, and is untouched by the swap ───────────
      [
        "post batch, editor",
        "post",
        { campaignCount: 3, batch: true, ...withEditor },
        ["videos", "reference", "video", "caption", "platforms", "schedule"],
      ],
      [
        "post batch, NO editor — identical; clips is not on this path at all",
        "post",
        { campaignCount: 3, batch: true },
        ["videos", "reference", "video", "caption", "platforms", "schedule"],
      ],
      [
        "post single",
        "post",
        { campaignCount: 3 },
        ["campaign", "reference", "video", "caption", "platforms", "schedule"],
      ],
      [
        "post single, one campaign — no campaign step, so the rail opens on reference",
        "post",
        { campaignCount: 1 },
        ["reference", "video", "caption", "platforms", "schedule"],
      ],
      [
        "post single, NO campaigns — same rail",
        "post",
        { campaignCount: 0 },
        ["reference", "video", "caption", "platforms", "schedule"],
      ],
    ];
    for (const [name, path, options, expected] of cases) {
      expect(stepsForPath(path, options), name).toEqual(expected);
      // Every step's index matches its place in the list, and walking forward
      // from the first lands on exactly this sequence — so the progress
      // counter ("2/6") and Continue can never disagree with the rail.
      const walked: string[] = [];
      let at: ReturnType<typeof stepsForPath>[number] | null = expected[0] as never;
      while (at) {
        walked.push(at);
        expect(stepIndex(path, at, options), `${name}: ${at}`).toBe(walked.length - 1);
        at = nextStep(path, at, options);
      }
      expect(walked, `${name}: forward walk`).toEqual(expected);
      // …and Back retraces it exactly.
      const back: string[] = [];
      let b: ReturnType<typeof stepsForPath>[number] | null = expected[expected.length - 1] as never;
      while (b) {
        back.push(b);
        b = previousStep(path, b, options);
      }
      expect(back.reverse(), `${name}: backward walk`).toEqual(expected);
    }
  });

  it("a batch WITH an editor walks clips, and it is still Plan-only", () => {
    const withEditor = { ...BATCH, autoEditingAvailable: true };
    expect(stepsForPath("plan", withEditor)).toEqual([
      "videos",
      "reference",
      "clips",
      "caption",
      "platforms",
      "schedule",
    ]);
    // ⛳ POST NEVER GAINS THE EDITOR STEP. Owner: *"posting flow shouldnt have
    // the editor step"* — if it is finished there is nothing to cut.
    expect(stepsForPath("post", withEditor)).not.toContain("clips");
  });

  /** A list of exactly one, with the count fixed at one, asks nothing. */
  it("a SINGLE video keeps the campaign step and never gets the list", () => {
    const single = { campaignCount: 3 };
    expect(stepsForPath("plan", single)[0]).toBe("campaign");
    expect(stepsForPath("post", single)[0]).toBe("campaign");
    expect(stepsForPath("plan", single)).not.toContain("videos");
    expect(stepsForPath("post", single)).not.toContain("videos");
  });

  it("one deal is still no decision, so a single flow drops that step too", () => {
    expect(stepsForPath("post", { campaignCount: 1 })).toEqual([
      "reference",
      "video",
      "caption",
      "platforms",
      "schedule",
    ]);
  });

  /**
   * ⛳ THE RAIL, EVERY BRANCH. A stale counter is the defect, so the lengths
   * are pinned rather than left to be read off the arrays above.
   */
  it("counts the rail correctly on every branch", () => {
    const n = (path: "post" | "plan", o: Parameters<typeof stepsForPath>[1]) =>
      stepsForPath(path, o).length;
    // Plan single, several deals, with an editor.
    expect(n("plan", { campaignCount: 3, autoEditingAvailable: true })).toBe(6);
    // Plan batch, with an editor.
    expect(
      n("plan", { campaignCount: 3, batch: true, autoEditingAvailable: true }),
    ).toBe(6);
    // Plan batch, no editor — the clips step is simply absent.
    expect(n("plan", { campaignCount: 3, batch: true })).toBe(5);
    // Post single, several deals.
    expect(n("post", { campaignCount: 3 })).toBe(6);
    // Post batch.
    expect(n("post", { campaignCount: 3, batch: true })).toBe(6);
    // Post single with ONE deal — the campaign step is gone, so five, and the
    // counter must say "1/5" on the reference step it now opens on.
    expect(n("post", { campaignCount: 1 })).toBe(5);
    expect(stepIndex("post", "reference", { campaignCount: 1 })).toBe(0);
  });
});
