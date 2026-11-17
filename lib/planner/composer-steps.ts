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
 *   Post → ① videos  ② reference  ③ video  ④ caption + hashtags
 *          ⑤ platforms  ⑥ schedule
 *   Plan → ① videos  ② reference  ③ clips  ④ caption + hashtags  ⑤ platforms
 *          ⑥ schedule
 *
 * ① `videos` is BATCH ONLY; a single flow gets the `campaign` step in its place
 *   (and only when there is more than one campaign to choose between).
 * ② `reference` is on BOTH paths as of 2026-08-23 — see `POST_TAIL`.
 * ③ `clips` is PLAN ONLY, and only when this creator has an editor.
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
 * ── …and it is NO LONGER tier-gated (owner, 2026-08-15) ────────────────────
 * *"make sure lite auto-editing in any of the flows is greyed out and shows that
 * they need to upgrade and allows them to skip it"*.
 *
 * ⚠️ SUPERSEDES the 2026-08-08 instruction — *"youre going to have to change the
 * plan flow in auto posting to not include the auto editing part for lite plan
 * user"* — which is kept here because it is why this machine grew a second
 * dimension at all:
 *
 *   > "LITE → the step is ABSENT. LITE is a tier that structurally does not have
 *   > editing. There is nothing to un-block… Showing it would be showing a
 *   > permanent no. A reasonable alternative was an UPSELL step for LITE instead
 *   > of nothing. It was rejected because the owner's instruction is omission,
 *   > verbatim."
 *
 * The upsell alternative is now the ruling. So EVERY tier walks the `assets`
 * step, and what differs is what the step RENDERS:
 *
 *   LITE            → the step is PRESENT, the toggle is DISABLED and unchecked,
 *                     and `ComposerAssetsStep` shows the `PLAN_NOT_ELIGIBLE`
 *                     refusal — the reason (editing costs credits, this plan has
 *                     none) plus a "Choose a plan" action.
 *   FREE / expired  → unchanged: PRESENT, `PLAN_NOT_ELIGIBLE`. A lapsed trial's
 *     trial          stored plan is still MAX and the refusal is the only thing
 *                     that says why editing stopped.
 *   PRO / MAX       → the step is PRESENT and fully live.
 *
 * ⛳ AND IT IS SKIPPABLE FOR ALL OF THEM. `canAdvance`'s `assets` case is the
 * pairing `autoEdit === assetCount > 0`; a refused creator has `autoEdit` false
 * (the disabled box cannot be ticked) and no files, so `false === false` and
 * Continue works. That is what stops the reinstated step being a dead end —
 * this repo has shipped several of those. See the `assets` case below.
 *
 * ⚠️ THE MACHINE ITSELF DID NOT CHANGE. `editingAvailable === false` still drops
 * the step; nothing PASSES false any more, because `getPlanStatus().editingAvailable`
 * is `!isEditingSurfaceHiddenForPlan(plan)` and that list is now empty
 * (lib/editor/editing-surface.ts). The dimension is kept rather than ripped out
 * so a future editing-free tier is one string in that array, not a new gate.
 */

export type ComposerPath = "post" | "plan";

export type ComposerStepId =
  | "campaign"
  /**
   * ⛳ THE LIST OF VIDEOS THIS BATCH IS FOR — its own step, batch only.
   *
   * Owner, 2026-08-23: *"adding videos should be a different step entirely
   * along with the editing and finsihed video step"*.
   *
   * It owns how many there are, adding one, removing one, and each video's own
   * UGC deal. Everything downstream — clips, reference, schedule — renders one
   * block per entry in THIS list, so there is exactly one place a video is
   * created or destroyed and nothing downstream can be orphaned.
   *
   * ⚠️ IT ALSO FIXED A HOLE THE OTHER TWO CORRECTIONS OPENED. "+ New video"
   * used to live on the finished-video step (Plan) and inside the queue (Post).
   * Removing the finished step from Plan would have left a Plan batch with no
   * way to grow its list at all. A step that owns the list cannot be removed by
   * a decision about material.
   *
   * ⚠️ NOT ON A SINGLE FLOW. A list of exactly one, with the count fixed at
   * one, is a screen that asks nothing.
   */
  | "videos"
  | "video"
  | "reference"
  | "clips"
  | "caption"
  | "platforms"
  | "schedule";

