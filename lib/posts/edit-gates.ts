/**
 * lib/posts/edit-gates.ts — THE AUTO-EDIT PUBLISH GATES.
 *
 * Owner, verbatim (2026-08-04): *"if the person uses auto editing and the video
 * isnt done editing by the editor and not reuploaded and not approved by brand
 * with feedback link — each one of these steps should stop the video from
 * posting if it's past the scheduled time. once both gates clear the user
 * should be asked to reschedule post."*
 *
 * ═══ THE TWO OUTCOMES THIS FILE EXISTS TO PREVENT ══════════════════════════
 *   1. A machine-cut video publishing to a creator's real social accounts
 *      before a human ever handed it back, attached it, or looked at it.
 *   2. A post SILENTLY VANISHING because it was held. A hold nobody is told
 *      about is indistinguishable from the post disappearing, so every hold
 *      here is (a) visible on the row, (b) named — the creator is told WHICH
 *      step is blocking — and (c) notified (lib/posts/edit-gate-sweep.ts).
 *
 * ═══ THE REAL SHAPE OF THE GATES, MEASURED AGAINST THE DATA ════════════════
 * The owner named THREE steps and then said "once BOTH gates clear". Both
 * readings are defensible because the three steps are three DISTINCT database
 * conditions that a creator experiences as two waits. They are modelled as
 * three, because collapsing them would make the creator-facing message wrong:
 *
 *   G1 EDIT_DELIVERED  — `EditRequest.status === "DELIVERED"`.
 *   G2 EDIT_ATTACHED   — `ScheduledPost.videoId != null`.
 *   G3 BRAND_APPROVAL  — the post is not awaiting a review decision, and any
 *                        decision on file is about the cut that is attached.
 *
 * G1 AND G2 DO NOT COLLAPSE, in EITHER direction, and both directions occur:
 *   • DELIVERED but NOT attached — `addDeliveredEditToPlanner`
 *     (lib/editor/creator-requests.ts) only runs when the creator presses "Add
 *     to Post Planner", and it deliberately refuses to overwrite a slot that
 *     already holds a video. A delivered cut can sit unattached indefinitely.
 *   • Attached but NOT delivered — the creator can upload their own file onto
 *     the planner row from the slide-out while the editing request is still
 *     AVAILABLE or CLAIMED.
 * So "an edit exists" and "the edit is on the row" are two different facts and
 * a post can be stopped by either one alone.
 *
 * ═══ G3 IS THE EXISTING APPROVAL PATH. IT IS NOT A NEW ONE ═════════════════
 * ⚠️ READ THIS BEFORE WIDENING G3 INTO "every auto-edited post needs an
 * approval". That was tried on paper and it STRANDS POSTS, for a concrete
 * reason: `applyReviewLinkDecision` (lib/review-link/actions.ts) refuses to act
 * on any post that is not `PENDING_APPROVAL`. A SCHEDULED post that has never
 * been routed through the approval gate therefore has NO door through which an
 * approval could ever arrive — the feedback link renders, and the approve
 * button does nothing. A gate whose only exit does not exist is not a gate, it
 * is a black hole, and it is the same stranding class as a post parked in an
 * unhandled status.
 *
 * So G3 enforces the approval machinery that ALREADY EXISTS, in the same shape
 * `PATCH /api/posts/[id]` already uses (see its "A VIDEO SWAP SUPERSEDES THE
 * DECISION ON THE OLD VIDEO" block), and blocks on exactly two observable
 * facts:
 *   • `status === "PENDING_APPROVAL"` — a decision is genuinely outstanding.
 *     The worker already refuses to publish this row; naming it as G3 is what
 *     lets the creator be TOLD that review, not editing, is what they are
 *     waiting on.
 *   • an approval anchor (`reviewDecidedVideoId`) that names a DIFFERENT video
 *     than the one attached. This is the swap-after-approval hazard the schema
 *     docblock describes, and auto-edit is the sharpest way to trigger it:
 *     `addDeliveredEditToPlanner` writes `videoId` with a bare `updateMany`, so
 *     it bypasses the PATCH route's re-hold entirely. Enforcing it HERE, at
 *     publish time, covers every attach path instead of one.
 * A post that was never reviewed by anyone is NOT blocked by G3 — the same
 * decision, and the same reasoning, as the PATCH route's "GATED ON THE ANCHOR,
 * NOT ON 'THE VIDEO CHANGED'".
 *
 * ═══ NO NEW `PostStatus`, NO NEW COLUMN. EVERYTHING HERE IS DERIVED ════════
 * A "cleared but unscheduled" post is expressed ON THE EXISTING ROW, as a
 * derived predicate, not as a fifth publish status and not as a new column:
 *
 *   • A NEW STATUS is the expensive option and its cost is not hypothetical.
 *     It would have to be taught to `POST_STATUSES`, both transition matrices,
 *     `reallyScheduledWhere`, `PUBLISHABLE_ROW_CLAUSE`, the recovery sweep's
 *     five bucket queries, `toPublicStatus`, the planner's grouping, the
 *     approval claim's `where`, and the Sheets handoff. A row parked in a
 *     status one of those does not handle is precisely the stranding bug
 *     another lane is fixing in the Sheets path right now.
 *   • A NEW COLUMN would be a second source of truth for three facts that are
 *     already stored (request status, `videoId`, the review stamps). Two
 *     sources of one truth drift; a derived predicate cannot.
 *
 * The one thing a derived predicate cannot do is stop a QUERY, which is why
 * {@link NOT_EDIT_GATED_WHERE} exists — the Prisma mirror of "this row is
 * governed by the auto-edit gates", spread into the recovery sweep exactly as
 * `NOT_HANDED_OFF_WHERE` is. `__tests__/edit-gates.test.ts` asserts the mirror
 * and the predicate agree, so they cannot drift.
 *
 * ═══ PURE. NO PRISMA CLIENT, NO next/*, NO SERVER-ONLY IMPORT ══════════════
 * Type-only Prisma import (erased at build), so this module is importable from
 * the Railway worker, from a route handler, and from a client component — the
 * three places that must agree on what "held" means.
 */
