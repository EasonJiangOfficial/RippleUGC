/**
 * "Did a reviewer actually decide this, and which way?" — for the CREATOR's
 * surfaces (the Auto Poster slide-out), derived from RECORDED PROVENANCE only.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THIS FILE EXISTS BECAUSE OF #1173. READ THAT BEFORE CHANGING IT.
 *
 * #1173 removed config-based inference of "was this genuinely approved" from
 * the public review page and replaced it with recorded provenance
 * (`ScheduledPost.reviewDecidedVia`). The reasoning, verbatim from
 * `lib/review-link/public-view.ts`: telling somebody a video was approved when
 * nobody approved it "claims a sign-off that never happened".
 *
 * The owner then asked for an "accepted tag" on the creator side. The obvious
 * implementation — `status === "SCHEDULED" ? "Accepted" : …` — is precisely the
 * bug #1173 deleted, just moved to another screen. It is WRONG for the majority
 * of rows: most posts reach SCHEDULED with no approval gate in front of them at
 * all (`lib/approval/gate.ts` holds only brand-force-enabled campaigns and
 * explicit per-post creator self-holds), so SCHEDULED means "queued", never
 * "someone said yes".
 *
 * So ACCEPTED is emitted ONLY when a decision is on the row as a fact:
 *
 *   1. A stamped `ApprovalRecord` with `status: "APPROVED"`. Written by
 *      `handleApprovalDecision`'s winner-only tail, carrying `decidedByName`
 *      and `decidedAt` — a named human decision.
 *   2. `reviewDecidedVia === "PUBLIC_LINK"` WITH a `reviewDecidedAt`, on a post
 *      that is in an approved-and-moving status. The public link's actor is
 *      anonymous by owner decision, so there is no name to record; the stamp is
 *      the whole record. `lib/review-link/actions.ts` writes it inside the same
 *      atomic claim that performs the decision and rolls it back if the
 *      decision fails, so a stamp that survives is a decision that happened.
 *
 * Condition 2 reads `status` — but NOT as the evidence. The evidence is the
 * PUBLIC_LINK stamp; the status only disambiguates WHICH way that recorded
 * decision went, because `reviewDecidedVia` records the CHANNEL, not the
 * verdict. Drop the stamp and this function returns null no matter what the
 * status says. That is the exact distinction `approvalWasGenuine` +
 * `toPublicStatus` already draw on the public side, kept in lockstep here.
 *
 * A creator releasing their OWN self-hold (`POST /api/posts/[id]/self-approve`)
 * deliberately produces NO tag: `handleApprovalDecision` stamps only
 * PRE-EXISTING pending ApprovalRecords and a self-held post normally has none,
 * so there is nothing to read — and correctly so. The owner asked for a tag for
 * when "the reviewer accepts a video"; a creator clicking their own release is
 * not a reviewer accepting anything.
 * ────────────────────────────────────────────────────────────────────────────
 */
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "./constants";

/**
 * A decision that is RECORDED on the row. `null` means "no reviewer decision is
 * on file" — which is the answer for the overwhelming majority of posts and
 * must never be rendered as an outcome.
 */
export type RecordedReviewDecision = "ACCEPTED" | "DENIED" | null;

/**
 * Post statuses that a genuine approval moves a row INTO. Mirrors
 * `APPROVED_STATUSES` in `lib/review-link/actions.ts` — the same set that
 * module treats as "the approval already landed" for idempotency.
 */
const APPROVED_STATUSES = new Set([
  "SCHEDULED",
  "PUBLISHING",
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
]);

/** The latest decided `ApprovalRecord`, as GET /api/posts/[id] returns it. */
export interface ApprovalDecisionInput {
  readonly status: string;
  readonly decidedByName?: string | null;
  readonly decidedAt?: string | null;
}

/**
 * Exactly the columns this needs. Structural (not a Prisma payload) so a client
 * component, a route, and a unit test can all satisfy it, and so a narrower
 * `select` cannot silently change the answer.
 */
export interface RecordedDecisionInput {
  readonly status: string;
  /** `"PUBLIC_LINK"` when the decision arrived through the anonymous link. */
  readonly reviewDecidedVia?: string | null;
  /** When that stamp was written. Required — a stamp with no time is not one. */
  readonly reviewDecidedAt?: string | Date | null;
  /** Latest decided ApprovalRecord, when one exists. */
  readonly approvalDecision?: ApprovalDecisionInput | null;
}

/**
 * The recorded outcome, or `null` when nothing is on file.
 *
 * Ordering note: the ApprovalRecord is consulted FIRST because it is the richer
 * record (it names a decider). The PUBLIC_LINK stamp is the fallback for the
 * on-site-only posts that have no ApprovalRecord at all — which is the entire
 * population this feature targets, since a post with no Discord/Slack
 * integration never gets a record (see the `reviewDecidedVia` schema comment).
 */
