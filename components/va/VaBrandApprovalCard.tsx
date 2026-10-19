"use client";

/**
 * VaBrandApprovalCard — one held Ultra post in the VA approval queue (Inc 4,
 * plan §3 Phase 1).
 *
 * It USED to be a verbatim fork of components/brand/approvals/ApprovalCard
 * (redesign map §3A #2); both now render the shared `ApprovalCardShell`, so
 * this file is just the VA adapter: the queue-row → shell mapping, the
 * needs-changes vocabulary, and the brand hand-off block below.
 *
 * BRAND-SPONSORED posts (`post.isBrandSponsored`) get the brand affordances —
 * a brand tag, and a "Send to brand" control that copies a shareable signed
 * link + a one-line "here's today's video for {brand}" message and stamps
 * vaSentToBrandAt (showing the per-campaign contact note + a "Sent ✓ /
 * waiting Nh" readout). For an ULTRA creator's OWN / community post there is no
 * brand to hand off to, so the VA simply approves or requests changes.
 *
 * Presentational: the parent (VaApprovalQueue) owns the network calls +
 * optimistic drop. MONEY-FREE — no pay/token fields are rendered.
 */

import { useState } from "react";
import { Check, RefreshCw, Send, Clock } from "lucide-react";
import { Button } from "@/components/ui/Button";
import {
  ApprovalCardShell,
  type ApprovalBusy,
} from "@/components/brand/approvals/ApprovalCard";
import type { VaApprovalQueueRow } from "@/lib/va/approval-queue";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";
import {
  approveSpendsCreditsCopy,
  premiumApproveCreditsForPlatforms,
} from "@/lib/plan/premium-rail";

interface VaBrandApprovalCardProps {
  readonly post: VaApprovalQueueRow;
  /** Record the brand's APPROVE decision. Resolves when the API call settles. */
  readonly onApprove: (postId: string) => Promise<void>;
  /** Send the post back to the editor with an optional note. */
  readonly onNeedsChanges: (postId: string, note: string) => Promise<void>;
  /** Mark the cut sent to the brand (stamps vaSentToBrandAt). */
  readonly onSendToBrand: (postId: string) => Promise<void>;
}

/** Whole hours elapsed since an ISO timestamp (for the "waiting Nh" readout). */
function hoursSince(iso: string): number {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return 0;
  return Math.max(0, Math.floor((Date.now() - then) / 3_600_000));
}

function SendToBrandBlock({
  post,
  brandLabel,
  videoUrl,
  onSendToBrand,
  busy,
  run,
}: {
  readonly post: VaApprovalQueueRow;
  readonly brandLabel: string;
  readonly videoUrl: string | null;
  readonly onSendToBrand: (postId: string) => Promise<void>;
  readonly busy: ApprovalBusy;
  readonly run: (fn: () => Promise<void>) => Promise<void>;
}) {
  const [copied, setCopied] = useState(false);
  const armTimeout = useUnmountSafeTimeout();

  const handleSend = () =>
    run(async () => {
      // Copy a ready-to-paste one-liner + signed link for the brand's chat.
      if (videoUrl && typeof navigator !== "undefined" && navigator.clipboard) {
        const text = `Here's today's video for ${brandLabel}: ${videoUrl}`;
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          armTimeout(() => setCopied(false), 2500);
        } catch {
          // Clipboard denied — the stamp below is what matters.
        }
      }
      await onSendToBrand(post.id);
    });

  const waitingHours = post.vaSentToBrandAt ? hoursSince(post.vaSentToBrandAt) : null;

  return (
    <div className="flex flex-col gap-1.5 border border-[var(--hairline)] bg-[var(--surface-secondary)] px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleSend()}
          isLoading={busy === "extra"}
          disabled={busy !== null}
        >
          <Send className="mr-1.5 h-4 w-4" />
          {copied ? "Copied link!" : "Send to brand"}
        </Button>
        {post.vaSentToBrandAt ? (
          <span className="inline-flex items-center gap-1.5 font-mono text-micro uppercase text-[var(--color-success)]">
            <Check className="h-3.5 w-3.5" />
            Sent
            {waitingHours !== null && waitingHours > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums text-themed-dim">
                <Clock className="h-3 w-3" />
                waiting {waitingHours}h
              </span>
            )}
          </span>
        ) : (
          <span className="text-body-sm text-themed-dim">
            Copies a shareable link + one-liner for the brand&apos;s chat
          </span>
        )}
      </div>
      {post.campaign?.brandContactNote?.trim() && (
        <p className="text-body-sm text-themed-muted">
          Send to: {post.campaign.brandContactNote.trim()}
        </p>
      )}
    </div>
  );
}

export function VaBrandApprovalCard({
  post,
  onApprove,
  onNeedsChanges,
  onSendToBrand,
}: VaBrandApprovalCardProps) {
  const brandLabel = post.campaign?.brandName || post.campaign?.name || "the brand";
  const videoUrl = post.video?.videoUrl ?? null;

  return (
    <ApprovalCardShell
      testIds={{
        card: "va-brand-approval-card",
        video: "va-approval-video",
        note: "va-needs-changes-note",
      }}
      postId={post.id}
      videoUrl={videoUrl}
      creator={post.student.name?.trim() || "Creator"}
      tag={
        post.isBrandSponsored && post.campaign
          ? post.campaign.brandName?.trim() || post.campaign.name
          : null
      }
      scheduledAt={post.scheduledAt}
      platforms={post.platforms}
      caption={post.caption}
      spendNote={
        post.premiumRail
          ? approveSpendsCreditsCopy({
              audience: "reviewer",
              credits: premiumApproveCreditsForPlatforms(post.platforms.map((p) => p.platform), post.facebookCrosspostUnits ?? 0),
            })
          : null
      }
      onApprove={() => onApprove(post.id)}
      reject={{
        label: "Needs changes",
        icon: RefreshCw,
        confirmLabel: "Send back to editor",
        noteLabel: "What does the editor need to change? (optional)",
        notePlaceholder:
          "e.g. Brand wants the logo bigger in the first 3 seconds.",
        onConfirm: (note) => onNeedsChanges(post.id, note),
      }}
      extra={
        post.isBrandSponsored
          ? ({ busy, run }) => (
              <SendToBrandBlock
                post={post}
                brandLabel={brandLabel}
                videoUrl={videoUrl}
                onSendToBrand={onSendToBrand}
                busy={busy}
                run={run}
              />
            )
          : undefined
      }
    />
  );
}