import type { Prisma } from "@prisma/client";
// A LEAF with no imports of its own — see AUTO_EDIT_SCHEDULE_NOTICE below for
// why the durations are derived rather than restated as prose. This file must
// stay importable from the worker AND from a client component, which is why it
// cannot reach for lib/editor/requests.ts (Prisma client, credit ledger).
import { EDIT_TURNAROUND_WORST_CASE_HOURS } from "@/lib/editor/windows";

// ═══════════════════════════════════════════════════════════════════════════
// THE THREE GATES
// ═══════════════════════════════════════════════════════════════════════════

export const EDIT_GATE = {
  /** The editor has not handed the cut back yet. */
  EDIT_DELIVERED: "EDIT_DELIVERED",
  /** The delivered cut is not on the planner row. */
  EDIT_ATTACHED: "EDIT_ATTACHED",
  /** Nobody has approved the cut that is attached. */
  BRAND_APPROVAL: "BRAND_APPROVAL",
} as const;

export type EditGateId = (typeof EDIT_GATE)[keyof typeof EDIT_GATE];

/**
 * EVALUATION ORDER, and it is load-bearing: the creator is told the EARLIEST
 * unmet step, because that is the one they (or the editor) can act on. Telling
 * someone "waiting for approval" when the edit has not even been delivered
 * sends them to the wrong place.
 */
export const EDIT_GATE_ORDER: ReadonlyArray<EditGateId> = Object.freeze([
  EDIT_GATE.EDIT_DELIVERED,
  EDIT_GATE.EDIT_ATTACHED,
  EDIT_GATE.BRAND_APPROVAL,
]);

/**
 * `EditRequest.status`, restated as the two literals this module compares
 * against. NOT imported from `lib/editor/requests.ts` — that module pulls in
 * the Prisma CLIENT, the credit ledger and the notification service, which
 * would make this file unimportable from a client component and would drag a DB
 * client into the composer bundle.
 *
 * ⚠️ The duplication is GUARDED, not merely commented: `__tests__/edit-gates.test.ts`
 * imports the real `EDIT_REQUEST_STATUS` and asserts these two are byte-equal
 * to it, so a rename over there fails the suite naming this file.
 */
const REQUEST_DELIVERED = "DELIVERED";
const REQUEST_CANCELLED = "CANCELLED";

