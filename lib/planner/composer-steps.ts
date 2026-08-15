/**
 * The New-video composer's step machine — pure, so the ORDER and the
 * can-I-advance rules are unit-testable without a DOM.
 *
 * The owner's constraint on this flow is a single sentence and it is the whole
 * design: *"make sure to not overwhelm the user, it should be step by step."*
 * §4: **one decision per screen. Never one long form.**
 *
 * Two paths, forked by one question — "do you already have the video?" (D2):
 *
 *   Post → ① campaign ② video     ③ caption + hashtags ④ platforms ⑤ schedule
 *   Plan → ① campaign ② reference ③ assets ④ caption + hashtags ⑤ platforms ⑥ schedule
 *
 * ── Why the campaign comes FIRST (owner, 2026-08-02) ───────────────────────
 * *"since the flow is different when you plan a video or make it, the first
 * thing before attaching vids is select campaign"* — and the code already
 * argued for it. The campaign decides:
 *   - which connected accounts are even selectable (`platforms` reads
 *     `campaign.connectedAccounts`, so before one is chosen that step has
 *     nothing to show);
 *   - the default hashtags seeded into the caption step;
 *   - the campaign stamped on the lazily-minted draft row, which previously
 *     could not be sent at all because the campaign was picked at the END,
 *     after `POST /api/posts/draft` had already run.
 * Choosing it first means every later step is already scoped.
 *
 * ── …but only when it is a real decision ───────────────────────────────────
 * The step is present ONLY when `campaignCount > 1`.
 *   - Exactly one campaign → the composer auto-selects it (a picker with one
 *     option is a speed bump, not a decision), so asking would be friction.
 *   - Zero campaigns → there is nothing to pick and a mandatory empty step
 *     would be a dead end. The `platforms` step already tells that creator
 *     the truth ("Create a campaign first, then connect an account to it").
 * That is why `stepsForPath` and its navigation helpers all take the campaign
 * count: the flow's LENGTH is data-dependent, and nothing may assume 5.
 *
 * ── Why caption and hashtags are ONE step (owner, 2026-08-02) ──────────────
 * *"combine caption and hashtags in the same phase in the poster and planner"*
 * — they are one thought ("what does this post say"), they publish as one
 * blob (hashtags are appended to the description at posting time), and the
 * row slide-out has shown them stacked together since 2026-07-22. This is
 * NOT licence to collapse other steps: everything else here is still one
 * decision per screen.
 *
 * The reference step is ALWAYS SHOWN but never blocks (D3, owner: *"make it
 * optional but still show it"*). That is the whole reason it is a step rather
 * than a field: keeping it visible is what keeps Inspiration discoverable, and
 * making it skippable is what stops it being a wall.
 *
 * ── Why `assets` is its OWN step and not part of `reference` ───────────────
 * Owner, 2026-08-03: *"if someone clicks the plan mode they should be able to
 * upload assets, images, videos, sound effects, etc, and that should be sent to
 * the editor for an optional auto editing stage."*
 *
 * The tempting cheap move is to bolt a file tray onto the `reference` step,
 * since both are "stuff about the video you have not shot yet". It was rejected
 * against rule (a) above, on three counts:
 *
 *   1. THEY ARE DIFFERENT DECISIONS. `reference` answers *"what should this
 *      look like?"* — one pick, from a curated Inspiration list, read-only.
 *      `assets` answers *"what raw material am I handing over?"* — an N-file
 *      upload the creator assembles, removes from, and re-adds to. Putting a
 *      single-select picker and a multi-file tray on one screen is two
 *      decisions on one screen, which is the thing this module exists to stop.
 *   2. THE MODALITY IS DIFFERENT AND SO IS THE FAILURE MODE. The picker cannot
 *      fail slowly; an upload can (progress, refusal by type, refusal by size,
 *      partial failure of file 3 of 5). A screen that owns a fallible,
 *      long-running action must be able to say so without a picker's state
 *      competing for the same space.
 *   3. THE SAME ARGUMENT THAT MADE `reference` A STEP APPLIES AGAIN. It is a
 *      step rather than a field *because that is what keeps it discoverable*.
 *      Ingredients are the input to a PAID editing request; a tray tucked under
 *      a picker is exactly the "nobody found it" outcome that reasoning rejects.
 *
 * `assets` therefore sits BETWEEN `reference` and `caption`: after the creator
 * has said what they are going for, before they write what it says. Attaching
 * nothing is still the overwhelmingly common case and the Plan path is still
 * walkable end to end without touching this step — but it is no longer true
 * that it NEVER blocks; see `canAdvance` for the one condition that does.
 *
 * ── The editor toggle is NOT a step, but it IS the first thing on one ──────
 * ⚠️ SUPERSEDED 2026-08-08, AND THE OLD TEXT IS KEPT BECAUSE IT WAS THE REASON
 * THE FEATURE SHIPPED THE WAY IT DID:
 *
 *   > "It is rendered ON the `assets` step and only once at least one file is
 *   > staged… it is a MODIFIER of the decision that screen already owns… and it
 *   > is meaningless with nothing attached… out of `canAdvance` because it can
 *   > never block."
 *
 * The owner inverted the dependency: *"there should be a toggle for auto
 * editing on then it allows importing material which is required… if the toggle
 * is off then dont allow user to upload material"*. The toggle is no longer a
 * modifier of the upload — it is the PRECONDITION for it, so it renders FIRST
 * and unconditionally, and it CAN block (see `canAdvance`).
 *
 * It still is not a step of its own. A single checkbox on its own full screen
 * would be a screen most creators answer by pressing Continue, and it is the
 * same decision as "what material am I handing over" — the two are now
 * literally inseparable. It stays out of `ComposerStepId` for that reason.
 *
 * ── Why `assets` is PLAN-only ──────────────────────────────────────────────
 * Not an oversight and not a both-sides-should-match omission. The Post path's
 * `video` step IS the finished cut — the creator already has the thing an
 * editor would produce. Ingredients exist to brief an edit that has not
 * happened yet, so they are genuinely specific to the path where the video does
 * not exist. The owner's instruction names Plan mode explicitly.
 *
 * ── …and why it is also PLAN-**TIER**-only (owner, 2026-08-08) ─────────────
 * *"youre going to have to change the plan flow in auto posting to not include
 * the auto editing part for lite plan user"*.
 *
 * LITE has no editing at all: it is outside the credit system entirely
 * (lib/credits/plans.ts) and is deliberately absent from
 * `EDIT_REQUEST_ELIGIBLE_PLANS` (lib/editor/requests.ts). Before this the step
 * was still in the flow and `ComposerAssetsStep` rendered a `PLAN_NOT_ELIGIBLE`
 * refusal panel on it — a screen whose only possible action is Continue. That
 * is a dead step: it lengthens the progress indicator, it makes the flow one
 * click longer for the tier least likely to tolerate it, and it advertises a
 * feature by refusing it.
 *
 * ⚠️ OMISSION IS **NOT** THE SAME DECISION AS THE REFUSAL, AND BOTH ARE KEPT.
 * This is the question the next reader will have, so it is answered here:
 *
 *   LITE            → the step is ABSENT. LITE is a tier that structurally does
 *                     not have editing. There is nothing to un-block: no upgrade
 *                     path is being offered here, and no state change makes it
 *                     appear. Showing it would be showing a permanent no.
 *   FREE / expired  → the step is PRESENT and shows `PLAN_NOT_ELIGIBLE`. These
 *     trial          are ELIGIBLE-SHAPED but not eligible: a lapsed trial's
 *                     stored plan is still MAX, the creator HAD editing
 *                     yesterday, and the refusal panel is the only thing that
 *                     tells them why it stopped and what fixes it. Omitting it
 *                     would make the feature vanish without explanation.
 *   PRO / MAX       → the step is PRESENT and fully live.
 *
 * A reasonable alternative was an UPSELL step for LITE instead of nothing. It
 * was rejected because the owner's instruction is omission, verbatim, and
 * because a mandatory upsell screen in the middle of a flow the creator is
 * already paying for is precisely the friction the "one decision per screen"
 * rule exists to remove. The upgrade path lives on the pricing surfaces.
 */