/**
 * Everything after the head step — the part that differs between the paths.
 *
 * ── ⛳ POST GETS THE REFERENCE STEP TOO (owner, 2026-08-23) ────────────────
 *
 * *"the posting flow needs the assign refernce video step before the caption
 * and hashtags step, probably right after add videos in teh batch video posting
 * flwo"*, *"and smae for the single psoting flow it should be after the
 * campaign selector step"*, and, settling it: *"the rerfernce video attachment
 * should be in both posting flows"*.
 *
 * So `reference` is the FIRST entry of the tail on BOTH paths, which puts it
 * directly after whichever head step that flow has — `videos` on a batch,
 * `campaign` on a single, and first of all when there is no head step at all.
 *
 * ⚠️ IT MUST COME BEFORE `caption`, and that is the reason for the position
 * rather than screen order. Attaching a reference auto-fills an empty script
 * and caption from it server-side, so a reference chosen AFTER the caption step
 * would either overwrite what was typed or be silently dropped. Per-video
 * captions default from that video's reference too, so before the step existed
 * on Post that default had no source and every Post caption opened blank.
 *
 * ⚠️ NO GATE COMES WITH IT. The "a video going to an editor must carry a
 * reference" rule blocks on `clips`, which is Plan-only, so it cannot start
 * firing here. On Post the reference is shown, optional, and never blocks —
 * exactly as it is on the single Plan flow.
 */
const POST_TAIL: ReadonlyArray<ComposerStepId> = [
  "reference",
  "video",
  "caption",
  "platforms",
  "schedule",
];

/**
 * ── ONE RULE DECIDES WHICH PATH A STEP BELONGS TO ─────────────────────────
 *
 * **Post is for work that is finished. Plan is for work that does not exist
 * yet.** Every step sits on exactly one side of that, or on both:
 *
 *   only meaningful UNFINISHED → Plan.  Clips for an editor.
 *   only meaningful FINISHED   → Post.  The final video file.
 *   meaningful either way      → both.  The list of videos, the REFERENCE, the
 *                                       caption, the accounts, the schedule.
 *
 * ⚠️ `reference` USED TO BE LISTED AS PLAN-ONLY HERE, on the reading that a
 * reference is something you cut TOWARD and so only means anything while the
 * video is unfinished. The owner settled it the other way on 2026-08-23
 * (*"the rerfernce video attachment should be in both posting flows"*), and the
 * rule above still explains why: a finished video can perfectly well be modelled
 * on a trend, so "what is this one like?" is meaningful on both sides. What is
 * Plan-only is the REQUIREMENT, not the step — see the gate note below.
 *
 * Three owner corrections on 2026-08-23 are all this one rule, and each was a
 * step sitting on the wrong side:
 *
 *   1. *"this shouldnt be on planning flow otherwise the creator would just
 *      choose posting flow"* — a `finished` step existed here, built on the
 *      owner's own earlier instruction to have both. The later reasoning wins,
 *      because it is about what the PATHS mean: a Plan flow that accepts a
 *      finished cut leaves Post with nothing to be, and makes "how many are
 *      you planning?" a question about videos you already have.
 *   2. *"posting flow shouldnt have the editor step"* — the Post path's video
 *      step carried a raw-clips hand-off area. Offering an editor a finished
 *      cut can only mean "throw away what you made".
 *   3. *"it shouldnt make me select a campaign for the first step becuase each
 *      video can be a different ugc deal"* — the campaign step is per BATCH
 *      and the deal is per video, so on a batch it front-loads a decision that
 *      does not apply and is then overridden anyway.
 *
 * The same collapse in both directions: each path was taking the other's job.
 *
 * `clips` STAYS on Plan, and the line is the owner's own: raw footage you have
 * not cut yet IS planning. You are planning a video you will film and have
 * edited. The finished cut is the thing that belongs to Post.
 *
 * IT NEVER BLOCKS. On the Plan path the footage usually does not exist yet —
 * that is what planning means. The videos come from the `videos` step, not from
 * what happened to be uploaded, so `clips` can be walked past with nothing on
 * it and the creator still gets every video on the list.
 *
 * ⚠️ `clips` is data-dependent, and that is the standing rule, not an
 * optimisation: a creator with no editor assigned must see no clips hand-off on
 * any surface. For them the step is ABSENT rather than present-and-empty, and
 * with correction 2 it is now absent from Post for EVERYONE regardless of
 * editors.
 */
