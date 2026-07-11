"use client";

/**
 * BrandFeedbackCard — the creator-facing rejection feedback on the post
 * detail page (Auto Feedback).
 *
 * Renders ONLY when the post is REJECTED. Shows the brand's reason
 * (ScheduledPost.rejectionReason — written atomically by the decision
 * dispatcher from every reject surface: Discord modal, Slack modal, on-site
 * queue) or an explicit "No reason provided", plus who/when decided when an
 * ApprovalRecord captured it (webhook + messaging-connected decisions do;
 * a pure on-site reject with no messaging integration has no record).
 *
 * Design system: keeps the existing red feedback treatment of the post page
 * (red-tinted bordered panel, XCircle), dark-mode-correct token usage.
 */

import { format, parseISO } from "date-fns";
import { XCircle } from "lucide-react";

export interface BrandFeedbackDecision {
  readonly status: string;
  readonly decidedByName: string | null;
  readonly decidedAt: string | null;
}

export interface BrandFeedbackCardProps {
  /** The post's PostStatus — the card renders only for "REJECTED". */
  readonly status: string;
  /** The brand's reject reason (null ⇒ "No reason provided"). */
  readonly rejectionReason: string | null;
  /** Latest decided ApprovalRecord (who/when), when available. */
  readonly decision?: BrandFeedbackDecision | null;
  /**
   * True only for a genuine brand-sponsored post. Drives the heading: a
   * brand-sponsored post shows "Brand feedback"; an Ultra creator's own /
   * community post was reviewed by the Ripple team (the VA), so it shows
   * "Ripple team feedback". Fail-closed: defaults to false (Ripple team copy)
   * when omitted/stale, matching isBrandSponsoredCampaign's fail-closed
   * convention (lib/posts/warmup-gate.ts) — a missing flag must never imply
   * an unverified brand relationship.
   */
  readonly isBrandSponsored?: boolean;
}

function safeDate(iso: string): string | null {
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return null;
  }
}

export function BrandFeedbackCard({
  status,
  rejectionReason,
  decision,
  isBrandSponsored = false,
}: BrandFeedbackCardProps) {
  if (status !== "REJECTED") return null;

  const heading = isBrandSponsored ? "Brand feedback" : "Ripple team feedback";

  // Who/when only when the latest decision actually IS the rejection —
  // a stale APPROVED record from an earlier cycle must not be attributed.
  const rejectedDecision =
    decision && decision.status === "REJECTED" ? decision : null;
  const decidedAt = rejectedDecision?.decidedAt
    ? safeDate(rejectedDecision.decidedAt)
    : null;
  const byline = rejectedDecision?.decidedByName
    ? `Rejected by ${rejectedDecision.decidedByName}${decidedAt ? ` · ${decidedAt}` : ""}`
    : decidedAt
      ? `Rejected ${decidedAt}`
      : null;

  return (
    <div
      data-testid="brand-feedback-card"
      className="rounded-xl border border-red-500/30 bg-red-500/10 p-4"
    >
      <div className="flex items-center gap-2 mb-1.5">
        <XCircle className="w-4 h-4 text-red-400" />
        <h3 className="text-sm font-semibold text-red-400">{heading}</h3>
      </div>
      {rejectionReason ? (
        <p className="text-sm text-red-300 leading-relaxed whitespace-pre-wrap break-words">
          {rejectionReason}
        </p>
      ) : (
        <p className="text-sm text-red-300/80 italic leading-relaxed">
          No reason provided
        </p>
      )}
      {byline && (
        <p data-testid="brand-feedback-byline" className="mt-2 text-xs text-red-300/70">
          {byline}
        </p>
      )}
    </div>
  );
}