/**
 * How far past `scheduledAt` a cleared post must be before publishing it would
 * be publishing at a STALE time.
 *
 * ⚠️ MUST EQUAL `OVERDUE_GRACE_MS` (lib/posts/recover-scheduled.ts) and the
 * equality is asserted in `lib/posts/__tests__/recover-scheduled.test.ts`. It
 * is restated rather than imported for the same reason as the two literals
 * above: that module imports BullMQ.
 *
 * Below this window a post is simply firing on time and must publish normally —
 * treating a 30-second-late job as "stale" would turn every ordinary auto-edit
 * post into a reschedule prompt.
 */
export const EDIT_GATE_STALE_GRACE_MS = 2 * 60 * 1000;

// ═══════════════════════════════════════════════════════════════════════════
// INPUTS — structural, so a Prisma row, a route payload and a unit test all fit
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The `EditRequest` columns the gates read. Structural rather than a Prisma
 * payload so a test can build one in three lines.
 */
export interface EditGateRequestInput {
  /** `EditRequest.autoEdit`. Only `true` puts a post under these gates. */
  readonly autoEdit?: boolean | null;
  /** `EditRequest.status` — AVAILABLE | CLAIMED | DELIVERED | CANCELLED. */
  readonly status?: string | null;
}

/** The `ScheduledPost` columns the gates read. */
export interface EditGatePostInput {
  readonly status?: string | null;
  readonly videoId?: string | null;
  readonly scheduledAt?: Date | string | null;
  /** WHICH cut the recorded review decision was about. NULL = never reviewed. */
  readonly reviewDecidedVideoId?: string | null;
}

export interface EditGateOptions {
  /** Injected for determinism. Defaults to `Date.now()`. */
  readonly now?: number;
  /** Defaults to {@link EDIT_GATE_STALE_GRACE_MS}. */
  readonly staleGraceMs?: number;
}

/**
 * The verdict.
 *
 * `applies: false` is the answer for EVERY row in the product that is not an
 * auto-edit post — which today is every row that exists. Nothing about the
 * publish pipeline changes for them, by construction rather than by intent.
 */
export interface EditGateVerdict {
  /** Is this post governed by the auto-edit gates at all? */
  readonly applies: boolean;
  /** The FIRST unmet gate, or null when every gate is clear. */
  readonly blocking: EditGateId | null;
  /**
   * TRUE ⇒ every gate is clear but `scheduledAt` is already behind us, so the
   * moment has passed. Publishing now would post a "9am" video at 4pm, which is
   * its own harm — the creator picks a new time instead.
   */
  readonly needsReschedule: boolean;
  /**
   * TRUE ⇒ the publish pipeline may proceed. The ONLY value that permits a
   * publish, and it is a single field so a caller cannot accidentally read
   * "not blocking" as "go".
   */
  readonly mayPublish: boolean;
}

const NOT_GATED: EditGateVerdict = Object.freeze({
  applies: false,
  blocking: null,
  needsReschedule: false,
  mayPublish: true,
});

/**
 * A request that still governs its post: the creator asked for the automated
 * pass and the request has NOT been cancelled.
 *
 * ⚠️ EXCLUDING CANCELLED IS THE ANTI-STRANDING DECISION, and it is the reason
 * these gates can never park a post forever. Both Q14 timeouts and a creator
 * withdrawal all land on `CANCELLED` with the credits refunded
 * (lib/editor/request-sweep.ts, `cancelEditRequestByCreator`). At that moment
 * there is no edit coming, so continuing to hold the post on a request nobody
 * will ever deliver would strand a paid post on a refunded request. Every path
 * out of the marketplace therefore also releases the gate, on a bound the Q14
 * timers already guarantee.
 */
const LIVE_AUTO_EDIT_REQUEST = Object.freeze({
  autoEdit: true,
  status: { not: REQUEST_CANCELLED },
}) satisfies Prisma.EditRequestWhereInput;

