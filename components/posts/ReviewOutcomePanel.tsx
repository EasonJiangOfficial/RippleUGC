"use client";

/**
 * THE review outcome surface: what a reviewer decided, what they wrote, and
 * what the creator can do next.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * ONE COMPONENT, DELIBERATELY, FOR BOTH SCREENS.
 *
 * The creator sees a post in two places — the Auto Poster slide-out
 * (`components/posts/PlannerSlideout.tsx`) and the post detail page
 * (`app/posts/[id]/page.tsx`) — and the owner asked for the same four things on
 * both: the denied status, the reviewer's feedback, re-upload, and resubmit.
 * Two implementations of that is how this repo ended up with three hand-rolled
 * reference-video previews that drifted until the owner reported one of them as
 * "an old component" (unified in #1202). This is that same shape, caught before
 * it forks: both screens render THIS, and the surface-specific part — where the
 * video-replace panel actually lives — is passed in as `onReplaceVideo`.
 *
 * It REPLACES `components/posts/BrandFeedbackCard.tsx`, which did a strict
 * subset of this (rejection reason + decider byline) and only on the detail
 * page, ~700px below the fold under the metrics, the platform cards and the
 * view-tracking panel — which is why the owner's screenshot of a REJECTED post
 * showed no feedback anywhere. Its byline behaviour is carried over verbatim
 * below; nothing it did is lost.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE "ACCEPTED" TAG IS NOT DERIVED FROM STATUS. THIS IS THE WHOLE POINT.
 *
 * `recordedReviewDecision` (lib/review-link/decision-record.ts) answers "is
 * there a decision ON FILE", from an `ApprovalRecord` or the PUBLIC_LINK
 * provenance stamp — never from `status === "SCHEDULED"`, which for most posts
 * means "queued", not "someone said yes". #1173 deleted exactly that inference
 * from the public page; re-introducing it here would be the same bug on a
 * different screen. Read that module before touching this one.
 *
 * The DENIED side needs no such care and gets none: `status === "REJECTED"`
 * IS the fact that somebody rejected it. The asymmetry is deliberate — only the
 * affirmative can be over-claimed.
 *
 * COPY vs ENUM. The `PostStatus` value is `REJECTED` and stays `REJECTED`
 * everywhere in code; the owner's word is "denied". The user-facing string here
 * is "Denied" and the enum is untouched — a rename would be a migration for a
 * label.
 * ────────────────────────────────────────────────────────────────────────────
 */

import { format, parseISO } from "date-fns";
import { useState } from "react";
import { CheckCircle2, MessageSquare, RotateCcw, Undo2, Upload, XCircle } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { REVIEW_DECIDED_VIA_PUBLIC_LINK } from "@/lib/review-link/constants";
import {
  recordedReviewDecision,
  reviewerFeedbackFor,
  type ApprovalDecisionInput,
} from "@/lib/review-link/decision-record";
import { resubmitGateFor } from "@/lib/review-link/resubmit-gate";

/**
 * What the creator is told after pressing Undo. Mirrors
 * `CancelLinkApprovalResult["outcome"]` plus a transport-failure arm; each one
 * says something DIFFERENT, because they are different events. TOO_LATE in
 * particular is not a failure — the approval did exactly what it promised — and
 * dressing it up as "could not undo" would be the second lie in this feature.
 */
const UNDO_RESULT_COPY: Record<string, string> = {
  CANCELLED:
    "Approval undone. This video won't publish — it's back in Pending approval. Credits already spent on it are not refunded.",
  ALREADY_CANCELLED:
    "Already undone. This video is back in Pending approval and won't publish.",
  TOO_LATE:
    "Too late — the publisher already picked this video up, so it's going out. Nothing was changed.",
  NOT_LINK_APPROVED:
    "This approval didn't come from the public review link, so there's nothing here to undo.",
  ERROR: "Could not reach the server. Nothing was changed — try again.",
};