export type ComposerPath = "post" | "plan";

export type ComposerStepId =
  | "campaign"
  | "video"
  | "reference"
  | "assets"
  | "caption"
  | "platforms"
  | "schedule";

/** Everything after the campaign — the part that differs between the paths. */
const POST_TAIL: ReadonlyArray<ComposerStepId> = [
  "video",
  "caption",
  "platforms",
  "schedule",
];

const PLAN_TAIL: ReadonlyArray<ComposerStepId> = [
  "reference",
  "assets",
  "caption",
  "platforms",
  "schedule",
];

/** The FULL Post flow — what a creator with more than one campaign walks. */
export const POST_STEPS: ReadonlyArray<ComposerStepId> = ["campaign", ...POST_TAIL];

/**
 * The FULL Plan flow. It is deliberately LONGER than the Post flow: the Post
 * path hands over a finished file in one step, the Plan path separates "what
 * am I copying" from "what am I handing the editor". Nothing may assert the two
 * paths are the same length.
 */
export const PLAN_STEPS: ReadonlyArray<ComposerStepId> = ["campaign", ...PLAN_TAIL];

/**
 * What the flow's shape depends on. An object rather than a bare number, which
 * is what let the second dimension below be added without re-breaking every
 * call site.
 */
export interface ComposerFlowOptions {
  /** How many campaigns the creator can choose between. */
  readonly campaignCount: number;
  /**
   * Can this creator send material to an editor AT ALL — i.e. is their tier one
   * that has editing? PRO / MAX / ADMIN yes, LITE no
   * (`isEditRequestEligiblePlan`, lib/editor/requests.ts). Owner, 2026-08-08:
   * LITE's flow must "not include the auto editing part".
   *
   * ⚠️ THIS IS THE **TIER** QUESTION, NOT THE READINESS QUESTION. It must not be
   * derived from the edit-request gate's `planEligible` alone at a moment when
   * the creator merely cannot afford an edit, or has used up their trial's
   * subsidised edits, or has not picked a reference yet. Those are all recoverable
   * states that the `assets` step itself explains; removing the step for them
   * would make the feature disappear the moment it became temporarily
   * unavailable, with nothing on screen to say why.
   *
   * ⚠️ OPTIONAL, AND `undefined` MEANS "SHOW IT". The composer learns this from
   * a fetch, so it is unknown for the first moments after mount. Defaulting to
   * present is the fail-safe direction: a PRO creator who briefly sees the step
   * they are entitled to has lost nothing, whereas defaulting to absent would
   * flash a shorter flow and then grow a step under them.
   */
  readonly editingAvailable?: boolean;
}