/**
 * ── ⛳ REFERENCE BEFORE CLIPS (owner, 2026-08-23) ──────────────────────────
 *
 * *"the editing step should be after the set reference vdieo step in the plan
 * flow"*. This order was the other way round until that correction, and the
 * reason it flipped is about what the two steps MEAN, not about screen order.
 *
 * The reference is what the video is being modelled ON. The clips step is where
 * that video's raw footage goes to an editor who will cut it TOWARD that
 * reference. Choosing your material and dispatching it before deciding what you
 * are copying is backwards: the editor receives footage with no target. So the
 * target is chosen first, and the material is gathered and handed off second.
 *
 * ⚠️ THIS MOVED THE REFERENCE GATE. "A video going to an editor must carry a
 * reference" used to block on `reference`, which worked only while `clips` ran
 * first — the toggle and the per-video clips were already settled by then. They
 * are not any more. The rule now blocks on `clips`, the step where the last of
 * its inputs is decided, and `blockedReason` names the videos. That keeps the
 * standing rule intact: the gate fires on the step that owns the control which
 * fixes it — here, the clips you would take back off that video — and nothing
 * is ever discovered as missing at submit.
 *
 * ⚠️ `reference` MUST STILL COME BEFORE `caption`. Attaching a reference
 * auto-fills an empty script and caption from it server-side, so a reference
 * chosen after the caption step would either overwrite what was typed or be
 * silently dropped. The swap is with `clips` only; `caption` still follows both.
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

/** The FULL Plan flow — same, with `clips` where Post has its finished video. */
export const PLAN_STEPS: ReadonlyArray<ComposerStepId> = ["campaign", ...PLAN_TAIL];

/**
 * ── The reference requirement, and where it is allowed to fire ─────────────
 *
 * *"for plannign mutlipel videos each video should get a refernce video,
 * attaching a refernce video is optional unless theyre sending it to an editor,
 * then it's required, you might have to rearange some steps"*.
 *
 * "Required because it is going to an editor" is a fact about ONE video, and it
 * is only knowable once two answers exist:
 *
 *   1. is auto editing on, and who is the editor  -> the `clips` step's toggle
 *   2. does THIS video have clips on it           -> the `clips` organiser
 *
 * Both live on `clips`, so `clips` is the earliest step that can enforce it —
 * which is why the gate sits there and not on `reference`. That was true when
 * `clips` ran first and it is still true now that it runs second; only the
 * screen the creator is looking at when it fires has changed. See `PLAN_TAIL`
 * for why the two swapped.
 *
 * ⚠️ BOTH MUST STILL COME BEFORE `caption`. Attaching a reference auto-fills an
 * empty script and caption from it server-side, so a reference chosen AFTER the
 * caption step would either overwrite what was typed or be silently dropped.
 *
 * The single-video Plan flow rides the same order and loses nothing: the
 * reference is still shown, still optional, and Inspiration is still on the
 * walked path, which is the whole reason it is a step rather than a field.
 *
 * ⚠️ AND IT IS WHY POST COULD TAKE THE REFERENCE STEP WITHOUT TAKING THE GATE.
 * `clips` is Plan-only and editor-only, so a rule that blocks on `clips` can
 * never fire on a path that has no `clips` step. Post shows the reference,
 * optional, blocking nothing — the same deal the single Plan flow gets. Moving
 * this gate onto `reference` would arm it on Post as a side effect; do not.
 */

