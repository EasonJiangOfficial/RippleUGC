"use client";

/**
 * The ONE held-post approval card (Ripple V2.1 · Signal · Grid · Klein).
 *
 * `ApprovalCardShell` is the shared card; `ApprovalCard` is the brand
 * Auto-Feedback adapter (this file's original component, signature unchanged)
 * and `components/va/VaBrandApprovalCard` is the VA adapter. Those two were a
 * verbatim fork of each other (redesign map §3A #2) — same 9:16 preview, same
 * identity row, same caption, same approve / send-it-back flow — differing only
 * in DTO shape, button vocabulary, test ids, and the VA's extra send-to-brand
 * block. All four of those are props now, so the card can only ever drift once.
 *
 * V2.1: flat `surface-card` (hairline, radius 0, no shadow); identity in Inter
 * 500 / 13px; every date, @handle and campaign tag in the mono data voice; the
 * campaign chip is the spec's tag (1px current-colour border, 2px radius,
 * transparent fill) rather than a filled blue pill — Klein is spent on action,
 * selection, focus and links, never on a label.
 */

import { useState, type ComponentType, type ReactNode, type SVGProps } from "react";
import { format, parseISO } from "date-fns";
import {
  User as UserIcon,
  CalendarClock,
  Check,
  X,
  Film,
} from "lucide-react";
import { PostingPausedNote } from "@/components/PostingPausedGate";
import { formatHandle } from "@/lib/platform-display";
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
import {
  approveSpendsCreditsCopy,
  premiumApproveCreditsForPlatforms,
} from "@/lib/plan/premium-rail";

/** Render the brand glyph for a target platform (TikTok / Instagram / YouTube). */
export function PlatformGlyph({ platform }: { readonly platform: string }) {
  const cls = "w-4 h-4 text-themed-muted";
  switch (platform.toUpperCase()) {
    case "TIKTOK":
      return <TikTokIcon className={cls} />;
    case "INSTAGRAM":
      return <InstagramIcon className={cls} />;
    case "YOUTUBE":
      return <YouTubeIcon className="w-4 h-4" />;
    default:
      return <span className="font-mono text-micro uppercase text-themed-dim">{platform}</span>;
  }
}

function safeDate(iso: string): string {
  try {
    return format(parseISO(iso), "MMM d, yyyy 'at' h:mm a");
  } catch {
    return iso;
  }
}

export interface ApprovalPlatformTarget {
  readonly platform: string;
  /** Rendered as `@username` beside the glyph. Omit for a glyph-only row. */
  readonly username?: string | null;
}

/** The "send it back" flow — same mechanics, different vocabulary per surface. */
export interface ApprovalRejectConfig {
  /** Opens the note editor, e.g. "Reject" / "Needs changes". */
  readonly label: string;
  readonly icon: ComponentType<SVGProps<SVGSVGElement>>;
  /** Confirms, e.g. "Confirm rejection" / "Send back to editor". */
  readonly confirmLabel: string;
  readonly noteLabel: string;
  readonly notePlaceholder: string;
  readonly onConfirm: (note: string) => Promise<void>;
}

export type ApprovalBusy = "approve" | "reject" | "extra" | null;

export interface ApprovalCardShellProps {
  readonly testIds: { readonly card: string; readonly video: string; readonly note: string };
  /** Stable id for the note field's `htmlFor`. */
  readonly postId: string;
  readonly videoUrl: string | null;
  readonly creator: string;
  /** Campaign / brand label, rendered as a tag. */
  readonly tag?: string | null;
  readonly scheduledAt: string;
  readonly platforms: readonly ApprovalPlatformTarget[];
  readonly caption: string | null;
  readonly onApprove: () => Promise<void>;
  readonly reject: ApprovalRejectConfig;
  /**
   * Extra block between the caption and the decision controls (the VA's
   * send-to-brand affordance). Given the shell's busy state and a `run` that
   * folds an async action into it, so one in-flight action disables them all —
   * exactly as the forked card behaved.
   */
  readonly extra?: (ctx: {
    /** Which action is in flight, if any. `"extra"` is this block's own. */
    readonly busy: ApprovalBusy;
    readonly run: (fn: () => Promise<void>) => Promise<void>;
  }) => ReactNode;
  /** Shown above Approve when this decision spends the creator's credits. */
  readonly spendNote?: string | null;
}