/**
 * The steps this creator actually walks.
 *
 * The campaign step is dropped when there is nothing to decide — see the
 * module docblock. Callers must therefore never hard-code the flow length or
 * assume index 0 is `video`/`reference`.
 */
export function stepsForPath(
  path: ComposerPath,
  options: ComposerFlowOptions,
): ReadonlyArray<ComposerStepId> {
  const full = path === "post" ? POST_STEPS : PLAN_STEPS;
  const withCampaign = options.campaignCount > 1 ? full : full.slice(1);
  // `=== false`, not `!options.editingAvailable`: `undefined` is "not known
  // yet" and must keep the step. See the field's docblock.
  if (options.editingAvailable === false) {
    return withCampaign.filter((s) => s !== "assets");
  }
  return withCampaign;
}

export const COMPOSER_STEP_TITLES: Record<ComposerStepId, string> = {
  campaign: "Which campaign is this for?",
  video: "Add your video",
  reference: "Start from a reference",
  assets: "Hand the editor your material",
  caption: "What does this post say?",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  campaign:
    "It decides which accounts you can post to, and fills in your default hashtags.",
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional: pick a video to model this one on, or skip it.",
  // ⚠️ NOT "optional — upload files" any more. The DECISION is optional; the
  // material is not, once the decision is yes (owner, 2026-08-08).
  assets:
    "Turn on editing to hand an editor your clips, photos and sound. Leave it off and this step is nothing to do.",
  caption: "The caption, and the hashtags that go under it. Both are editable later.",
  platforms: "Pick the accounts this video publishes to.",
  schedule: "Pick a time in the future. Ripple posts it for you.",
};

/**
 * Why a selected account's per-platform settings are not submittable yet.
 *
 * These live on the PLATFORMS step (inside "Advanced settings", next to the
 * account that is selected), so the step machine has to know about them: a
 * gate that fires later has nothing on screen to point at. See the block
 * comment on `canAdvance`.
 *
 * The reason implies the platform — one field, so the two can never disagree.
 */
