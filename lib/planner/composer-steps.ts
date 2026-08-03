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
 *   Post → ① video  ② caption  ③ hashtags  ④ platforms  ⑤ schedule
 *   Plan → ① reference  ② caption  ③ hashtags  ④ platforms  ⑤ schedule
 *
 * The reference step is ALWAYS SHOWN but never blocks (D3, owner: *"make it
 * optional but still show it"*). That is the whole reason it is a step rather
 * than a field: keeping it visible is what keeps Inspiration discoverable, and
 * making it skippable is what stops it being a wall.
 */

export type ComposerPath = "post" | "plan";

export type ComposerStepId =
  | "video"
  | "reference"
  | "caption"
  | "hashtags"
  | "platforms"
  | "schedule";

export const POST_STEPS: ReadonlyArray<ComposerStepId> = [
  "video",
  "caption",
  "hashtags",
  "platforms",
  "schedule",
];

export const PLAN_STEPS: ReadonlyArray<ComposerStepId> = [
  "reference",
  "caption",
  "hashtags",
  "platforms",
  "schedule",
];

export function stepsForPath(path: ComposerPath): ReadonlyArray<ComposerStepId> {
  return path === "post" ? POST_STEPS : PLAN_STEPS;
}

export const COMPOSER_STEP_TITLES: Record<ComposerStepId, string> = {
  video: "Add your video",
  reference: "Start from a reference",
  caption: "Write the caption",
  hashtags: "Add hashtags",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional — pick a video to model this one on, or skip it.",
  caption: "What the post says. You can edit this later.",
  hashtags: "Optional. Your campaign's defaults are filled in when it has any.",
  platforms: "Pick the accounts this video publishes to.",
  schedule: "Pick a time in the future. Ripple posts it for you.",
};

/** The fields the step machine reads to decide whether a step is satisfied. */
export interface ComposerState {
  readonly videoId: string | null;
  readonly caption: string;
  readonly accountIds: ReadonlyArray<string>;
  readonly scheduledAt: string;
}

/**
 * Can the user move on from `step`?
 *
 * Only THREE steps can block, and each blocks on something the user can see:
 *   - `video`     — nothing to post without a file.
 *   - `platforms` — a post with no target can never publish (this is exactly
 *                   the "targetless draft presenting as SCHEDULED" class the
 *                   planner already has to warn about).
 *   - `schedule`  — a time is required to schedule.
 *
 * `reference`, `caption` and `hashtags` NEVER block. The reference is optional
 * by decision; an empty caption is recoverable (the row still gets a real
 * title — see lib/planner/post-title.ts) and forcing copy out of someone
 * before they have picked a platform is the "one long form" this replaces.
 */
export function canAdvance(step: ComposerStepId, state: ComposerState): boolean {
  switch (step) {
    case "video":
      return Boolean(state.videoId);
    case "platforms":
      return state.accountIds.length > 0;
    case "schedule":
      return state.scheduledAt.trim().length > 0;
    case "reference":
    case "caption":
    case "hashtags":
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
): number {
  return stepsForPath(path).indexOf(step);
}

/** The next step, or null when `step` is the last one. */
export function nextStep(
  path: ComposerPath,
  step: ComposerStepId,
): ComposerStepId | null {
  const steps = stepsForPath(path);
  const i = steps.indexOf(step);
  return i < 0 || i === steps.length - 1 ? null : steps[i + 1];
}

/** The previous step, or null when `step` is the first one. */
export function previousStep(
  path: ComposerPath,
  step: ComposerStepId,
): ComposerStepId | null {
  const steps = stepsForPath(path);
  const i = steps.indexOf(step);
  return i <= 0 ? null : steps[i - 1];
}