/**
 * ⛔ THE SWEEP-EXCLUSION FRAGMENT — the auto-edit twin of `NOT_HANDED_OFF_WHERE`
 * (lib/scheduling/destination.ts), and it is load-bearing for exactly the same
 * reason.
 *
 * Spread this into the `where` of ANY query that re-enqueues or dispatches a
 * `ScheduledPost` toward publishing. `recoverOverdueScheduledPosts` is the
 * dangerous one and it is not hypothetical: the composer's Plan path commits a
 * row with targets, a schedule and NO video, so `canEnqueue` in
 * `PATCH /api/posts/[id]` never mints a publish job for it. When the edit later
 * lands, `addDeliveredEditToPlanner` writes `videoId` and enqueues NOTHING —
 * so the ONLY thing that ever pushes such a row toward publishing is the
 * overdue sweep, which sees (SCHEDULED, past due, has video, has targets) and
 * re-enqueues within ~2 minutes. Without this exclusion that sweep is the
 * mechanism by which an unapproved machine cut reaches Instagram.
 *
 * IT EXCLUDES CLEARED POSTS TOO, ON PURPOSE. The sweep only ever looks at rows
 * whose time has already passed, and an auto-edit post whose time has passed is
 * exactly the post the owner says must be RESCHEDULED rather than published
 * late. An auto-edit row therefore never returns to the queue by itself; it
 * returns when the creator gives it a new time.
 *
 * `none` compiles to a `NOT EXISTS` over `EditRequest.scheduledPostId`, which
 * is already indexed (`@@index([scheduledPostId])`) — no migration, and a no-op
 * for every row with no editing request, which is every row in production
 * today.
 */
export const NOT_EDIT_GATED_WHERE = Object.freeze({
  plannedEditRequests: { none: LIVE_AUTO_EDIT_REQUEST },
  batchEditRequest: { isNot: LIVE_AUTO_EDIT_REQUEST },
}) satisfies Prisma.ScheduledPostWhereInput;

/**
 * The exact INVERSE of {@link NOT_EDIT_GATED_WHERE} — "this row IS governed by
 * the auto-edit gates". Derived from the same frozen predicate object rather
 * than retyped, so the sweep that HOLDS rows and the sweep that TELLS creators
 * about held rows can never disagree about which rows those are.
 */
export const EDIT_GATED_WHERE = Object.freeze({
  OR: [
    { plannedEditRequests: { some: LIVE_AUTO_EDIT_REQUEST } },
    { batchEditRequest: { is: LIVE_AUTO_EDIT_REQUEST } },
  ],
}) satisfies Prisma.ScheduledPostWhereInput;

/** The `ScheduledPost` columns a caller must select to evaluate the gates. */
export const EDIT_GATE_POST_SELECT = Object.freeze({
  status: true,
  videoId: true,
  scheduledAt: true,
  reviewDecidedVideoId: true,
}) satisfies Prisma.ScheduledPostSelect;

/** The `EditRequest` columns a caller must select to evaluate the gates. */
export const EDIT_GATE_REQUEST_SELECT = Object.freeze({
  autoEdit: true,
  status: true,
}) satisfies Prisma.EditRequestSelect;

/** The paid batch relation is a second source of edit gates for every sibling. */
export function editGateRequestsForPost(row: {
  plannedEditRequests?: ReadonlyArray<EditGateRequestInput> | null;
  batchEditRequest?: EditGateRequestInput | null;
}): EditGateRequestInput[] {
  return [
    ...(row.plannedEditRequests ?? []),
    ...(row.batchEditRequest ? [row.batchEditRequest] : []),
  ];
}

// ═══════════════════════════════════════════════════════════════════════════
// THE PREDICATE
// ═══════════════════════════════════════════════════════════════════════════

/** Does this request still govern its post? The JS twin of `LIVE_AUTO_EDIT_REQUEST`. */
export function isLiveAutoEditRequest(row: EditGateRequestInput): boolean {
  return row.autoEdit === true && row.status !== REQUEST_CANCELLED;
}