export type PlatformGapReason =
  /** creator_info answered and this account offers no chosen privacy level. */
  | "tiktok-privacy"
  /** creator_info has not answered yet, or failed — capabilities unknown. */
  | "tiktok-capabilities"
  | "youtube-title"
  | "youtube-kids";

export interface PlatformSettingsGap {
  readonly reason: PlatformGapReason;
  /** The account's handle, WITHOUT the leading "@". */
  readonly username: string;
}

/**
 * The one place the copy for an incomplete platform setting is written.
 *
 * Shared deliberately: the inline "why Continue is disabled" line on the
 * platforms step and the late guard's toast in `handleFinish` must say the
 * same sentence, because they describe the same missing control. Every string
 * names a control that is ON THE PLATFORMS STEP — never one the reader has to
 * navigate to and guess at.
 */
export function platformGapMessage(gap: PlatformSettingsGap): string {
  switch (gap.reason) {
    case "tiktok-privacy":
      return `TikTok @${gap.username}: pick who can view this post under Advanced settings.`;
    case "tiktok-capabilities":
      return `TikTok @${gap.username}: still loading this account's TikTok options. Open Advanced settings, or deselect the account.`;
    case "youtube-title":
      return `YouTube @${gap.username}: add a title under Advanced settings.`;
    case "youtube-kids":
      return `YouTube @${gap.username}: pick "Made for kids?" under Advanced settings. Required by COPPA.`;
  }
}

/** The fields the step machine reads to decide whether a step is satisfied. */
export interface ComposerState {
  readonly campaignId: string;
  readonly videoId: string | null;
  readonly caption: string;
  readonly accountIds: ReadonlyArray<string>;
  readonly scheduledAt: string;
  /**
   * "Have an editor edit this for me" — `EditRequest.autoEdit`, in the owner's
   * language (2026-08-08: *"auto editing is human editing… the editor is doing
   * it for them"*). Paired with {@link ComposerState.assetCount}; see
   * `canAdvance`.
   */
  readonly autoEdit: boolean;
  /** How many ingredient files are staged on the `assets` step. */
  readonly assetCount: number;
  /**
   * Is the `assets` step currently showing a REFUSAL panel instead of its
   * controls (`assetsStepRefusal` in components/posts/composer/
   * ComposerAssetsStep.tsx returned non-null)?
   *
   * Computed by the composer, not here, for the same reason `settingsGaps` is:
   * the rule belongs to the component that owns the panel, and a second copy
   * here would be a second thing to drift. What this module owns is WHERE the
   * block happens — see `canAdvance`.
   *
   * ⚠️ OPTIONAL, defaulting to "not refusing", so a caller that has not been
   * updated keeps its previous behaviour rather than silently unblocking.
   */
  readonly assetsRefused?: boolean;
  /**
   * Selected accounts whose per-platform settings are still incomplete.
   *
   * Computed by the composer, not here: the rules belong to the settings
   * components that own them (`isTikTokSettingsValid`,
   * `isYouTubeSettingsValid`), and duplicating them in this module would be a
   * second copy to drift. What this module owns is WHERE the block happens.
   */
  readonly settingsGaps: ReadonlyArray<PlatformSettingsGap>;
}