export function ApprovalCardShell({
  testIds,
  postId,
  videoUrl,
  creator,
  tag,
  scheduledAt,
  platforms,
  caption,
  onApprove,
  reject,
  extra,
  spendNote,
}: ApprovalCardShellProps) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<ApprovalBusy>(null);
  const RejectIcon = reject.icon;

  const run = async (kind: NonNullable<ApprovalBusy>, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid={testIds.card}
      /* `border-themed` is redundant with surface-card's own hairline, but the
         brand queue's "no raw white panels" guard asserts BOTH class names —
         keeping it here keeps that guard live at zero visual cost. */
      className="surface-card border-themed flex flex-col gap-4 p-5 sm:flex-row sm:gap-5"
    >
      {/* Video preview (signed URL). The letterbox is the display fill — an
          instrument screen, the same in both themes. */}
      <div className="shrink-0">
        {videoUrl ? (
          <video
            src={videoUrl}
            controls
            preload="metadata"
            playsInline
            data-testid={testIds.video}
            className="aspect-[9/16] w-full border border-[var(--hairline)] bg-[var(--loud)] object-contain sm:w-44"
          />
        ) : (
          <div className="flex aspect-[9/16] w-full flex-col items-center justify-center gap-2 border border-[var(--hairline)] bg-[var(--surface-secondary)] text-themed-dim sm:w-44">
            <Film className="h-6 w-6" />
            <span className="font-mono text-micro uppercase">No preview</span>
          </div>
        )}
      </div>

      {/* Details + actions */}
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <span className="inline-flex items-center gap-1.5 text-body-sm font-medium text-themed">
            <UserIcon className="h-4 w-4 text-themed-dim" />
            {creator}
          </span>
          {tag && (
            <span className="inline-flex items-center rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase text-themed-muted">
              {tag}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 font-mono text-mono-data tabular-nums text-themed-muted">
            <CalendarClock className="h-3.5 w-3.5 text-themed-dim" />
            {safeDate(scheduledAt)}
          </span>
        </div>

        {platforms.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            {platforms.map((p) => (
              <span
                key={`${p.platform}:${p.username ?? ""}`}
                className="inline-flex items-center gap-1.5 font-mono text-mono-data text-themed-muted"
              >
                <PlatformGlyph platform={p.platform} />
                {p.username ? formatHandle(p.username) : null}
              </span>
            ))}
          </div>
        )}

        <p className="line-clamp-4 whitespace-pre-wrap break-words text-body-sm text-themed">
          {caption?.trim() || <span className="italic text-themed-dim">No caption</span>}
        </p>

        {extra?.({ busy, run: (fn) => run("extra", fn) })}

        {spendNote ? (
          <p
            role="status"
            data-testid="approve-spends-credits"
            className="text-body-sm text-themed-muted"
          >
            {spendNote}
          </p>
        ) : null}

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
              onClick={() => void run("approve", onApprove)}
              isLoading={busy === "approve"}
              disabled={busy !== null}
              requiresPosting
            >
              <Check className="mr-1.5 h-4 w-4" />
              Approve
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => setRejecting(true)}
              disabled={busy !== null}
            >
              <RejectIcon className="mr-1.5 h-4 w-4" />
              {reject.label}
            </Button>
          </div>
          <PostingPausedNote className="justify-start text-left" />
          </div>
        ) : (
          <div className="mt-auto flex flex-col gap-2 pt-1">
            <label
              className="font-mono text-micro uppercase text-themed-muted"
              htmlFor={`${testIds.note}-${postId}`}
            >
              {reject.noteLabel}
            </label>
            <textarea
              id={`${testIds.note}-${postId}`}
              data-testid={testIds.note}
              rows={2}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={1000}
              autoFocus
              placeholder={reject.notePlaceholder}
              className="glass-input w-full resize-none px-3 py-2 text-body-sm"
            />
            <div className="flex items-center gap-2">
              <Button
                variant="danger"
                size="sm"
                onClick={() => void run("reject", () => reject.onConfirm(note.trim()))}
                isLoading={busy === "reject"}
                disabled={busy !== null}
              >
                <RejectIcon className="mr-1.5 h-4 w-4" />
                {reject.confirmLabel}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setRejecting(false);
                  setNote("");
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

interface ApprovalCardProps {
  readonly post: ApprovalQueuePost;
  /** Approve this post. Resolves when the API call settles. */
  readonly onApprove: (postId: string) => Promise<void>;
  /** Reject this post with an optional reason. */
  readonly onReject: (postId: string, reason: string) => Promise<void>;
}

/**
 * The brand Auto-Feedback queue's card: one held post, Approve / Reject. The
 * parent (ApprovalQueue) owns the network calls + optimistic drop.
 */
export function ApprovalCard({ post, onApprove, onReject }: ApprovalCardProps) {
  return (
    <ApprovalCardShell
      testIds={{ card: "approval-card", video: "approval-video", note: "reject-reason" }}
      postId={post.id}
      videoUrl={post.video?.videoUrl ?? null}
      creator={approvalCreatorName(post)}
      tag={post.campaign?.name}
      scheduledAt={post.scheduledAt}
      platforms={approvalPlatforms(post).map((platform) => ({ platform }))}
      caption={post.description}
      spendNote={
        post.premiumRail
          ? approveSpendsCreditsCopy({
              audience: "reviewer",
              credits: premiumApproveCreditsForPlatforms(post.targets.map((t) => t.connectedAccount?.platform ?? ""), post.facebookCrosspostUnits ?? 0),
            })
          : null
      }
      onApprove={() => onApprove(post.id)}
      reject={{
        label: "Reject",
        icon: X,
        confirmLabel: "Confirm rejection",
        noteLabel: "Reason for rejection (optional, shared with the creator)",
        notePlaceholder:
          "e.g. Please re-shoot in landscape and add the brand hashtag.",
        onConfirm: (reason) => onReject(post.id, reason),
      }}
    />
  );
}
