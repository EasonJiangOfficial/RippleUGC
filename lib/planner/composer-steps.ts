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
 * has said what they are going for, before they write what it says. It NEVER
 * blocks — attaching nothing is the overwhelmingly common case and the Plan
 * path must stay walkable end to end without touching it.
 *
 * ── The auto-edit toggle is NOT a step ─────────────────────────────────────
 * It is rendered ON the `assets` step and only once at least one file is
 * staged. It is not a second decision: it is a MODIFIER of the decision that
 * screen already owns ("what happens to the material I just handed over"), and
 * it is meaningless with nothing attached. Giving a single OFF-by-default
 * checkbox its own full screen would add a step that most creators answer by
 * pressing Continue — more friction, not less. It stays out of `ComposerStepId`
 * for that reason, and out of `canAdvance` because it can never block.
 *
 * ── Why `assets` is PLAN-only ──────────────────────────────────────────────
 * Not an oversight and not a both-sides-should-match omission. The Post path's
 * `video` step IS the finished cut — the creator already has the thing an
 * editor would produce. Ingredients exist to brief an edit that has not
 * happened yet, so they are genuinely specific to the path where the video does
 * not exist. The owner's instruction names Plan mode explicitly.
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
  assets: "Hand the editor your material",
  caption: "What does this post say?",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  campaign:
    "It decides which accounts you can post to, and fills in your default hashtags.",
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional — pick a video to model this one on, or skip it.",
  assets:
    "Optional — images, clips and sound effects an editor can cut from. Skip it if you have nothing yet.",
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
 * `reference`, `assets` and `caption` NEVER block. The reference is optional by
 * decision; an empty caption is recoverable (the row still gets a real title —
 * see lib/planner/post-title.ts) and forcing copy out of someone before they
 * have picked a platform is the "one long form" this replaces. Hashtags live
 * on the caption step and are optional there, exactly as they were when they
 * had a step of their own.
 *
 * `assets` is the one worth spelling out, because "attach files" reads like a
 * requirement: it is NOT. Attaching nothing is the common case, the Plan path
 * has to stay walkable end to end without ever touching it, and a creator who
 * uploads nothing simply gets a planned post with no editing request attached.
 * Blocking here would make an OPTIONAL paid add-on mandatory to reach the
 * schedule step — the exact opposite of what the owner asked for.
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
    case "assets":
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

/**
 * ─── THE AUTO-EDIT SCHEDULING NOTICE — WHEN IS IT SHOWN? ───────────────────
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
