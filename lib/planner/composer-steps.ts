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
 *   Plan → ① campaign  ② reference  ③ caption + hashtags  ④ platforms  ⑤ schedule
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
  return options.campaignCount > 1 ? full : full.slice(1);
}

export const COMPOSER_STEP_TITLES: Record<ComposerStepId, string> = {
  campaign: "Which campaign is this for?",
  video: "Add your video",
  reference: "Start from a reference",
  caption: "What does this post say?",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  campaign:
    "It decides which accounts you can post to, and fills in your default hashtags.",
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional — pick a video to model this one on, or skip it.",
  caption: "The caption, and the hashtags that go under it. Both are editable later.",
  platforms: "Pick the accounts this video publishes to.",
  schedule: "Pick a time in the future. Ripple posts it for you.",
};

/** The fields the step machine reads to decide whether a step is satisfied. */
export interface ComposerState {
  readonly campaignId: string;
  readonly videoId: string | null;
  readonly caption: string;
  readonly accountIds: ReadonlyArray<string>;
  readonly scheduledAt: string;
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
 *                   planner already has to warn about).
 *   - `schedule`  — a time is required to schedule.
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
      return state.accountIds.length > 0;
    case "schedule":
      return state.scheduledAt.trim().length > 0;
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
      return "Pick at least one account.";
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