export interface ReviewOutcomePanelPost {
  /** Needed to address the cancel request. Omit and the undo is not offered. */
  readonly id?: string | null;
  readonly status: string;
  readonly rejectionReason?: string | null;
  /** Decision-agnostic reviewer note (ScheduledPost.reviewFeedback). */
  readonly reviewFeedback?: string | null;
  readonly reviewDecidedVia?: string | null;
  readonly reviewDecidedAt?: string | null;
  /** Latest decided ApprovalRecord, as GET /api/posts/[id] returns it. */
  readonly approvalDecision?: ApprovalDecisionInput | null;
  /**
   * True only for a genuine brand-sponsored post. Drives the attribution word.
   * Fail-closed to false (the Ripple-team wording), the same convention
   * BrandFeedbackCard used — a missing flag must never imply an unverified
   * brand relationship.
   */
  readonly isBrandSponsored?: boolean;
  /**
   * The currently attached video. BOTH shapes are read (see
   * `lib/review-link/resubmit-gate.ts`): the raw column and the joined object
   * are both present on `GET /api/posts/[id]`, and the planner's optimistic
   * rows carry only one of them.
   */
  readonly videoId?: string | null;
  readonly video?: { readonly id?: string | null } | null;
  /**
   * WHICH video the recorded decision was about
   * (`ScheduledPost.reviewDecidedVideoId`). Drives the resubmit gate below.
   */
  readonly reviewDecidedVideoId?: string | null;
}

export interface ReviewOutcomePanelProps {
  readonly post: ReviewOutcomePanelPost;
  /**
   * Open this surface's OWN video-replace UI. Both screens already have one
   * (both call it "Replace Video"), so this component surfaces the affordance
   * where a denied creator is actually looking and lets the host own the
   * upload/Drive machinery. Omit it and the button is not rendered.
   */
  readonly onReplaceVideo?: () => void;
  /** Send the post back for review. Omit and the button is not rendered. */
  readonly onResubmit?: () => void;
  readonly isResubmitting?: boolean;
  /**
   * Who releases the post once it is back in review — purely to keep the
   * helper text honest about what happens next. `true` = a brand owns the gate.
   */
  readonly brandOwnsApproval?: boolean;
}

function safeDate(iso: string): string | null {
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return null;
  }
}