/**
 * What the flow's shape depends on. Only the campaign count, today — but it is
 * an object rather than a bare number so a future conditional step (required
 * platforms, say) does not have to re-break every call site.
 */
export interface ComposerFlowOptions {
  /** The connector already supplied the deal, finished video and schedule. */
  readonly review?: boolean;
  /** How many campaigns the creator can choose between. */
  readonly campaignCount: number;
  /**
   * May this creator hand raw clips to an editor right now?
   *
   * `canSeeAutoEditingUi(canUseEditing, autoEditingEnabled)` — an AND of the
   * server's eligibility answer (an assigned editor OR a pool-eligible plan,
   * owner 2026-08-27) and the creator's own auto-editing switch.
   * Optional and defaulting FALSE so a caller that has not resolved it yet
   * shows today's flow rather than a step that leads nowhere.
   */
  readonly autoEditingAvailable?: boolean;
  /**
   * Is this a BATCH?
   *
   * ⛳ IT SWAPS ONE STEP FOR ANOTHER, and both halves are the owner's.
   *
   *   batch  → `videos` (the list: how many, add, remove, each one's UGC deal)
   *   single → `campaign` (one video, one deal, asked once — and only when
   *            there is more than one to choose between)
   *
   * *"for the planning multiple videos and posting multiple videos it shouldnt
   * make me select a campaign for the first step becuase each video can be a
   * different ugc deal"*. On a batch the campaign step front-loads a decision
   * that does not apply to the batch and is then overridden per video anyway;
   * each video's own picker on the `videos` step is the real control.
   *
   * On a SINGLE video one deal is the whole answer, so the step earns its
   * place — and a list step would be a screen showing one fixed row.
   */
  readonly batch?: boolean;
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
  if (options.review) return ["caption", "platforms", "schedule"];
  const tail = path === "post" ? POST_TAIL : PLAN_TAIL;
  // The first step is the batch's list, or the single video's deal — never
  // both, and the deal step only when choosing one is a real decision.
  const head: ReadonlyArray<ComposerStepId> = options.batch
    ? ["videos"]
    : options.campaignCount > 1
      ? ["campaign"]
      : [];
  const steps = [...head, ...tail];
  // ⚠️ `clips` IS PLAN-ONLY AND EDITOR-ONLY. It is not in POST_TAIL at all, so
  // the filter only ever bites on Plan; the redundancy is deliberate, because
  // "no editor, no clips surface" is a standing rule and belongs in the one
  // place that decides what a creator walks.
  if (options.autoEditingAvailable && path === "plan") return steps;
  return steps.filter((step) => step !== "clips");
}

export const COMPOSER_STEP_TITLES: Record<ComposerStepId, string> = {
  campaign: "Which UGC deal is this for?",
  video: "Add your video",
  reference: "Start from a reference",
  videos: "Which videos are you making?",
  clips: "Clips for your editor",
  // ⛳ NAMES THE TWO FIELDS. Owner, 2026-08-27: *"What does the psot say?
  // doesnt amek sense it should say 'choose a caption and hashtags'"*. The old
  // title was a riddle about the screen rather than an instruction for it.
  caption: "Choose a caption and hashtags",
  platforms: "Where should it post?",
  schedule: "When should it go out?",
};

