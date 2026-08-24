"use client";

/**
 * ApprovalCard — one held post in the on-site approval queue (Auto Feedback).
 *
 * Renders the creator, campaign, scheduled time, a VIDEO PREVIEW (signed URL
 * from GET /api/brand/approval), the caption, and the target platforms, plus the
 * Approve / Reject controls. Reject reveals an inline reason input (optional) and
 * confirms. The parent (ApprovalQueue) owns the network calls + optimistic drop;
 * this card is presentational and reports the decision up via callbacks.
 *
 * Design system: surface-card + border-themed, themed text tokens, lucide icons.
 * Dark-mode-correct by construction — no raw white panels, no opacity-on-hex.
 */

import { useState } from "react";
import { format, parseISO } from "date-fns";
import {
  User as UserIcon,
  CalendarClock,
  Check,
  X,
  Film,
} from "lucide-react";
import { PostingPausedNote } from "@/components/PostingPausedGate";
import { Button } from "@/components/ui/Button";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import {
  approvalCreatorName,
  approvalPlatforms,
  type ApprovalQueuePost,
} from "@/lib/approval/queue-types";

interface ApprovalCardProps {
  readonly post: ApprovalQueuePost;
  /** Approve this post. Resolves when the API call settles. */
  readonly onApprove: (postId: string) => Promise<void>;
  /** Reject this post with an optional reason. */
  readonly onReject: (postId: string, reason: string) => Promise<void>;
}

/** Render the brand glyph for a target platform (TikTok / Instagram / YouTube). */
function PlatformGlyph({ platform }: { readonly platform: string }) {
  const cls = "w-4 h-4 text-themed-muted";
  switch (platform.toUpperCase()) {
    case "TIKTOK":
      return <TikTokIcon className={cls} />;
    case "INSTAGRAM":
      return <InstagramIcon className={cls} />;
    case "YOUTUBE":
      return <YouTubeIcon className="w-4 h-4" />;
    default:
      return <span className="text-xs text-themed-dim">{platform}</span>;
  }
}

function safeDate(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return iso;
  }
}

export function ApprovalCard({ post, onApprove, onReject }: ApprovalCardProps) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);

  const creator = approvalCreatorName(post);
  const platforms = approvalPlatforms(post);

  const handleApprove = async () => {
    setBusy("approve");
    try {
      await onApprove(post.id);
    } finally {
      setBusy(null);
    }
  };

  const handleConfirmReject = async () => {
    setBusy("reject");
    try {
      await onReject(post.id, reason.trim());
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid="approval-card"
      className="surface-card border border-themed rounded-2xl p-5 flex flex-col gap-4 sm:flex-row sm:gap-5"
    >
      {/* Video preview (signed URL) */}
      <div className="shrink-0">
        {post.video?.videoUrl ? (
          <video
            src={post.video.videoUrl}
            controls
            preload="metadata"
            playsInline
            data-testid="approval-video"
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
            {creator}
          </span>
          {post.campaign && (
            <span className="inline-flex items-center rounded-md bg-[color-mix(in_srgb,var(--color-primary)_12%,transparent)] text-[var(--color-primary)] px-2 py-0.5 text-xs font-medium">
              {post.campaign.name}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 text-xs text-themed-muted">
            <CalendarClock className="w-3.5 h-3.5 text-themed-dim" />
            {safeDate(post.scheduledAt)}
          </span>
        </div>

        {/* Platforms */}
        {platforms.length > 0 && (
          <div className="flex items-center gap-1.5">
            {platforms.map((p) => (
              <PlatformGlyph key={p} platform={p} />
            ))}
          </div>
        )}

        {/* Caption */}
        <p className="text-sm text-themed leading-relaxed whitespace-pre-wrap break-words line-clamp-4">
          {post.description?.trim() || (
            <span className="text-themed-dim italic">No caption</span>
          )}
        </p>

        {/* Actions */}
        {!rejecting ? (
          <div className="flex flex-col gap-2 mt-auto pt-1">
          <div className="flex items-center gap-2">
            {/* Approve is a PUBLISH action: handleApprovalDecision flips
                PENDING_APPROVAL to SCHEDULED and mints the publish job, and it
                refuses while POSTING_PAUSED is on. Reject is unaffected and
                stays enabled, so a brand can still clear its queue. */}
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
              onClick={() => setRejecting(true)}
              disabled={busy !== null}
            >
              <X className="w-4 h-4 mr-1.5" />
              Reject
            </Button>
          </div>
          <PostingPausedNote className="justify-start text-left" />
          </div>
        ) : (
          <div className="mt-auto pt-1 flex flex-col gap-2">
            <label className="text-xs text-themed-muted" htmlFor={`reason-${post.id}`}>
              Reason for rejection (optional, shared with the creator)
            </label>
            <textarea
              id={`reason-${post.id}`}
              data-testid="reject-reason"
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={1000}
              autoFocus
              placeholder="e.g. Please re-shoot in landscape and add the brand hashtag."
              className="glass-input w-full resize-none rounded-xl px-3 py-2 text-sm"
            />
            <div className="flex items-center gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={handleConfirmReject}
                isLoading={busy === "reject"}
                disabled={busy !== null}
              >
                <X className="w-4 h-4 mr-1.5" />
                Confirm rejection
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setRejecting(false);
                  setReason("");
                }}
                disabled={busy !== null}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
