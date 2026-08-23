import { formatHandle } from "@/lib/platform-display";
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
 *   Post → ① campaign  ② video      ③ caption + hashtags  ④ platforms  ⑤ schedule
 *   Plan → ① campaign  ② reference  ③ clips  ④ caption + hashtags  ⑤ platforms
 *          ⑥ schedule   (③ only when this creator can hand clips to an editor)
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
 */

export type ComposerPath = "post" | "plan";

export type ComposerStepId =
  | "campaign"
  | "video"
  | "reference"
  | "clips"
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

/**
 * ── Why the Plan path now has a `clips` step ──────────────────────────────
 *
 * Owner, 2026-08-18: *"for the plan flow I still dont see the page for
 * uploading clips for auto editing, copy the same flow on v2"*.
 *
 * The Plan path deliberately has no `video` step — you are planning something
 * you have not shot. But that is not the same as having nothing to hand an
 * editor: raw footage is exactly what a planned row produces. Without a step
 * for it, a creator walked the whole Plan flow and never saw the words "upload
 * clips" (the report that produced the disabled-with-a-reason fix in #1340 —
 * this is the other half of it).
 *
 * V2 solved it with its own `assets` step between `reference` and `caption`,
 * over an EditRequest/EditRequestAsset multi-file substrate that does not
 * exist on this branch. The SHAPE is ported; the substrate is not. This step
 * uses the one footage slot main already has, plus the hand-off PATCH that
 * already exists.
 *
 * It is the second data-dependent step (see `campaignCount` above): present
 * only when the creator can actually hand off, i.e. `autoEditingAvailable`.
 * A creator with no assigned editor, or with their own auto-editing switch
 * off, gets the flow exactly as it is today.
 */
const PLAN_TAIL: ReadonlyArray<ComposerStepId> = [
  "reference",
  "clips",
  "caption",
  "platforms",
  "schedule",
];

/** The FULL Post flow — what a creator with more than one campaign walks. */
export const POST_STEPS: ReadonlyArray<ComposerStepId> = ["campaign", ...POST_TAIL];

/** The FULL Plan flow — same, with the reference step in the video's place. */
export const PLAN_STEPS: ReadonlyArray<ComposerStepId> = ["campaign", ...PLAN_TAIL];

/**
 * What the flow's shape depends on. Only the campaign count, today — but it is
 * an object rather than a bare number so a future conditional step (required
 * platforms, say) does not have to re-break every call site.
 */
export interface ComposerFlowOptions {
  /** How many campaigns the creator can choose between. */
  readonly campaignCount: number;
  /**
   * May this creator hand raw clips to an editor right now?
   *
   * `canSeeAutoEditingUi(hasAssignedEditor, autoEditingEnabled)` — an AND of
   * "an editor is assigned" and "the creator's own auto-editing switch is on".
   * Optional and defaulting FALSE so a caller that has not resolved it yet
   * shows today's flow rather than a step that leads nowhere.
   */
  readonly autoEditingAvailable?: boolean;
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
  if (options.autoEditingAvailable) return withCampaign;
  return withCampaign.filter((step) => step !== "clips");
}

export const COMPOSER_STEP_TITLES: Record<ComposerStepId, string> = {
  campaign: "Which campaign is this for?",
  video: "Add your video",
  reference: "Start from a reference",
  clips: "Hand your editor the clips",
  caption: "What does this post say?",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  campaign:
    "It decides which accounts you can post to, and fills in your default hashtags.",
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional — pick a video to model this one on, or skip it.",
  clips:
    "Optional. Upload the raw footage now, or come back to this row once you have filmed it.",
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
      return `TikTok ${formatHandle(gap.username)}: pick who can view this post under Advanced settings.`;
    case "tiktok-capabilities":
      return `TikTok ${formatHandle(gap.username)}: still loading this account's TikTok options — open Advanced settings, or deselect the account.`;
    case "youtube-title":
      return `YouTube ${formatHandle(gap.username)}: add a title under Advanced settings.`;
    case "youtube-kids":
      return `YouTube ${formatHandle(gap.username)}: pick "Made for kids?" under Advanced settings. Required by COPPA.`;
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
   * Selected accounts whose per-platform settings are still incomplete.
   *
   * Computed by the composer, not here: the rules belong to the settings
   * components that own them (`isTikTokSettingsValid`,
   * `isYouTubeSettingsValid`), and duplicating them in this module would be a
   * second copy to drift. What this module owns is WHERE the block happens.
   */
  readonly settingsGaps: ReadonlyArray<PlatformSettingsGap>;
  /**
   * Is this a BATCH rather than one post?
   *
   * ⛳ IT RELAXES EXACTLY ONE RULE: "pick at least one account" on the
   * platforms step. Optional and defaulting FALSE so every existing caller
   * keeps today's single-post behaviour.
   *
   * Owner, 2026-08-23, merging the Plan path's two batch answers into one:
   * the answer that is going away ("Videos I already have") never rode this
   * step machine at all, so it never met the platforms gate — it created
   * planner rows with no caption and no accounts and the creator finished them
   * on the row later. Folding it in here means the batch has to allow the same
   * thing, or the merge silently deletes a shipped feature.
   *
   * ⚠️ NOT relaxed for one post, where the gate is still exactly right: a
   * single post with no target can never publish, and the creator is standing
   * on the screen that fixes it. And NOT relaxed for `settingsGaps` even in a
   * batch — an account that IS selected must still carry what its platform
   * demands, because that control is on this step too.
   */
  readonly batch?: boolean;
}

/**
 * Can the user move on from `step`?
 *
 * Only FOUR steps can block, and each blocks on something the user can see:
 *   - `campaign`  — everything downstream is scoped by it, so an unscoped
 *                   flow would show an empty account list and seed no
 *                   hashtags. (Unreachable unless there are ≥2 campaigns —
 *                   the step is not in the flow otherwise.)
 *   - `video`     — nothing to post without a file.
 *   - `platforms` — a post with no target can never publish (this is exactly
 *                   the "targetless draft presenting as SCHEDULED" class the
 *                   planner already has to warn about) — AND every target it
 *                   does have must carry the settings its platform demands.
 *                   ⚠️ The "at least one" half does NOT apply to a BATCH; see
 *                   `ComposerState.batch`.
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
 */
export function canAdvance(step: ComposerStepId, state: ComposerState): boolean {
  switch (step) {
    case "campaign":
      return state.campaignId.trim().length > 0;
    case "video":
      return Boolean(state.videoId);
    case "platforms":
      // A batch may be planned before its accounts are chosen — see
      // `ComposerState.batch`. The settings-gap half of the rule holds either
      // way: it is about an account already selected.
      return (
        (state.batch === true || state.accountIds.length > 0) &&
        state.settingsGaps.length === 0
      );
    case "schedule":
      return state.scheduledAt.trim().length > 0;
    // `clips` NEVER blocks, for the same reason `reference` does not: on the
    // Plan path the footage usually does not exist yet — that is what planning
    // means. A required upload here would make the flow unfinishable for the
    // exact creator it was added for.
    case "clips":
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
      if (state.batch !== true && state.accountIds.length === 0)
        return "Pick at least one account.";
      return state.settingsGaps[0]
        ? platformGapMessage(state.settingsGaps[0])
        : null;
    case "schedule":
      return "Pick a date and time.";
    default:
      return null;
  }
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