export const COMPOSER_STEP_HINTS: Record<ComposerStepId, string> = {
  campaign:
    "It decides which accounts you can post to, and fills in your default hashtags.",
  video: "Upload the file you want Ripple to post for you.",
  reference: "Optional. Pick a video to model this one on, or skip it.",
  videos:
    "Add one for each video in this batch. Each gets its own UGC deal, and its own time.",
  clips:
    "Optional, so you can skip this. Add the raw footage your editor will cut, now or once you have filmed it.",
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
  | "youtube-kids"
  | "swello-unavailable"
  | "swello-consent"
  | "swello-facebook"
  | "swello-trial-reel"
  | "swello-sound";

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
    case "swello-unavailable": return `${formatHandle(gap.username)}: boosted posting is unavailable. Refresh or choose another account.`;
    case "swello-consent": return `${formatHandle(gap.username)}: confirm the posting defaults under Advanced settings.`;
    case "swello-facebook": return `${formatHandle(gap.username)}: Facebook crossposting is unavailable. Turn it off to continue.`;
    case "swello-trial-reel": return `${formatHandle(gap.username)}: trial reels aren't available for this account. Turn it off to continue.`;
    case "swello-sound": return `${formatHandle(gap.username)}: use a canonical TikTok music link or clear it.`;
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
/**
 * Does the batch relaxation on the platforms step apply?
 *
 * `ComposerState.batch` drops the "pick at least one account" rule. That is
 * right when PLANNING — a planner row with no accounts is the whole point, and
 * the creator aims it on the row later — and wrong when POSTING, because
 * `POST /api/posts` refuses an item with no targets.
 *
 * Setting `batch: true` on the post path enabled Continue on an empty
 * platforms step and then refused EVERY item at the end of the flow, after the
 * creator had picked files, written a caption and chosen a time. The gate
 * exists to catch that on the screen that fixes it, so the relaxation is
 * scoped to the path that wants it.
 *
 * A named rule rather than an inline `&&` in the composer: this is the second
 * place the plan/post distinction decides whether a step blocks, and an
 * unnamed boolean in a 4,000-line component is where the first one drifted.
 */
export function batchRelaxesPlatforms(
  path: "plan" | "post" | null,
  batch: boolean,
): boolean {
  return batch && path === "plan";
}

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
  /**
   * The planned videos that are going to an editor and carry no reference yet,
   * named as the creator sees them ("Video 2").
   *
   * ⛳ PER VIDEO, NEVER PER BATCH. Owner, 2026-08-23: *"attaching a refernce
   * video is optional unless theyre sending it to an editor, then it's
   * required"*. A mixed batch is legitimate — two videos going to an editor and
   * one already cut — so only the ones actually being handed over are counted.
   * A video with no clips on it, and every video belonging to a creator with no
   * editor, never appears here and never sees the requirement.
   *
   * Computed by the composer rather than here, for the same reason
   * `settingsGaps` is: the facts it needs (which videos carry clips, whether
   * auto editing is on, whether an editor is assigned) belong to the clips
   * step. What this module owns is WHERE the block happens.
   */
  readonly referenceGaps?: ReadonlyArray<string>;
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
      // A batch may be planned before its accounts are chosen — see
      // `ComposerState.batch`. The settings-gap half of the rule holds either
      // way: it is about an account already selected.
      return (
        (state.batch === true || state.accountIds.length > 0) &&
        state.settingsGaps.length === 0
      );
    case "schedule":
      return state.scheduledAt.trim().length > 0;
    // NEITHER MATERIAL STEP EVER BLOCKS, for the same reason `reference` does
    // not: on the Plan path the footage usually does not exist yet, which is
    // what planning means. The videos come from the count screen, so both of
    // these can be walked past with nothing added and the creator still gets
    // every video they asked for. A required upload here would make the flow
    // unfinishable for the exact creator it exists for.
    /**
     * ⛳ REQUIRED ONLY FOR A VIDEO GOING TO AN EDITOR.
     *
     * An editor handed raw clips with no reference has nothing to cut TOWARD,
     * which is why the requirement exists here and nowhere else. Everything
     * else on this step stays optional, and the gaps are per video, so one
     * unreferenced hand-off never stops a video that is already cut from being
     * planned.
     *
     * ⚠️ IT BLOCKS ON `clips`, NOT ON `reference` — moved 2026-08-23 with the
     * swap above. All three of its inputs (is there an editor, is the toggle
     * on, does THIS video carry clips) are only settled once the clips step has
     * been answered, and `clips` is now the LAST of the two. Left on
     * `reference` the gate would read an empty gap list every time and silently
     * never fire.
     */
    case "clips":
      // ⛳ TWO RULES ON ONE STEP, AND BOTH ARE REAL. The merge kept only the
      // first; the second is V2's and its cases are still in
      // __tests__/lib/planner/composer-steps.test.ts.
      //
      //   1. REFERENCE GAPS — a clip going to an editor needs a reference to
      //      work from, so a gap blocks and the sentence names the videos.
      //   2. THE PAIRING — material and the editor toggle are ONE decision, so
      //      the step is done when they say the same thing (`⇔`, not
      //      implication). Editor on with an empty tray is a request nobody can
      //      fill; files staged with the editor off is footage that will never
      //      be sent.
      return (
        (state.referenceGaps?.length ?? 0) === 0 &&
        state.autoEdit === state.assetCount > 0
      );
    /**
     * ⛳ THE LIST IS NEVER EMPTY, so there is nothing here to block on. It is
     * seeded with one video and the remove control is hidden at one — a
     * control you cannot press beats a gate you can walk into.
     */
    case "videos":
    case "reference":
    case "caption":
      return true;
  }
}