/**
 * Can the user move on from `step`?
 *
 * FIVE steps can block, and each blocks on something the user can see:
 *   - `campaign`  — everything downstream is scoped by it, so an unscoped
 *                   flow would show an empty account list and seed no
 *                   hashtags. (Unreachable unless there are ≥2 campaigns —
 *                   the step is not in the flow otherwise.)
 *   - `video`     — nothing to post without a file.
 *   - `assets`    — ONLY when the editor toggle and the tray disagree; see the
 *                   ⚠️ block below.
 *   - `platforms` — a post with no target can never publish (this is exactly
 *                   the "targetless draft presenting as SCHEDULED" class the
 *                   planner already has to warn about) — AND every target it
 *                   does have must carry the settings its platform demands.
 *   - `schedule`  — a time is required to schedule.
 *
 * ── Why the platform settings are gated HERE and not at submit ─────────────
 * They used to be checked only in the composer's `handleFinish`, which runs on
 * the LAST step. The controls they check (TikTok privacy, the YouTube title)
 * render inside "Advanced settings" on the PLATFORMS step. So a creator who
 * left TikTok's privacy unpicked walked all the way to `schedule`, pressed
 * "Schedule it", and was told to fix something "under Advanced settings" —
 * a disclosure on a screen they had already left. The instruction was
 * unfollowable and pressing again just repeated it (owner, 2026-08-09, with a
 * screenshot of two stacked identical toasts).
 *
 * That was correct code invalidated by a later refactor: the check and the
 * control were on ONE screen when this composer was a single form, and the
 * step machine moved them apart. `PlannerSlideout` still is one screen, which
 * is exactly why the same check is fine there and broken here.
 *
 * A blocking condition must live on the step that owns the control. Anything
 * else strands the user.
 *
 * `reference` and `caption` NEVER block. The reference is optional by
 * decision; an empty caption is recoverable (the row still gets a real title —
 * see lib/planner/post-title.ts) and forcing copy out of someone before they
 * have picked a platform is the "one long form" this replaces. Hashtags live
 * on the caption step and are optional there, exactly as they were when they
 * had a step of their own.
 *
 * ── ⚠️ `assets` USED TO NEVER BLOCK, AND NOW CONDITIONALLY DOES ────────────
 * The superseded reasoning is kept, because it was right under the old model:
 *
 *   > "Attaching nothing is the common case, the Plan path has to stay walkable
 *   > end to end without ever touching it… Blocking here would make an OPTIONAL
 *   > paid add-on mandatory to reach the schedule step."
 *
 * That is STILL TRUE with the editor toggle OFF, which is still the default and
 * still the common case: `autoEdit === false` with an empty tray advances
 * exactly as it always did, and the Plan path is still walkable end to end
 * without touching this step.
 *
 * What changed is the toggle (owner, 2026-08-08): *"for autoediting material is
 * required not optional, if the toggle is off then dont allow user to upload
 * material"*. So the step is satisfied when the pair AGREES:
 *
 *   OFF + no files → advance (the untouched, most common path)
 *   ON  + files    → advance
 *   ON  + no files → BLOCKED. The request would be a paid editor job with
 *                    nothing to edit — and the server refuses it too
 *                    (`AUTO_EDIT_WITHOUT_MATERIAL`), so advancing would spend
 *                    five more screens on a handoff that cannot happen.
 *   OFF + files    → BLOCKED. Only reachable by uploading and then turning the
 *                    toggle back off (including for anyone mid-composer when
 *                    this shipped). Both exits are one click and the screen
 *                    names them; the files are never silently discarded and
 *                    never silently sent.
 */
export function canAdvance(step: ComposerStepId, state: ComposerState): boolean {
  switch (step) {
    case "campaign":
      return state.campaignId.trim().length > 0;
    case "video":
      return Boolean(state.videoId);
    case "platforms":
      return state.accountIds.length > 0 && state.settingsGaps.length === 0;
    case "schedule":
      return state.scheduledAt.trim().length > 0;
    case "assets":
      // ⛳ A REFUSING SCREEN NEVER BLOCKS (2026-08-14). `ComposerAssetsStep`
      // REPLACES the toggle and the uploader with a refusal panel, so when one
      // is showing there is no control left on screen that can make the pairing
      // below agree. Blocking there is a screen whose only control cannot be
      // enabled and whose resolution is not rendered — a trap, and the exact
      // one the Edit card walked creators into by arriving with the toggle
      // already on.
      //
      // It is safe as well as necessary: the refusal means no request can be
      // sent anyway, `handleFinish` only calls `sendToEditor` with staged
      // material, and planning the post itself is free and still works. The
      // composer says so beside Continue.
      if (state.assetsRefused) return true;
      // The pairing, as one expression: material and the editor toggle are one
      // decision, so the step is done when they say the same thing.
      return state.autoEdit === state.assetCount > 0; // ⇔, not implication
    case "reference":
    case "caption":
      return true;
  }
}

