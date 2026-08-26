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
 * BRAND-SPONSORED posts (`post.isBrandSponsored`) ALSO get the brand affordances:
 *   - a brand chip;
 *   - a "Send to brand" affordance that copies a shareable signed link + a
 *     one-line "here's today's video for {brand}" message and stamps
 *     vaSentToBrandAt (shows the per-campaign brand-contact note + a
 *     "Sent ✓ / Waiting Nh" chip).
 * For a creator's OWN / community post (no brand) those affordances are
 * hidden — the Ultra tier is Ripple's own creator offer, so the VA simply
 * approves or requests changes without any brand hand-off.
 *
 * Presentational: the parent (VaApprovalQueue) owns the network calls +
 * optimistic drop. MONEY-FREE — no pay/token fields are rendered.
 */

import { useState } from "react";
import { format, parseISO } from "date-fns";
import {
  User as UserIcon,
  CalendarClock,
  Check,
  RefreshCw,
  Film,
  Send,
  Clock,
} from "lucide-react";
import { PostingPausedNote } from "@/components/PostingPausedGate";
import { Button } from "@/components/ui/Button";
import {
  ApprovalCardShell,
  type ApprovalBusy,
} from "@/components/brand/approvals/ApprovalCard";
import type { VaApprovalQueueRow } from "@/lib/va/approval-queue";
import { formatHandle } from "@/lib/platform-display";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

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
    <div
      data-testid="va-brand-approval-card"
      className="surface-card border border-themed rounded-2xl p-5 flex flex-col gap-4 sm:flex-row sm:gap-5"
    >
      {/* Video preview (signed URL) */}
      <div className="shrink-0">
        {videoUrl ? (
          <video
            src={videoUrl}
            controls
            preload="metadata"
            playsInline
            data-testid="va-approval-video"
            className="w-full sm:w-44 aspect-[9/16] rounded-xl bg-black/80 object-contain border border-themed"
          />
        ) : (
          <div className="w-full sm:w-44 aspect-[9/16] rounded-xl surface-secondary border border-themed flex flex-col items-center justify-center gap-2 text-themed-dim">
            <Film className="w-6 h-6" />
            <span className="text-xs">No preview</span>
          </div>
        )}
      </div>

      {/* Details + actions */}
      <div className="flex-1 min-w-0 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-themed">
            <UserIcon className="w-4 h-4 text-themed-dim" />
            {post.student.name?.trim() || "Creator"}
          </span>
          {post.isBrandSponsored && post.campaign && (
            <span className="inline-flex items-center rounded-md bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)] px-2 py-0.5 text-xs font-medium">
              {post.campaign.brandName?.trim() || post.campaign.name}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 text-xs text-themed-muted">
            <CalendarClock className="w-3.5 h-3.5 text-themed-dim" />
            {safeDate(post.scheduledAt)}
          </span>
        </div>

        {/* Platforms + @handles */}
        {post.platforms.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {post.platforms.map((p) => (
              <span
                key={`${p.platform}:${p.username ?? ""}`}
                className="inline-flex items-center gap-1 text-xs text-themed-muted"
              >
                <PlatformGlyph platform={p.platform} />
                {p.username ? `${formatHandle(p.username)}` : null}
              </span>
            ))}
          </div>
        )}

        {/* Caption */}
        <p className="text-sm text-themed leading-relaxed whitespace-pre-wrap break-words line-clamp-4">
          {post.caption?.trim() || (
            <span className="text-themed-dim italic">No caption</span>
          )}
        </p>

        {/* Send-to-brand affordance — brand-sponsored posts only. A
            creator's own / community post has no brand to hand off to, so the
            VA simply approves or requests changes below. */}
        {post.isBrandSponsored && (
          <div className="flex flex-col gap-1.5 rounded-xl surface-secondary border border-themed px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={handleSend}
                isLoading={busy === "send"}
                disabled={busy !== null}
              >
                <Send className="w-4 h-4 mr-1.5" />
                {copied ? "Copied link!" : "Send to brand"}
              </Button>
              {post.vaSentToBrandAt ? (
                <span className="inline-flex items-center gap-1 text-xs text-[var(--color-success)]">
                  <Check className="w-3.5 h-3.5" />
                  Sent
                  {waitingHours !== null && waitingHours > 0 && (
                    <span className="inline-flex items-center gap-1 text-themed-dim">
                      <Clock className="w-3 h-3" />
                      waiting {waitingHours}h
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-xs text-themed-dim">
                  Copies a shareable link + one-liner for the brand's chat
                </span>
              )}
            </div>
            {post.campaign?.brandContactNote?.trim() && (
              <p className="text-xs text-themed-muted">
                Send to: {post.campaign.brandContactNote.trim()}
              </p>
            )}
          </div>
        )}

        {/* Decision controls */}
        {!needsChanges ? (
          <div className="flex flex-col gap-2 mt-auto pt-1">
          <div className="flex items-center gap-2">
            {/* Approve routes through handleApprovalDecision, which mints the
                publish job and refuses while POSTING_PAUSED is on. "Needs
                changes" is an editing action and stays enabled. */}
            <Button
              variant="primary"
              size="sm"
              onClick={handleApprove}
              isLoading={busy === "approve"}
              disabled={busy !== null}
              requiresPosting
            >
              <Check className="w-4 h-4 mr-1.5" />
              Approve
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setNeedsChanges(true)}
              disabled={busy !== null}
            >
              <RefreshCw className="w-4 h-4 mr-1.5" />
              Needs changes
            </Button>
          </div>
          <PostingPausedNote className="justify-start text-left" />
          </div>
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
              credits: premiumApproveCredits(post.platforms.length),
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