export function ReviewOutcomePanel({
  post,
  onReplaceVideo,
  onResubmit,
  isResubmitting = false,
  brandOwnsApproval = false,
}: ReviewOutcomePanelProps) {
  const outcome = recordedReviewDecision(post);
  const feedback = reviewerFeedbackFor(post);
  const isDenied = post.status === "REJECTED";

  // ── The undo for an ANONYMOUS approval ───────────────────────────────────
  //
  // `POST /api/posts/[id]/review-link/cancel` and the 30-minute publish floor
  // (`LINK_APPROVAL_PUBLISH_BUFFER_MS`) both shipped, both work — and until now
  // NOTHING in the app called the endpoint. So the window existed only in the
  // backend, every link approval was irreversible in practice, and the
  // notification that said "open the post to cancel" pointed at nothing. This
  // is the control that sentence was always describing.
  //
  // The predicate is the SAME one `cancelLinkApproval` enforces — link
  // provenance plus still-SCHEDULED — so this is never a dead button. Anything
  // past SCHEDULED is the worker's, and an authenticated approval has its own
  // affordances and is deliberately out of scope there.
  const [undoState, setUndoState] = useState<"idle" | "sending" | string>("idle");
  const canUndoLinkApproval =
    outcome === "ACCEPTED" &&
    post.status === "SCHEDULED" &&
    post.reviewDecidedVia === REVIEW_DECIDED_VIA_PUBLIC_LINK &&
    Boolean(post.id);

  async function undoLinkApproval() {
    setUndoState("sending");
    try {
      const res = await fetch(`/api/posts/${post.id}/review-link/cancel`, {
        method: "POST",
      });
      const body = (await res.json()) as { outcome?: string };
      setUndoState(
        body.outcome && body.outcome in UNDO_RESULT_COPY ? body.outcome : "ERROR",
      );
    } catch {
      setUndoState("ERROR");
    }
  }
  // ponytail: no router.refresh() on success — the result line already states
  // the new truth and the next navigation re-reads the row. Wire a callback if
  // a stale SCHEDULED badge elsewhere on the screen starts confusing people.

  // ── May this be sent back yet? ───────────────────────────────────────────
  //
  // Owner 2026-07-31: "right now I just hit resubmit without doing anything and
  // it worked". `PATCH /api/posts/[id]` is the authority and 409s; this is the
  // same predicate, run early, so the creator is TOLD instead of refused.
  //
  // DISABLED, NOT HIDDEN, and the reason is rendered beside it. A button that
  // silently vanishes reads as a bug — the owner has objected to exactly that
  // before. A greyed button with "Replace the video first" next to it reads as
  // an instruction, and it keeps the Replace video control (which is the thing
  // to do next) sitting right alongside it.
  const resubmitGate = resubmitGateFor(post);

  // Nothing recorded, nothing written, and nothing to do: render nothing rather
  // than an empty panel. This is the case for the overwhelming majority of
  // posts and it must stay silent — a box saying "no feedback" on every post
  // the creator opens is noise that trains them to ignore this area.
  if (!isDenied && outcome !== "ACCEPTED" && !feedback) return null;

  const attribution = post.isBrandSponsored ? "the brand" : "the Ripple team";

  // Who/when, but ONLY when the record actually describes THIS outcome — a
  // stale APPROVED record from an earlier cycle must never be attributed to a
  // rejection (carried over verbatim from BrandFeedbackCard).
  const record = post.approvalDecision;
  const matchingRecord =
    (isDenied && record?.status === "REJECTED") ||
    (outcome === "ACCEPTED" && record?.status === "APPROVED")
      ? record
      : null;
  const decidedAt = matchingRecord?.decidedAt
    ? safeDate(matchingRecord.decidedAt)
    : outcome === "ACCEPTED" && post.reviewDecidedAt
      ? safeDate(post.reviewDecidedAt)
      : null;
  const verb = isDenied ? "Denied" : "Accepted";
  const byline = matchingRecord?.decidedByName
    ? `${verb} by ${matchingRecord.decidedByName}${decidedAt ? ` · ${decidedAt}` : ""}`
    : decidedAt
      ? `${verb} ${decidedAt}`
      : null;

  return (
    <div className="space-y-3" data-testid="review-outcome-panel">
      {/* ── The outcome itself ────────────────────────────────────────────── */}
      {isDenied && (
        <div
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] p-4"
          data-testid="review-outcome-denied"
        >
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 text-[var(--color-danger)] shrink-0" />
            <h3 className="text-[13px] font-medium text-[var(--color-danger)]">
              Denied by {attribution}
            </h3>
          </div>
          <p className="mt-1.5 text-sm text-themed-muted leading-relaxed">
            This video won&apos;t publish. Make the changes below, then send it
            back for review.
          </p>
          {byline && (
            <p
              data-testid="review-outcome-byline"
              className="mt-2 text-xs text-themed-dim"
            >
              {byline}
            </p>
          )}
        </div>
      )}

      {/* ── ACCEPTED — rendered ONLY against a recorded decision ───────────── */}
      {outcome === "ACCEPTED" && (
        <div
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-success)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_10%,transparent)] p-4"
          data-testid="review-outcome-accepted"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0" />
            <h3 className="text-[13px] font-medium text-[var(--color-success)]">
              Accepted
            </h3>
          </div>
          {/* Once the undo has landed, the `post` prop is STALE — it still says
              SCHEDULED — so this standing sentence would sit directly above
              "it won't publish". Drop the promise, keep the fact. */}
          <p className="mt-1.5 text-sm text-themed-muted leading-relaxed">
            A reviewer approved this video.
            {undoState === "CANCELLED" || undoState === "ALREADY_CANCELLED"
              ? ""
              : " It publishes at its scheduled time."}
          </p>
          {byline && (
            <p
              data-testid="review-outcome-byline"
              className="mt-2 text-xs text-themed-dim"
            >
              {byline}
            </p>
          )}

          {/* ── The undo, while it can still win ──────────────────────────
              Rendered ONLY here: an undo is meaningful for exactly the case
              this block already describes — a recorded approval that has not
              gone out yet. Once pressed, the button is replaced by what
              actually happened rather than left sitting there re-armed. */}
          {canUndoLinkApproval &&
            (undoState === "idle" || undoState === "sending" ? (
              <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-2">
                <button
                  type="button"
                  onClick={undoLinkApproval}
                  disabled={undoState === "sending"}
                  data-testid="review-outcome-undo"
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-themed px-3 py-2 text-xs font-medium text-themed transition-colors hover:bg-black/5 dark:hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {undoState === "sending" ? (
                    <RippleLoader
                      variant="inline"
                      hideLabel
                      color="current"
                      label="Undoing approval"
                      size={14}
                    />
                  ) : (
                    <Undo2 className="w-3.5 h-3.5" />
                  )}
                  {undoState === "sending" ? "Undoing…" : "Undo approval"}
                </button>
                {/* The honest limit, next to the control. A premium-rail
                    approve DEBITS the creator's credits and this undo does not
                    give them back — the refund would have to live in
                    `lib/credits`, which does not implement one. Saying "undo"
                    without saying that would promise a restoration that never
                    happens. */}
                <span className="text-xs text-themed-dim">
                  Stops the publish. Credits already spent are not refunded.
                </span>
              </div>
            ) : null)}
          {undoState !== "idle" && undoState !== "sending" && (
            <p
              role="status"
              data-testid="review-outcome-undo-result"
              className="mt-3 text-xs text-themed-muted leading-relaxed"
            >
              {UNDO_RESULT_COPY[undoState]}
            </p>
          )}
        </div>
      )}

      {/* ── The feedback, in the warning tone ──────────────────────────────
          The owner asked for the feedback "in yellow or something". Amber is
          this app's existing warning tone — the same `amber-500/30` border and
          `amber-*` text the self-held "Waiting for approval" banner and the
          publishing-progress panel already use — so this reads as part of the
          system rather than a new colour invented for one screen.

          It is its OWN block, sitting under either outcome, because that is the
          orthogonality the owner asked for made visible: the feedback is not
          part of the denial, it is a note that can accompany EITHER answer. An
          accepted post with a note renders green-then-amber; a denied one
          renders red-then-amber; a denial with nothing written renders red
          alone. */}
      {feedback && (
        <div
          className="rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] p-4"
          data-testid="review-outcome-feedback"
        >
          <div className="flex items-center gap-2 mb-1.5">
            <MessageSquare className="w-4 h-4 text-[var(--color-warning)] shrink-0" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--color-warning)]">
              Reviewer feedback
            </h3>
          </div>
          <p className="text-sm text-themed leading-relaxed whitespace-pre-wrap break-words">
            {feedback}
          </p>
        </div>
      )}

      {/* No feedback on a denial is itself information — without this the
          creator is left wondering whether the note failed to load. */}
      {isDenied && !feedback && (
        <p className="text-xs text-themed-dim italic px-1">
          No feedback was left with this decision.
        </p>
      )}

      {/* ── The way forward ────────────────────────────────────────────────
          Only on a denial. An accepted post is going out; offering to replace
          its video and re-review it would invite the creator to disturb a
          decision that has already been made. */}
      {isDenied && (onReplaceVideo || onResubmit) && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-0.5">
          {onReplaceVideo && (
            <button
              type="button"
              onClick={onReplaceVideo}
              data-testid="review-outcome-replace"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-themed px-3 py-2 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
            >
              <Upload className="w-3.5 h-3.5" />
              Replace video
            </button>
          )}
          {onResubmit && (
            <button
              type="button"
              onClick={onResubmit}
              disabled={isResubmitting || !resubmitGate.allowed}
              title={resubmitGate.allowed ? undefined : resubmitGate.reason}
              data-testid="review-outcome-resubmit"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--color-primary)] px-3 py-2 text-xs font-semibold text-[var(--color-primary-foreground)] transition-colors hover:bg-[var(--color-primary-hover)] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isResubmitting ? (
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Resubmitting"
                  size={14}
                />
              ) : (
                <RotateCcw className="w-3.5 h-3.5" />
              )}
              {isResubmitting ? "Sending…" : "Resubmit for review"}
            </button>
          )}
          {/* The refusal, in words, next to the control it disables. Replaces
              the "what happens next" line rather than sitting under it: while
              the resubmit is blocked, what happens next is not yet true, and
              two sentences competing for the same slot is how a creator ends up
              reading the wrong one. */}
          {resubmitGate.allowed ? (
            <span className="text-xs text-themed-dim">
              {brandOwnsApproval
                ? "Goes back to the brand for a decision."
                : "Goes back to Pending approval. Share the review link again."}
            </span>
          ) : (
            <span
              data-testid="review-outcome-resubmit-blocked"
              className="text-xs text-[var(--color-warning)]"
            >
              {resubmitGate.reason}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