/**
 * Why the Continue button is disabled.
 *
 * ⚠️ NO LONGER RENDERED AS A VISIBLE LINE (2026-08-31). The owner
 * screenshotted "Upload a video to continue." captioned *"remove this
 * subtext"*. The grey sentence beside a disabled Continue is gone from the
 * layout — from ALL SIX of these messages, not one of them, because six
 * refusals behaving two different ways is worse than either.
 *
 * IT IS STILL ANNOUNCED. `NewVideoComposer` keeps whatever this returns in
 * the DOM as `sr-only` text, wired to the Continue button with
 * `aria-describedby`, and puts the same string on the button's `title`. That
 * is the pattern established the same night on the send-clips button
 * (1efa3f3dd). The original reason for a visible line has not gone away — a
 * greyed control with only a `title` is dead on touch and unread by a screen
 * reader that never focuses a disabled button — so only the pixels went.
 *
 * ⛔ DO NOT MAKE THIS RETURN NULL TO HIDE THE WORDS. `NewVideoComposer`
 * disables Continue from `canAdvance` and shows this alongside; the two are
 * read together, and a caller that swaps a real reason for null hands the
 * user a disabled control with no explanation anywhere — pointer, touch or
 * screen reader. Hide it in the VIEW, never at the source.
 */
export function blockedReason(
  step: ComposerStepId,
  state: ComposerState,
): string | null {
  if (canAdvance(step, state)) return null;
  switch (step) {
    case "campaign":
      return "Pick a UGC deal to continue.";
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
    // ⚠️ ON `clips`, NOT `reference` — see the note above `PLAN_TAIL`. The
    // reference step now runs FIRST, so it is the step BEFORE this one that
    // holds the picker; the sentence says so, because a refusal that does not
    // name the control that clears it is a dead end.
    case "clips": {
      const gaps = state.referenceGaps ?? [];
      if (gaps.length === 0) {
        // The pairing half. Two different disagreements, two different
        // sentences — a shared "clips step incomplete" would tell the creator
        // nothing about which way to move.
        return state.autoEdit
          ? "Add at least one file for the editor, or turn editing off."
          : "Turn editing on to send these files, or remove them.";
      }
      // Names the videos, so the fix is a specific one rather than a hunt.
      const which = gaps.length <= 3 ? gaps.join(", ") : `${gaps.length} videos`;
      const one = gaps.length === 1;
      return `${which} ${one ? "is" : "are"} going to your editor, so ${one ? "it needs" : "they need"} a reference. Go back a step to pick one, or take ${one ? "its" : "their"} clips off.`;
    }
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