export function recordedReviewDecision(
  post: RecordedDecisionInput,
): RecordedReviewDecision {
  const record = post.approvalDecision;
  if (record?.status === "APPROVED" && APPROVED_STATUSES.has(post.status)) {
    return "ACCEPTED";
  }
  if (record?.status === "REJECTED" && post.status === "REJECTED") {
    return "DENIED";
  }

  // The anonymous link's stamp. BOTH halves are required: `reviewDecidedVia`
  // alone could linger from a rolled-back write in a pathological case, and a
  // decision with no timestamp is not a record of anything.
  const viaLink =
    post.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK &&
    post.reviewDecidedAt != null;
  if (!viaLink) return null;

  if (APPROVED_STATUSES.has(post.status)) return "ACCEPTED";
  if (post.status === "REJECTED") return "DENIED";

  // Stamped, but the row has since moved somewhere the decision no longer
  // describes (CANCELLED, FAILED, or back to PENDING_APPROVAL after a
  // resubmit). Report nothing rather than a stale verdict.
  return null;
}

/**
 * The reviewer's note to show the creator, or `null`.
 *
 * `reviewFeedback` is the decision-agnostic column (see the schema comment) and
 * wins. `rejectionReason` is the FALLBACK, and only on a REJECTED post: rows
 * denied before `reviewFeedback` existed have their text only there, and on a
 * denial the two columns hold the same string anyway. It is deliberately NOT a
 * fallback on an approved post — a lingering `rejectionReason` on a row that
 * was later approved would be feedback from a PREVIOUS cycle
 * (`handleApprovalDecision` nulls it on approve, so this is belt-and-braces).
 */
export function reviewerFeedbackFor(post: {
  readonly status: string;
  readonly reviewFeedback?: string | null;
  readonly rejectionReason?: string | null;
}): string | null {
  const own = post.reviewFeedback?.trim();
  if (own) return own;
  if (post.status !== "REJECTED") return null;
  return post.rejectionReason?.trim() || null;
}

/**
 * ─── THE APPROVAL TOGGLE LOCKS ONCE A REVIEWER HAS ACTED ─────────────────────
 *
 * Owner, 2026-08-20, verbatim: "I already scheduled the post and someone
 * already approved the video so I shouldnt be able to turn this off after the
 * fact, I should only be able to turn this off if someone hasnt reviewed the
 * video yet".
 *
 * This is the other half of "the toggle owns the public review link". Opting
 * out DELETES the link (lib/review-link/approval-toggle.ts). Without this lock,
 * a creator could take a video a reviewer had already approved, switch approval
 * off, and destroy both the link and the reviewer's route back to it. The lock
 * and the deletion are one design.
 *
 * THE SIGNAL IS `reviewDecidedVideoId`, and deliberately not a second notion:
 *
 *  - It is stamped in the SAME atomic statement that records the decision
 *    (`lib/review-link/actions.ts`), so a stamp that exists is a decision that
 *    happened. `reviewDecidedVia` alone records only the CHANNEL.
 *  - It is CLEARED when a video swap supersedes the decision (the
 *    `supersedesPriorDecision` branch in `app/api/posts/[id]/route.ts`). So a
 *    superseded decision UNLOCKS the toggle, which is the right answer: the
 *    approval no longer describes the attached video, that route has already
 *    re-held the post at PENDING_APPROVAL, and nobody has reviewed the cut that
 *    is on the row now. `resubmitGateFor` reads the same null the same way.
 *  - It is the anchor, so the lock cannot outlive what it protects.
 *
 * A BRAND-gated post is NOT this function's business and is deliberately left
 * to the guard that already owns it: the PATCH route 403s a creator release on
 * a post whose brand currently gates it, and `postNeedsApproval`'s brand branch
 * wins over the creator branch regardless of this column.
 *
 * ONLY THE "OFF" DIRECTION IS LOCKED. Turning approval back ON is always
 * allowed; it can only ever ADD a hold, never remove one.
 */
export const APPROVAL_TOGGLE_LOCKED_MESSAGE =
  "A reviewer already decided on this video, so approval cannot be switched off. Replace the video if you want to start a new review.";

export interface ApprovalToggleLockInput {
  /** `ScheduledPost.reviewDecidedVideoId` — the video a decision was about. */
  readonly reviewDecidedVideoId?: string | null;
}

/**
 * May the creator switch "Require approval before publishing" OFF?
 *
 * Both the toggle's `disabled` prop and the PATCH route's refusal read THIS, so
 * a greyed control and a 409 can never disagree. This repo has shipped that
 * exact mismatch three times.
 *
 * @returns `null` when the toggle is free, or the sentence to show the creator.
 */
export function approvalToggleOffLockReason(
  post: ApprovalToggleLockInput,
): string | null {
  return post.reviewDecidedVideoId != null
    ? APPROVAL_TOGGLE_LOCKED_MESSAGE
    : null;
}