/** Why the Continue button is disabled — shown, never left to guesswork. */
export function blockedReason(
  step: ComposerStepId,
  state: ComposerState,
): string | null {
  if (canAdvance(step, state)) return null;
  switch (step) {
    case "campaign":
      return "Pick a campaign to continue.";
    case "video":
      return "Upload a video to continue.";
    case "platforms":
      // Order matters: with nothing selected there are no gaps to report, and
      // "pick an account" is the first thing to do anyway.
      if (state.accountIds.length === 0) return "Pick at least one account.";
      return state.settingsGaps[0]
        ? platformGapMessage(state.settingsGaps[0])
        : null;
    case "schedule":
      return "Pick a date and time.";
    case "assets":
      // Two different disagreements, two different sentences — "assets step
      // incomplete" would tell the creator nothing about which way to move.
      return state.autoEdit
        ? "Add at least one file for the editor, or turn editing off."
        : "Turn editing on to send these files, or remove them.";
    default:
      return null;
  }
}

/**
 * ─── THE EDITING SCHEDULING NOTICE — WHEN IS IT SHOWN? ─────────────────────
 *
 * Owner, verbatim: *"for the scheduling section of the plan post flow, if the
 * person selected auto editing, mention how editing might take up to 24 hours
 * and to take that into account when scheduling."*
 *
 * A predicate rather than an inline `&&` in the JSX, for the same reason
 * everything else in this file is: the composer's rendering is not unit-testable
 * without a DOM and six screens of navigation, and "only when auto-edit is ON"
 * is precisely the part that must not silently become "always".
 *
 * FOUR conditions, and dropping any one of them makes the notice a lie:
 *
 *   1. `step === "schedule"` — the owner named the scheduling section. The same
 *      sentence on the assets step would be advice with nothing to act on.
 *   2. `path === "plan"` — the Post path uploads a finished cut and raises no
 *      editing request at all, so nothing about it can take 24 hours.
 *   3. `autoEdit` — the owner's condition, verbatim: "if the person selected
 *      auto editing".
 *   4. `assetCount > 0` — the toggle is INERT with nothing attached. The
 *      composer only calls `sendToEditor` when files are staged
 *      (`path === "plan" && assets.length > 0`, NewVideoComposer.handleFinish),
 *      so a creator who ticked the box and then removed every file raises NO
 *      request and waits for NO edit. Warning them about a delay that cannot
 *      happen would train people to ignore the notice.
 *      ⚠️ Since 2026-08-08 `canAdvance` will not let that pair past the assets
 *      step at all, so this condition is now DEFENCE IN DEPTH rather than the
 *      only guard. It is kept: the two rules are enforced in different places
 *      for different reasons, and a predicate that relies on another module
 *      having blocked something is a predicate that breaks silently.
 *
 * Conditions 2–4 are exactly the ones that decide whether an auto-edit
 * `EditRequest` is created, which is what makes this predicate honest: the
 * notice appears if and only if the post will actually be gated by
 * `lib/posts/edit-gates.ts`.
 */
export interface AutoEditNoticeState {
  readonly path: ComposerPath | null;
  /** The composer's auto-edit toggle. */
  readonly autoEdit: boolean;
  /** How many ingredient files are staged. */
  readonly assetCount: number;
}

export function showsAutoEditScheduleNotice(
  step: ComposerStepId,
  state: AutoEditNoticeState,
): boolean {
  if (step !== "schedule") return false;
  if (state.path !== "plan") return false;
  if (!state.autoEdit) return false;
  return state.assetCount > 0;
}

/** Index of `step` within its path, or -1. */
export function stepIndex(
  path: ComposerPath,
  step: ComposerStepId,
  options: ComposerFlowOptions,
): number {
  return stepsForPath(path, options).indexOf(step);
}

/** The next step, or null when `step` is the last one. */
export function nextStep(
  path: ComposerPath,
  step: ComposerStepId,
  options: ComposerFlowOptions,
): ComposerStepId | null {
  const steps = stepsForPath(path, options);
  const i = steps.indexOf(step);
  return i < 0 || i === steps.length - 1 ? null : steps[i + 1];
}

/** The previous step, or null when `step` is the first one. */
export function previousStep(
  path: ComposerPath,
  step: ComposerStepId,
  options: ComposerFlowOptions,
): ComposerStepId | null {
  const steps = stepsForPath(path, options);
  const i = steps.indexOf(step);
  return i <= 0 ? null : steps[i - 1];
}