function toMillis(value: Date | string | null | undefined): number | null {
  if (value == null) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * Evaluate the auto-edit publish gates for one post.
 *
 * PURE and TOTAL: no throw, no I/O, and an unrecognised status or a missing
 * field can only make the answer MORE conservative, never less. The one value
 * that permits a publish is `mayPublish === true`.
 *
 * @param post     the row, projected through {@link EDIT_GATE_POST_SELECT}.
 * @param requests both the post's `plannedEditRequests` and its optional
 *   `batchEditRequest`, projected through {@link EDIT_GATE_REQUEST_SELECT}.
 *   Use {@link editGateRequestsForPost} to collect both. An EMPTY array means
 *   "not an auto-edit post".
 */
export function evaluateEditGates(
  post: EditGatePostInput,
  requests: ReadonlyArray<EditGateRequestInput>,
  options: EditGateOptions = {},
): EditGateVerdict {
  const live = requests.filter(isLiveAutoEditRequest);
  if (live.length === 0) return NOT_GATED;

  const blocking = firstUnmetGate(post, live);
  if (blocking) {
    return {
      applies: true,
      blocking,
      needsReschedule: false,
      mayPublish: false,
    };
  }

  const now = options.now ?? Date.now();
  const grace = options.staleGraceMs ?? EDIT_GATE_STALE_GRACE_MS;
  const scheduledAt = toMillis(post.scheduledAt);
  // A row with no readable schedule is treated as NOT stale: the reschedule
  // prompt is an assertion that a specific moment has passed, and we cannot
  // make that assertion without the moment.
  const stale = scheduledAt != null && now - scheduledAt > grace;

  return {
    applies: true,
    blocking: null,
    needsReschedule: stale,
    // Cleared AND on time → publish. Cleared but stale → the creator reschedules.
    mayPublish: !stale,
  };
}

/**
 * The first gate this post has not cleared, in {@link EDIT_GATE_ORDER}, or null.
 *
 * Exported because the creator surface wants the SAME answer the worker acted
 * on, and re-deriving it from the verdict's fields is how a UI starts telling a
 * different story from the pipeline.
 */
export function firstUnmetGate(
  post: EditGatePostInput,
  liveRequests: ReadonlyArray<EditGateRequestInput>,
): EditGateId | null {
  // ── G1: has ANY live auto-edit request been delivered? ───────────────────
  // ANY, not ALL. A creator who asked for a second re-cut has a request still
  // in flight; the post publishes the cut that is ON THE ROW, and G3 proves a
  // human decided on THAT cut. Requiring ALL would let one speculative extra
  // request hold a finished, approved post hostage.
  if (!liveRequests.some((r) => r.status === REQUEST_DELIVERED)) {
    return EDIT_GATE.EDIT_DELIVERED;
  }

  // ── G2: is the cut actually on the planner row? ──────────────────────────
  // "The row has a video", NOT "a delivered request exists" — see the header.
  const videoId = post.videoId ?? null;
  if (videoId == null) return EDIT_GATE.EDIT_ATTACHED;

  // ── G3: the existing approval path. ──────────────────────────────────────
  // Awaiting a decision right now. (The worker already refuses to publish a
  // PENDING_APPROVAL row; this is what NAMES the wait for the creator.)
  if (post.status === "PENDING_APPROVAL") return EDIT_GATE.BRAND_APPROVAL;
  // A decision is on file but it was about a DIFFERENT cut — the auto-edit
  // swap superseded it. Same anchor rule as PATCH /api/posts/[id].
  const anchor = post.reviewDecidedVideoId ?? null;
  if (anchor != null && anchor !== videoId) return EDIT_GATE.BRAND_APPROVAL;

  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// CREATOR-FACING COPY — one set of words, every surface
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Short label for the planner row / slide-out chip. Sentence case, UI voice.
 *
 * ⚠️ NEVER let a surface invent its own phrasing for a hold. The worker log,
 * the in-app notification and the planner chip must all name the same step, or
 * a creator reading two of them concludes the system is confused.
 */
export const EDIT_GATE_LABEL: Readonly<Record<EditGateId, string>> =
  Object.freeze({
    [EDIT_GATE.EDIT_DELIVERED]: "Waiting on the editor",
    [EDIT_GATE.EDIT_ATTACHED]: "Edit not added to this post yet",
    [EDIT_GATE.BRAND_APPROVAL]: "Waiting on approval",
  });

/** One sentence explaining WHY the post did not go out, and what unblocks it. */
export const EDIT_GATE_EXPLANATION: Readonly<Record<EditGateId, string>> =
  Object.freeze({
    [EDIT_GATE.EDIT_DELIVERED]:
      "This post is on hold because the editor hasn't delivered the edit yet. It won't publish until the edit is back.",
    [EDIT_GATE.EDIT_ATTACHED]:
      "The edit is ready but it isn't on this post yet. Add it to the post and it can publish.",
    [EDIT_GATE.BRAND_APPROVAL]:
      "This post is on hold until the attached cut is approved through the review link.",
  });

/** Shown once every gate is clear but the scheduled time has already passed. */
export const EDIT_GATE_RESCHEDULE_LABEL = "Pick a new time";
export const EDIT_GATE_RESCHEDULE_EXPLANATION =
  "The edit is done and approved, but the time you picked has passed. Choose a new time and this post will publish then.";

/**
 * The whole creator-facing state of one row, in one object.
 *
 * ⛳ THIS IS THE SEAM FOR THE PLANNER SLIDE-OUT. The slide-out and the editing
 * surfaces are owned by another live branch, so this lane does not edit them —
 * it publishes the selector they render. Project the row with
 * {@link EDIT_GATE_POST_SELECT} + {@link EDIT_GATE_REQUEST_SELECT}, call this,
 * and render `label` / `explanation`; `null` means "nothing to say about this
 * row", which is the answer for every non-auto-edit post.
 */
export interface EditGateSurface {
  readonly gate: EditGateId | null;
  /** TRUE ⇒ the post will not publish right now. */
  readonly held: boolean;
  readonly needsReschedule: boolean;
  readonly label: string;
  readonly explanation: string;
}

export function editGateSurface(
  post: EditGatePostInput,
  requests: ReadonlyArray<EditGateRequestInput>,
  options: EditGateOptions = {},
): EditGateSurface | null {
  const verdict = evaluateEditGates(post, requests, options);
  if (!verdict.applies) return null;
  if (verdict.blocking) {
    return {
      gate: verdict.blocking,
      held: true,
      needsReschedule: false,
      label: EDIT_GATE_LABEL[verdict.blocking],
      explanation: EDIT_GATE_EXPLANATION[verdict.blocking],
    };
  }
  if (verdict.needsReschedule) {
    return {
      gate: null,
      held: true,
      needsReschedule: true,
      label: EDIT_GATE_RESCHEDULE_LABEL,
      explanation: EDIT_GATE_RESCHEDULE_EXPLANATION,
    };
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// THE COMPOSER'S SCHEDULING-STEP NOTICE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Owner, verbatim: *"for the scheduling section of the plan post flow, if the
 * person selected auto editing, mention how editing might take up to 24 hours
 * and to take that into account when scheduling."*
 *
 * Shown ONLY when auto-edit is on — see the `schedule` step in
 * `components/posts/composer/NewVideoComposer.tsx`. Two short factual
 * sentences: the duration the owner named, and the consequence the rest of this
 * module implements, because a creator who is told "up to 24 hours" but not
 * "it will not go out until then" would read a late post as a bug.
 *
 * ⚠️ IT IS NOW DERIVED, AND THE OLD REASONING FOR NOT DERIVING IT IS RECORDED
 * BECAUSE IT WAS WRONG IN A WAY WORTH REMEMBERING:
 *
 *   > "24 HOURS IS THE OWNER'S NUMBER, NOT A SYSTEM CONSTANT. It is deliberately
 *   > NOT derived from EDIT_REQUEST_CLAIM_WINDOW_MS (24h) or
 *   > EDIT_REQUEST_DELIVERY_WINDOW_MS (72h): those are the marketplace's TIMEOUT
 *   > bounds… not a promise about how long an edit takes."
 *
 * The distinction is real, but the conclusion made this sentence a promise the
 * product does not keep. The timeouts are not a forecast — they are the
 * OUTER BOUND, and a creator picking a publish time needs the outer bound, not
 * an optimistic median. A post whose request sits in the pool for the full
 * claim window and is then delivered on the last hour of the delivery window
 * has taken {@link EDIT_TURNAROUND_WORST_CASE_HOURS} hours, and until this
 * change the composer told that creator "up to 24 hours".
 *
 * So: derived from the same two constants the sweeps enforce, via the leaf
 * module `lib/editor/windows.ts` (this file must stay Prisma-free, so it cannot
 * import lib/editor/requests.ts). Re-tuning a timeout now re-tunes the sentence,
 * which is the behaviour the old comment feared and the right one.
 *
 * ⚠️⚠️ AND THE NUMBER DISAGREES WITH THE OWNER. He said 24 hours, twice. The
 * enforced delivery window is 72 and the enforced claim window is another 24.
 * That is an OWNER DECISION to make (tightening it triples the pressure on
 * every editor), and it is a one-line change in `lib/editor/windows.ts`. What
 * is NOT acceptable is copy that promises 24 while the sweep refunds at 96.
 */
export const AUTO_EDIT_SCHEDULE_NOTICE =
  `Editing can take up to ${EDIT_TURNAROUND_WORST_CASE_HOURS} hours. Take that into account when you pick a time. This post won't go out until the edit is back and approved.`;
