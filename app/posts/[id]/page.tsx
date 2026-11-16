"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { SnapchatIcon } from "@/components/ui/PlatformIcon";
import { useParams, useRouter } from "next/navigation";
import { takeAttachParam } from "@/lib/posts/attach-param";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { useToast } from "@/lib/toast-context";
import { notifyCreditsChanged } from "@/components/credits/credits-changed";
import { summarizePostLogMessage } from "@/lib/posts/failure-summary";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { motion } from "framer-motion";
import { UnlinkButton } from "@/components/campaigns/UnlinkButton";
import { PostCommentThread } from "@/components/posts/PostCommentThread";
import { PostTranscriptCard } from "@/components/posts/PostTranscriptCard";
import { PendingApprovalNotice } from "@/components/posts/PendingApprovalNotice";
import { ReviewOutcomePanel } from "@/components/posts/ReviewOutcomePanel";
import { SendClipsToEditorButton } from "@/components/posts/SendClipsToEditorButton";
import { hasFinalVideo } from "@/components/posts/RawClipsArea";
import { PostEditorContact } from "@/components/editing/AssignedEditorContact";
import { EditorDeliveryCard } from "@/components/posts/EditorDeliveryCard";
import { AccountReconnectBanner } from "@/components/posts/AccountReconnectBanner";
import { isReconnectNoticeMootForPostStatus } from "@/lib/posts/session-invalidated";
import { ViewsOverTimeChart, type ViewHistorySeriesInput } from "@/components/posts/ViewsOverTimeChart";
import { format } from "date-fns";
import { timeAgo } from "@/lib/relative-time";
import { BOOSTED_MIN_LEAD_MINUTES, boostedFreezeLockReason, HELD_BOOSTED_MIN_LEAD_MINUTES } from "@/lib/scheduling/lead-time";
import { isSwelloEditUnconfirmed, SWELLO_EDIT_LOCKED, SWELLO_EDIT_UNCONFIRMED } from "@/lib/swello/edit-response";
import { getPlatformPostUrl, formatHandle } from "@/lib/platform-display";
import { ProviderScheduleTimes } from "@/components/posts/ProviderScheduleTimes";
import { boostedSaveNotice, heldApproval, swelloSubmissionLabel, WaitingForApprovalChip } from "@/components/posts/SwelloSubmissionStatus";
import type { SwelloSubmissionState } from "@/lib/swello/target-schedule";
import { formatViewCount, formatCompactCount } from "@/lib/format-views";
import {
  isTargetlessIncomplete,
  targetlessIncompleteReason,
  targetlessIncompletePillClasses,
  TARGETLESS_INCOMPLETE_LABEL,
} from "@/lib/posts/targetless-status";
import {
  ArrowLeft,
  Eye,
  Heart,
  MessageCircle,
  DollarSign,
  Clock,
  CalendarDays,
  Upload,
  Link2,
  ExternalLink,
  Video,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Instagram,
  Youtube,
  Facebook,
  FileText,
  Trash2,
  Pencil,
  Save,
  X,
  TrendingUp,
  Bookmark,
  Share2,
  Timer,
  RefreshCw,
} from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────────────────

interface TargetMetrics {
  readonly viewCount: number;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly mediaUrl: string | null;
  /** Canonical post URL captured at sync time (PlatformPost.permalinkUrl).
   *  Preferred over URL construction — see lib/platform-display (B3).
   *  Optional so older cached payloads still typecheck. */
  readonly permalinkUrl?: string | null;
}

interface PostTarget {
  readonly submissionStatus?: SwelloSubmissionState | null;
  readonly confirmationWarningCodes?: string[] | null;
  readonly confirmationAction?: { operationId: string; expectedVersion: number } | null;
  readonly id: string;
  readonly remoteScheduledFor?: string | null;
  readonly providerStatus?: string | null;
  readonly providerPermalink?: string | null;
  /** Snapchat (Boosted): Ripple's settlement sentence and whether its share is back. */
  readonly providerNote?: string | null;
  readonly shareRefunded?: boolean;
  readonly platformPostId: string | null;
  readonly status: string;
  readonly publishedAt: string | null;
  // NOTE: no `viewCount`. `PostTarget.viewCount` is write-dead since PR #1553
  // deleted its only writer; views come from the linked PlatformPost via
  // `metrics.viewCount` and nowhere else.
  /** Facebook cross-post figures (GET /api/posts/[id]); counted in totalViews. */
  readonly facebookAnalytics?: {
    readonly likeCount: number | null;
    readonly commentCount: number | null;
  } | null;
  readonly linkId?: string;
  readonly unifiedVideoId?: string;
  /** When a FAILED target has a cap auto-retry scheduled (TikTok daily-limit),
   *  this is the next attempt time — the UI shows "Auto-retry scheduled" and
   *  hides the manual Retry button (manual retries inside the window re-fail). */
  readonly autoRetryAt?: string | null;
  readonly connectedAccount: {
    readonly platform: string;
    readonly username: string;
  };
  readonly metrics: TargetMetrics | null;
}

interface PostLog {
  readonly id: string;
  readonly level: string;
  readonly message: string;
  readonly createdAt: string;
}

interface EngagementSession {
  readonly id: string;
  readonly platform: string;
  readonly sessionType: string;
  readonly status: string;
  readonly recordingUrl: string;
  readonly connectedAccount: {
    readonly username: string;
    readonly platform: string;
  };
}

interface MediaInsights {
  readonly reach: number | null;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly saved: number | null;
  readonly shares: number | null;
  readonly totalInteractions: number | null;
  readonly avgWatchTimeMs: number | null;
}

interface PostData {
  readonly publishTransport?: string | null;
  /** Held Boosted post at Swello only: when approval stops being possible, and whether it already did. */
  readonly approvalDeadline?: string | null;
  readonly approvalTooLate?: boolean;
  readonly approvalReady?: boolean;
  readonly creatorRequireApproval?: boolean | null;
  readonly id: string;
  readonly description: string | null;
  readonly script: string | null;
  readonly hashtags: string | null;
  readonly firstComment: string | null;
  readonly status: string;
  readonly rejectionReason: string | null;
  /**
   * Reviewer feedback, ORTHOGONAL to the decision (ScheduledPost.reviewFeedback,
   * returned via the GET's `...post` spread). Present on an APPROVAL too, which
   * `rejectionReason` structurally cannot be.
   */
  readonly reviewFeedback?: string | null;
  /**
   * Decision PROVENANCE. Consumed ONLY through
   * `lib/review-link/decision-record.ts` — these are what keep the "Accepted"
   * tag a recorded fact instead of a guess from `status` (#1173).
   */
  readonly reviewDecidedVia?: string | null;
  readonly reviewDecidedAt?: string | null;
  /**
   * WHICH video that decision was about (`ScheduledPost.reviewDecidedVideoId`).
   * Read ONLY through `lib/review-link/resubmit-gate.ts` — the same predicate
   * `PATCH /api/posts/[id]` enforces, so the disabled button and the 409 can
   * never disagree.
   */
  readonly reviewDecidedVideoId?: string | null;
  /** Raw column, alongside the joined `video` below; either may be present. */
  readonly videoId?: string | null;
  /** Latest decided ApprovalRecord (who/when) — owner-only, from the GET. */
  readonly approvalDecision?: {
    readonly status: string;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
  } | null;
  readonly scheduledAt: string;
  /** The row's RESOLVED rail. GET /api/posts/[id] uses `include:`, so the
   *  column already rides the wire. Drives the boosted change freeze below. */
  readonly premiumRail?: boolean;
  readonly createdAt: string;
  readonly video: {
    readonly id: string;
    readonly filename: string;
    readonly storagePath: string;
    readonly mimeType: string;
    readonly sizeBytes: string;
  } | null;
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
    readonly paymentPerVideo: number | null;
    readonly viewBonuses: { views: number; bonus: number }[] | null;
    /**
     * Does a BRAND own approval on this post's campaign? Returned by
     * GET /api/posts/[id]. Read only to keep the resubmit copy honest about who
     * releases the post next, and to decide whether `creatorRequireApproval`
     * rides along on the re-queue — never to grant anything. Optional so older
     * cached payloads still typecheck.
     */
    readonly brandId?: string | null;
  } | null;
  /**
   * True only for a genuine brand-sponsored post. Drives the rejection-feedback
   * card heading ("Brand feedback" vs "Ripple team feedback"). Optional so
   * older cached payloads still typecheck — the card defaults to the brand copy.
   */
  readonly isBrandSponsored?: boolean;
  readonly targets: readonly PostTarget[];
  readonly logs: readonly PostLog[];
  readonly engagementSessions?: readonly EngagementSession[];
  readonly totalViews: number;
  readonly revenue: {
    readonly base: number;
    readonly bonus: number;
    // Per-video CPM component — folded into total; optional so older cached
    // payloads (pre-CPM) still typecheck.
    readonly cpm?: number;
    readonly total: number;
  } | null;
  readonly videoUrl: string | null;
  /**
   * The editor's DELIVERED cut (`ScheduledPost.editedVideoId`) and its URL.
   * GET /api/posts/[id] already returns both; this page just never read them,
   * which is why `lib/posts/editor-hold.ts` told creators to "Open the post and
   * press 'Use this video'" on a page that had no such button.
   */
  readonly editedVideo?: { readonly id: string; readonly filename: string } | null;
  readonly editedVideoUrl?: string | null;
  // ASR transcript of the post's own video (POST /api/posts/[id]/
  // transcribe). Optional so synced-fallback payloads (which omit the
  // ScheduledPost columns) still typecheck.
  readonly transcript?: string | null;
  readonly transcribedAt?: string | null;
  /**
   * Task #129 — fields lib/posts/targetless-status.ts's mid-pipeline
   * exception needs (a live campaign, an Ultra script-drop, a written
   * script, a linked reference video, or a creativePhase moved off
   * NOT_STARTED). GET /api/posts/[id] already ships these as raw
   * ScheduledPost columns; optional so older cached payloads still typecheck.
   */
  readonly campaignId?: string | null;
  readonly creativePhase?: string;
  /** The named editor job's clocks (lib/posts/editor-hold.ts). The column is
   *  only a label; these say whether the clips are with an editor. */
  readonly editClaimDueAt?: string | null;
  readonly editDeliveryDueAt?: string | null;
  readonly editorState?: string;
  /** GET /api/posts/[id]: a paid pool request is AVAILABLE or CLAIMED. */
  readonly openPaidEditRequest?: boolean;
  readonly ultraScriptDroppedAt?: string | null;
  readonly referenceVideoId?: string | null;
}

// ─── Icons ──────────────────────────────────────────────────────────────────

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  const p = platform.toLowerCase();
  if (p === "instagram") {
    return <Instagram className={className} />;
  }
  if (p === "youtube") {
    return <Youtube className={className} />;
  }
  // Facebook has no bucket here before this fix, so it silently fell through
  // to the TikTok glyph below — icon showed TikTok while the adjacent label
  // (derived from the same target.connectedAccount.platform) correctly read
  // "Facebook". Mirrors components/posts/PlannerSlideout.tsx's PlatformGlyph.
  if (p === "facebook") {
    return <Facebook className={className} />;
  }
  if (p === "snapchat") return <SnapchatIcon className={className} />;
  return <TikTokIcon className={className} />;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Terminal target states that count as "complete" on the progress bar. */
const PROGRESS_DONE_TARGET_STATUSES: ReadonlySet<string> = new Set([
  "PUBLISHED",
  "FAILED",
  "CANCELLED",
]);

/**
 * Terminal post-level statuses — the authoritative stop signal for polling.
 *
 * Polling stops once the *post* reaches one of these, never on the targets:
 *  - On the publish path the worker can intentionally finalize the post
 *    (FAILED / PARTIALLY_PUBLISHED) while deliberately leaving an already
 *    in-flight target stuck in PUBLISHING for manual retry-target recovery —
 *    so a "drain until every target is terminal" rule would poll forever.
 *  - The post status is the single source of truth for whether a post is done.
 */
const TERMINAL_POST_STATUSES: ReadonlySet<string> = new Set([
  "PUBLISHED",
  "PARTIALLY_PUBLISHED",
  "FAILED",
  "CANCELLED",
  "REJECTED",
]);

/** Fast cadence while actively publishing — progress should feel live. */
const PUBLISH_POLL_INTERVAL_MS = 2_500;
/** Slow cadence while merely waiting to publish (SCHEDULED). */
const WAITING_POLL_INTERVAL_MS = 15_000;

function fmtNumber(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

function fmtMoney(n: number): string {
  return `$${n.toFixed(2)}`;
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000).toFixed(1)} KB`;
}

/**
 * The creator-facing name for a `PostStatus`.
 *
 * ⛳ THE BADGES USED TO PRINT THE PRISMA ENUM. This page is where the failure
 * e-mail sends a creator ("Post partially published … Open it to retry"), so
 * `PARTIALLY_PUBLISHED` in SCREAMING_SNAKE_CASE was the first thing they read
 * after being told something went wrong — while the bell, the e-mail and the
 * planner all spell the same state in words.
 *
 * `PUBLISHING` reads as "Finalizing" for the same reason it does in the
 * planner (components/posts/PlannerSlideout.tsx): a platform processes the
 * upload server-side, TikTok for several minutes, so the target is not stuck.
 * An unknown value falls back to the humanised enum rather than to nothing —
 * a new status must never render an empty badge.
 */
const POST_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING_APPROVAL: "Awaiting approval",
  SCHEDULED: "Scheduled",
  PUBLISHING: "Finalizing",
  PUBLISHED: "Published",
  PARTIALLY_PUBLISHED: "Partly published",
  FAILED: "Failed",
  CANCELLED: "Cancelled",
  REJECTED: "Rejected",
};

function postStatusLabel(status: string): string {
  return (
    POST_STATUS_LABELS[status] ??
    status.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase())
  );
}

function getStatusBadgeVariant(status: string) {
  switch (status) {
    case "PUBLISHED": return "success" as const;
    case "FAILED": return "error" as const;
    case "REJECTED": return "error" as const;
    case "SCHEDULED": return "default" as const;
    case "PUBLISHING": return "warning" as const;
    default: return "glass" as const;
  }
}

function getLogIcon(level: string) {
  switch (level) {
    case "ERROR": return <XCircle className="w-4 h-4 text-[var(--color-danger)] shrink-0" />;
    case "WARN": return <AlertTriangle className="w-4 h-4 text-[var(--color-warning)] shrink-0" />;
    default: return <CheckCircle2 className="w-4 h-4 text-[var(--color-success)] shrink-0" />;
  }
}

// ─── Instagram Insights Section ─────────────────────────────────────────────

interface InstagramInsightsSectionProps {
  readonly postId: string;
  readonly hasReel: boolean;
}

function InstagramInsightsSection({ postId, hasReel }: InstagramInsightsSectionProps) {
  const [insights, setInsights] = useState<MediaInsights | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setErrorMessage(null);

    fetch(`/api/posts/${postId}/insights`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as
          | { insights: MediaInsights | null; error?: string }
          | null;
        if (cancelled) return;
        if (!res.ok) {
          setErrorMessage(data?.error ?? "Could not load Instagram insights.");
          setInsights(null);
          return;
        }
        setInsights(data?.insights ?? null);
      })
      .catch(() => {
        if (cancelled) return;
        setErrorMessage("Could not load Instagram insights.");
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [postId]);

  const engagementRate = (() => {
    if (!insights) return null;
    const interactions = insights.totalInteractions;
    const reach = insights.reach;
    if (interactions === null || reach === null || reach === 0) return null;
    return (interactions / reach) * 100;
  })();

  const fmt = (n: number | null): string => {
    if (n === null) return "-";
    if (n < 1_000) return n.toLocaleString();
    // Carry rule + B tier: formatCompactCount (lib/format-views.ts).
    return formatCompactCount(n);
  };

  return (
    <Card className="p-5">
      <div className="flex items-center gap-2 mb-4">
        <Instagram className="w-4 h-4 text-[var(--link)]" />
        <h3 className="text-sm font-semibold text-themed">Instagram Insights</h3>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <RippleLoader variant="inline" />
        </div>
      ) : errorMessage ? (
        <div className="py-6 text-center">
          <AlertTriangle className="w-5 h-5 text-[var(--color-warning)] mx-auto mb-2" />
          <p className="text-sm text-themed-muted">{errorMessage}</p>
        </div>
      ) : insights === null ? (
        <div className="py-6 text-center">
          <Clock className="w-5 h-5 text-themed-dim mx-auto mb-2" />
          <p className="text-sm text-themed-muted">
            Insights are populating. Check back in a few minutes after publishing.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <InsightStat icon={<Eye className="w-4 h-4" />} label="Reach" value={fmt(insights.reach)} />
          <InsightStat icon={<TrendingUp className="w-4 h-4" />} label="Views" value={fmt(insights.views)} />
          <InsightStat icon={<Heart className="w-4 h-4" />} label="Likes" value={fmt(insights.likes)} />
          <InsightStat icon={<MessageCircle className="w-4 h-4" />} label="Comments" value={fmt(insights.comments)} />
          <InsightStat icon={<Bookmark className="w-4 h-4" />} label="Saves" value={fmt(insights.saved)} />
          <InsightStat icon={<Share2 className="w-4 h-4" />} label="Shares" value={fmt(insights.shares)} />
          <InsightStat
            icon={<TrendingUp className="w-4 h-4" />}
            label="Engagement"
            value={engagementRate !== null ? `${engagementRate.toFixed(1)}%` : "-"}
          />
          {hasReel && (
            <InsightStat
              icon={<Timer className="w-4 h-4" />}
              label="Avg Watch"
              value={
                insights.avgWatchTimeMs !== null
                  ? `${(insights.avgWatchTimeMs / 1000).toFixed(1)}s`
                  : "-"
              }
            />
          )}
        </div>
      )}
    </Card>
  );
}

function InsightStat({
  icon,
  label,
  value,
}: {
  readonly icon: React.ReactNode;
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="surface-secondary border border-themed rounded-xl p-3">
      <div className="flex items-center gap-1.5 text-themed-dim mb-1">
        {icon}
        <span className="text-[10px] font-medium uppercase tracking-wider">{label}</span>
      </div>
      <p className="text-lg font-semibold text-themed tabular-nums">{value}</p>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function PostDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();

  const [post, setPost] = useState<PostData | null>(null);
  const [retryingTargetId, setRetryingTargetId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [viewHistory, setViewHistory] = useState<ViewHistorySeriesInput[]>([]);
  const [viewHistoryLoading, setViewHistoryLoading] = useState(true);

  // Video replacement state
  const [showReplace, setShowReplace] = useState(false);
  const [replaceMode, setReplaceMode] = useState<"upload" | "drive">("upload");
  const [driveUrl, setDriveUrl] = useState("");
  const [isReplacing, setIsReplacing] = useState(false);
  /** In-flight guard for "Resubmit for review" on a denied post. */
  const [isResubmitting, setIsResubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Reschedule state
  const [showReschedule, setShowReschedule] = useState(false);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [isRescheduling, setIsRescheduling] = useState(false);
  const [reschedulePending, setReschedulePending] = useState(false);

  // Delete state
  const [isDeleting, setIsDeleting] = useState(false);
  const deletedRef = useRef(false);

  // In-flight video replace, so it can actually be cancelled: aborting tears
  // down every part XHR and fires AbortMultipartUpload (abandoned multipart
  // parts are billed by S3 until aborted).
  const uploadAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => uploadAbortRef.current?.abort();
  }, []);

  // Publishing-progress polling state
  const publishToastShownRef = useRef(false);
  // Monotonic request counter — guards against out-of-order poll responses
  // overwriting fresher state with a stale (e.g. still-"PUBLISHING") payload.
  const fetchSeqRef = useRef(0);
  // Mirrors whether a post is currently loaded, readable inside fetchPost
  // without adding `post` to its dependency list (which would churn polling).
  const hasPostRef = useRef(false);

  // Inline edit state
  const [isEditingCaption, setIsEditingCaption] = useState(false);
  const [editCaption, setEditCaption] = useState("");
  const [editHashtags, setEditHashtags] = useState("");
  const [isSavingCaption, setIsSavingCaption] = useState(false);
  const confirmationPostIdRef = useRef(id);
  confirmationPostIdRef.current = id;

  const fetchPost = useCallback(async () => {
    if (!id || deletedRef.current) return;
    const seq = ++fetchSeqRef.current;
    // True once a newer request (or a delete) has superseded this one — used to
    // suppress stale success *and* error side effects (toast, redirect).
    const isStale = () => seq !== fetchSeqRef.current || deletedRef.current;
    try {
      const res = await fetch(`/api/posts/${id}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        // Don't act on a response a newer poll/delete already superseded.
        if (isStale()) return;
        // Only the post genuinely no longer existing should bounce the user
        // away. Transient failures (5xx, 429, auth blips) during a publish
        // poll must NOT redirect — keep the current view; the next poll retries.
        if (res.status === 404) {
          console.error("[PostDetail] post not found:", res.status, body);
          toast.error(body.error ?? "Post not found");
          router.push("/posts/create");
        } else {
          console.error("[PostDetail] transient API error:", res.status, body);
        }
        return;
      }
      const data = await res.json();
      // Ignore a slow response that a newer poll has already superseded.
      if (isStale()) return;
      setPost(data);
      hasPostRef.current = true;
    } catch (err) {
      // Network error — keep current state; a poll loop will retry on its next
      // tick. Only surface a toast when there's nothing on screen yet.
      if (isStale()) return;
      console.error("[PostDetail] fetch error:", err);
      if (!hasPostRef.current) toast.error("Failed to load post");
    } finally {
      if (seq === fetchSeqRef.current) setIsLoading(false);
    }
  }, [id, router, toast]);

  useEffect(() => {
    fetchPost();
  }, [fetchPost]);

  // One-shot view-history fetch (not part of the publish-status poll loop
  // above — history accrues on the sync cadence, not the publish cadence).
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    fetch(`/api/posts/${id}/view-history`)
      .then((res) => (res.ok ? res.json() : { series: [] }))
      .then((data) => {
        if (cancelled) return;
        setViewHistory(Array.isArray(data.series) ? data.series : []);
      })
      .catch(() => {
        // Non-fatal — the chart just shows its empty state.
      })
      .finally(() => {
        if (!cancelled) setViewHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Which polling cadence (if any) the current post status calls for.
  // Stop polling once the *post* reaches a terminal status (see
  // TERMINAL_POST_STATUSES — the post is the authoritative done signal).
  //   - PUBLISHING  → fast cadence so the progress bar advances live
  //   - SCHEDULED / PENDING_APPROVAL → slow cadence; just waiting for someone
  //     else to act (the worker, or a reviewer), so a heavy 2.5s poll would be
  //     wasteful
  //   - terminal post status → no polling
  //
  // PENDING_APPROVAL added 2026-07-31. This page has no SSE — polling IS its
  // live-update mechanism — and a post AWAITING REVIEW was in neither arm, so
  // it polled at no cadence at all: when a reviewer denied the video the page
  // simply never noticed, which is the detail-page half of the owner's "it
  // updated but not instantly when the reviewer denied it". REJECTED stays
  // terminal (above) and correctly stops the loop once the verdict lands —
  // nothing further arrives on a denied post without the creator acting.
  const pollIntervalMs: number | null =
    !post || TERMINAL_POST_STATUSES.has(post.status)
      ? null
      : post.status === "PUBLISHING"
        ? PUBLISH_POLL_INTERVAL_MS
        : post.status === "SCHEDULED" || post.status === "PENDING_APPROVAL"
          ? WAITING_POLL_INTERVAL_MS
          : null;

  // Live publish-progress polling.
  //
  // While a post is publishing (or waiting to publish), poll the post's
  // PostTarget statuses + logs so the progress bar advances continuously
  // without a page refresh. Polling stops as soon as the post reaches a
  // terminal status.
  //
  // Uses a self-scheduling timeout (not setInterval): each poll fully resolves
  // before the next is scheduled, so a slow GET can never pile up overlapping
  // requests or starve the sequence guard.
  useEffect(() => {
    if (pollIntervalMs === null) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      await fetchPost();
      if (cancelled) return;
      timer = setTimeout(tick, pollIntervalMs);
    };

    timer = setTimeout(tick, pollIntervalMs);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [pollIntervalMs, fetchPost]);

  // One-time toast when the page first observes a publish in progress.
  useEffect(() => {
    if (post?.status === "PUBLISHING" && !publishToastShownRef.current) {
      publishToastShownRef.current = true;
      toast.info(
        "Publishing in progress, feel free to click off and come back later",
      );
    }
  }, [post?.status, toast]);

  const canEdit = post?.status === "SCHEDULED";
  // Retry one failed platform target via the same endpoint the planner
  // slideout uses; the route atomically re-claims FAILED targets so a
  // double-click or concurrent worker run can never double-post.
  const handleRetryTarget = useCallback(
    async (targetId: string) => {
      if (!post) return;
      setRetryingTargetId(targetId);
      try {
        const res = await fetch(`/api/posts/${post.id}/retry-target`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetId }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? "Retry failed");
        }
        // Enqueued to the worker (202), not published inline — the target moves
        // to PUBLISHING and settles in the background; the refetch below shows
        // the PUBLISHING state.
        toast.success("Posting… we'll update the status here shortly.");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Retry failed");
      } finally {
        // Refresh BEFORE re-enabling the button: until the refetch lands the
        // row still says FAILED, and a quick second click would hit the
        // endpoint with an already-published target.
        await fetchPost().catch(() => {});
        setRetryingTargetId(null);
      }
    },
    [post, toast, fetchPost],
  );

  // A HELD Boosted post is already at Swello and stays held through a new time
  // (spec §2.4), so it can be rescheduled.
  const canReschedule = post?.status === "FAILED" || canEdit || (post ? heldApproval(post) !== null : false);
  // The server's floor: 3 hours on Boosted, 4 when held (approval closes 3h before it goes out).
  const rescheduleLeadMinutes = !post?.premiumRail ? 0 : post.status === "PENDING_APPROVAL" ? HELD_BOOSTED_MIN_LEAD_MINUTES : BOOSTED_MIN_LEAD_MINUTES;
  // ─── Replacing the VIDEO is broader than editing the post ─────────────────
  // Owner 2026-07-30 ("on this page you should be able to resubmit for feedback
  // and reupload your video"): a denied post must be re-uploadable — replacing
  // the video IS the response to a denial. `canEdit` cannot just be widened; it
  // also gates rescheduling, the caption editor and the settings forms, none of
  // which a REJECTED post should expose. Same predicate, same reasoning, as the
  // planner slide-out.
  //
  // PATCH /api/posts/[id] already accepts a videoId change on a REJECTED row
  // (`editableStatuses` has always included it) and rotates the review link via
  // `syncReviewLinkForPost`. Nothing new is permitted server-side.
  const canReplaceVideo = canEdit || post?.status === "REJECTED";

  // ─── ?attach=video (the MCP get_upload_link tool) ─────────────────────────
  // Open the existing replace panel on File Upload and focus its picker, then
  // drop the param so a refresh does not reopen it. No new upload path: the
  // picker below runs handleFileUpload as it always has.
  // Keyed by post id, so a client-side move to ANOTHER post's ?attach=video
  // is handled too, while a re-render of the same post never reopens it.
  const attachHandledRef = useRef<string | null>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const [focusPicker, setFocusPicker] = useState(false);
  // Scrolled once the panel's open animation ends: measured mid-animation, the
  // panel is still near zero height and "center" lands it off-screen.
  const scrollToPickerRef = useRef(false);
  useEffect(() => {
    const attach = takeAttachParam(window.location.search, post?.id, id, attachHandledRef.current);
    if (!attach.handle) return;
    attachHandledRef.current = id;
    const { rest } = attach;
    router.replace(`/posts/${id}${rest ? `?${rest}` : ""}`, { scroll: false });
    if (!canReplaceVideo) {
      toast.error("This post's video can no longer be changed.");
      return;
    }
    setReplaceMode("upload");
    setShowReplace(true);
    setFocusPicker(true);
  }, [post, canReplaceVideo, id, router, toast]);
  useEffect(() => {
    const picker = filePickerRef.current;
    if (!focusPicker || !showReplace || !picker) return;
    setFocusPicker(false);
    scrollToPickerRef.current = true;
    picker.focus({ preventScroll: true });
    // Fallback when the panel was already open (no open animation to wait for).
    // No cleanup on purpose: setFocusPicker(false) re-runs this effect, and
    // clearing here would always cancel it. The ref makes a late fire a no-op.
    setTimeout(() => {
      if (!scrollToPickerRef.current) return;
      scrollToPickerRef.current = false;
      picker.closest("label")?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 600);
  }, [focusPicker, showReplace, replaceMode]);

  // ─── Resubmit a DENIED post for review ────────────────────────────────────
  //
  // The post detail page's copy of the planner slide-out's control, calling the
  // SAME endpoint with the SAME body — see `handleResubmitForReview` there for
  // the full reasoning. The short version:
  //
  //   * `resubmitForReview: true` is now the ONLY way out of REJECTED —
  //     `USER_TRANSITIONS.REJECTED` is `[]`, so a plain `{ status: "SCHEDULED" }`
  //     can no longer launder a denied post onto the schedule (owner
  //     2026-07-31: "if a reviewer denied it, it shouldnt be allowed to be
  //     scheduled").
  //   * The ROUTE owns all three rules — refuse unless the video changed, land
  //     at PENDING_APPROVAL unconditionally, and persist the exit column
  //     (`creatorRequireApproval: true`) itself whenever no brand owns the gate.
  //     The client no longer decides any of them, which is what stops the two
  //     copies of this control from drifting apart.
  const handleResubmitForReview = useCallback(async () => {
    if (!post || isResubmitting) return;
    setIsResubmitting(true);
    try {
      const brandGated = !!post.campaign?.brandId;
      const res = await fetch(`/api/posts/${post.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resubmitForReview: true }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to resubmit");
      }
      toast.success(
        brandGated
          ? "Sent back to the brand for review."
          : "Sent back for review, share the review link again.",
      );
      // Re-read rather than trusting the echo: whether the row landed at
      // PENDING_APPROVAL or SCHEDULED is the GATE's decision.
      await fetchPost().catch(() => {});
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to resubmit");
    } finally {
      setIsResubmitting(false);
    }
  }, [post, isResubmitting, toast, fetchPost]);

  // ─── Video replacement via file upload ──────────────────────────────────

  const handleFileUpload = async (file: File) => {
    setIsReplacing(true);
    setUploadProgress(0);
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    try {
      // Step 1+2: presign/multipart + upload, via the shared uploader. Large
      // files go out as concurrent multipart parts instead of one long
      // single-stream PUT. Bytes map to 0-98; the last 2% is the PATCH below.
      const { videoId } = await uploadVideoFile(
        file,
        {
          signal: controller.signal,
          onProgress: (pct) => setUploadProgress(Math.round(pct * 0.98)),
        },
      );

      // Step 3: Update post with new video
      const patchRes = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      if (!patchRes.ok) {
        const err = await patchRes.json();
        throw new Error(err.error ?? "Failed to update post");
      }
      setUploadProgress(100);

      toast.success("Video replaced successfully!");
      setShowReplace(false);
      await fetchPost();
    } catch (err) {
      // Cancelling is a user action — acknowledge, never toast as a failure.
      if (isUploadCancelled(err)) {
        toast.info("Upload cancelled");
      } else {
        toast.error(err instanceof Error ? err.message : "Failed to replace video");
      }
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setIsReplacing(false);
      setUploadProgress(0);
    }
  };

  // ─── Video replacement via Google Drive ────────────────────────────────

  const handleDriveReplace = async () => {
    if (!driveUrl.trim()) return;
    setIsReplacing(true);
    try {
      const driveRes = await fetch("/api/videos/from-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driveUrl }),
      });
      if (!driveRes.ok) {
        const err = await driveRes.json();
        throw new Error(err.error ?? "Failed to download from Drive");
      }
      const { videoId } = await driveRes.json();

      const patchRes = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId }),
      });
      if (!patchRes.ok) {
        const err = await patchRes.json();
        throw new Error(err.error ?? "Failed to update post");
      }

      toast.success("Video replaced from Google Drive!");
      setShowReplace(false);
      setDriveUrl("");
      await fetchPost();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to replace video");
    } finally {
      setIsReplacing(false);
    }
  };

  // ─── Reschedule handler ────────────────────────────────────────────────

  const handleReschedule = async () => {
    if (!rescheduleDate) return;
    setIsRescheduling(true);
    try {
      const res = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scheduledAt: new Date(rescheduleDate).toISOString(),
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        // A refusal at Swello can still have saved the new time: show the truth.
        if (typeof result?.swello === "string") await fetchPost().catch(() => {});
        throw new Error(res.status === 423 ? SWELLO_EDIT_LOCKED : result.error ?? "Failed to reschedule");
      }
      // A first send of a never-sent post (`swello`, no `swelloEdit`) is not a
      // remote edit: its time is saved and the notice below says what happened.
      const neverSentSend = typeof result?.swello === "string" && !("swelloEdit" in result);
      if (!neverSentSend && isSwelloEditUnconfirmed(res.status, result)) {
        setReschedulePending(true);
        toast.warning(SWELLO_EDIT_UNCONFIRMED);
        return;
      }
      setReschedulePending(false);
      // B8: never "rescheduled successfully" for a held, blocked or refused save.
      const notice = boostedSaveNotice(res.status, result, "Post rescheduled successfully!");
      toast[notice.tone](notice.message);
      setShowReschedule(false);
      await fetchPost();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to reschedule");
    } finally {
      setIsRescheduling(false);
    }
  };

  // ─── Save caption/hashtags ─────────────────────────────────────────────

  const handleSaveCaption = async () => {
    setIsSavingCaption(true);
    try {
      const res = await fetch(`/api/posts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          description: editCaption,
          hashtags: editHashtags || null,
        }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(res.status === 423 ? SWELLO_EDIT_LOCKED : result.error ?? "Failed to update");
      }
      if (isSwelloEditUnconfirmed(res.status, result)) {
        toast.warning(SWELLO_EDIT_UNCONFIRMED);
        return;
      }
      toast.success("Caption updated!");
      setIsEditingCaption(false);
      await fetchPost();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update caption");
    } finally {
      setIsSavingCaption(false);
    }
  };

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (!post) return null;

  // Best platform, never the sum of a cross-posted video's copies.
  const totalLikes = post.targets.reduce((m, t) => Math.max(m, t.metrics?.likeCount ?? 0, t.facebookAnalytics?.likeCount ?? 0), 0);
  const totalComments = post.targets.reduce((m, t) => Math.max(m, t.metrics?.commentCount ?? 0, t.facebookAnalytics?.commentCount ?? 0), 0);
  // Task #129 — a targetless SCHEDULED post can never publish (worker's
  // `targets.length > 0` precondition), so this page must not claim
  // SCHEDULED. Reuses the SAME mid-pipeline predicate
  // lib/posts/recover-scheduled.ts's alert sweep uses, so a genuinely
  // in-flight row (videoless + an active-production marker) is never
  // mislabeled.
  const targetlessStatusArgs = {
    status: post.status,
    videoId: post.video?.id ?? null,
    targetCount: post.targets.length,
    campaignId: post.campaignId ?? (post.campaign ? post.campaign.id : null),
    creativePhase: post.creativePhase ?? "NOT_STARTED",
    ultraScriptDroppedAt: post.ultraScriptDroppedAt ?? null,
    referenceVideoId: post.referenceVideoId ?? null,
    script: post.script,
  };
  const targetlessIncomplete = isTargetlessIncomplete(targetlessStatusArgs);
  const scheduledWithFinalVideo = post.status === "SCHEDULED" &&
    !targetlessIncomplete && hasFinalVideo({
      videoId: post.video?.id ?? post.videoId,
      creativePhase: post.creativePhase,
      editedVideoId: post.editedVideo?.id,
      editClaimDueAt: post.editClaimDueAt,
      editDeliveryDueAt: post.editDeliveryDueAt,
    });
  // ⛳ Boosted change freeze — see `boostedFreezeLockReason`. Null on a normal
  // post and on a boosted one still more than 3 hours out.
  const boostedDeleteLock = boostedFreezeLockReason(post);

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Back + Header */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => router.back()}
          className="flex items-center gap-2 text-themed-muted hover:text-themed transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="text-sm">Back</span>
        </button>
        <div className="flex items-center gap-2">
          {targetlessIncomplete ? (
            // Task #129 — actionable "why" + "fix", visible without a hover.
            <span
              className={targetlessIncompletePillClasses("md")}
              title={targetlessIncompleteReason(targetlessStatusArgs)}
            >
              <AlertTriangle className="w-3 h-3" aria-hidden="true" />
              {TARGETLESS_INCOMPLETE_LABEL}
            </span>
          ) : (
            <Badge variant={getStatusBadgeVariant(post.status)}>
              {post.status === "SCHEDULED" && post.publishTransport?.startsWith("SWELLO")
                ? swelloSubmissionLabel(post.targets.filter(target => !["CANCELLED", "FAILED", "PUBLISHED"].includes(target.status)))
                : postStatusLabel(post.status)}
            </Badge>
          )}
          {(() => {
            const held = heldApproval(post);
            return held ? <WaitingForApprovalChip held={held} /> : null;
          })()}
          {/* ⛳ The boosted change freeze — the partner already has this post,
              so the route will refuse. Same predicate, so the button and the
              409 cannot disagree. */}
          <button
            disabled={isDeleting || boostedDeleteLock !== null}
            title={boostedDeleteLock ?? undefined}
            aria-disabled={boostedDeleteLock !== null}
            onClick={async () => {
              if (boostedDeleteLock) return;
              if (!confirm(post.publishTransport?.startsWith("SWELLO") ? "Cancel this post's scheduled targets? Your video and history will be kept. Targets already posting or published cannot be cancelled." : "Are you sure you want to delete this post? This will remove the video and all data permanently.")) return;
              setIsDeleting(true);
              try {
                const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
                const data = await res.json();
                if (res.ok) {
                  deletedRef.current = true;
                  notifyCreditsChanged();
                  toast.success(data.cancelled ? "Post cancelled" : "Post deleted");
                  router.replace("/posts/create");
                  router.refresh();
                } else {
                  toast.error(data.error || "Failed to delete");
                  if (data.refreshRequired === true) {
                    notifyCreditsChanged();
                    await fetchPost();
                  }
                }
              } catch {
                toast.error("Failed to delete post");
              } finally {
                setIsDeleting(false);
              }
            }}
            className="flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-[var(--color-danger)] bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] rounded-lg transition-all disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Trash2 className="w-3 h-3" />
            {isDeleting ? "Deleting..." : "Delete"}
          </button>
        </div>
      </div>

      {/* ─── Review outcome: decision + feedback + the way forward ──────────
          ABOVE THE FOLD, and the position is the fix.

          This used to be a `BrandFeedbackCard` rendered ~700 lines further
          down, beneath the metrics, the platform cards, the view-tracking panel
          and the engagement recordings. The owner sent a screenshot of a
          REJECTED post on this page with no feedback visible anywhere — it was
          rendering, just far below anything he would scroll to. A creator whose
          video was denied needs the reason and the way forward at the top,
          next to the badge that told them the bad news.

          Same component the planner slide-out renders. `BrandFeedbackCard` is
          deleted rather than left beside it: two components showing the same
          reviewer feedback is precisely the drift that produced three copies of
          the reference-video preview (#1202). Its decider byline is carried
          over inside ReviewOutcomePanel. */}
      <PendingApprovalNotice post={post} />
      <ReviewOutcomePanel
        post={post}
        brandOwnsApproval={!!post.campaign?.brandId}
        isResubmitting={isResubmitting}
        onResubmit={handleResubmitForReview}
        onReplaceVideo={() => setShowReplace(true)}
      />

      {/* ─── Top section: Video + Info ─────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Video preview */}
        <Card className="p-0 overflow-hidden md:col-span-1">
          <div className="aspect-[9/16] bg-[var(--surface-secondary)] relative">
            {post.videoUrl ? (
              <video
                src={post.videoUrl}
                className="w-full h-full object-cover"
                controls
                playsInline
                preload="auto"
                onLoadedData={(e) => {
                  // Capture first frame as JPEG thumbnail and upload to S3
                  const v = e.currentTarget;
                  if (!post.video?.id || v.videoWidth === 0) return;
                  try {
                    const canvas = document.createElement("canvas");
                    canvas.width = Math.min(v.videoWidth, 480);
                    canvas.height = Math.round(canvas.width * (v.videoHeight / v.videoWidth));
                    const ctx = canvas.getContext("2d");
                    if (!ctx) return;
                    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                    canvas.toBlob((blob) => {
                      if (!blob) return;
                      const fd = new FormData();
                      fd.append("thumb", blob, "thumb.jpg");
                      fetch(`/api/videos/${post.video!.id}/thumb`, { method: "POST", body: fd }).catch(() => {});
                    }, "image/jpeg", 0.7);
                  } catch { /* canvas tainted by CORS — ignore */ }
                }}
              />
            ) : (() => {
              const thumbUrl = post.targets.find((t) => t.metrics?.mediaUrl)?.metrics?.mediaUrl;
              return thumbUrl ? (
                <img src={thumbUrl} alt="Video thumbnail" className="w-full h-full object-cover" />
              ) : (
                <div className="flex items-center justify-center h-full">
                  <Video className="w-12 h-12 text-themed-dim" />
                </div>
              );
            })()}
          </div>
          {post.video && (
            <div className="p-3 border-t border-themed">
              <p className="text-xs text-themed-dim truncate">{post.video.filename}</p>
              <p className="text-[10px] text-themed-dim mt-0.5">
                {fmtBytes(Number(post.video.sizeBytes))} · {post.video.mimeType}
              </p>
            </div>
          )}
          {canReplaceVideo && (
            <div className="p-3 border-t border-themed">
              <button
                onClick={() => setShowReplace(!showReplace)}
                className="w-full flex items-center justify-center gap-2 text-xs text-[var(--link)] hover:underline transition-colors py-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                Replace Video
              </button>
            </div>
          )}
          {/* Send clips to the assigned editor — the SAME control the planner
              rows, the New video composer and the slideout render, so this
              page cannot grow a second eligibility rule. Access comes from
              GET /api/creator/editors.sendClips (resolveSendClipsAccess): a
              Lite creator WITH an assigned editor is allowed here exactly as
              they are everywhere else. No provider is needed — the hook
              fetches for itself when there is none (see SendClipsAccess). */}
          {/* A scheduled final video needs no new editor handoff. Drafts and
              unfinished cuts retain the shared control's existing rules. */}
          {!scheduledWithFinalVideo && <div className="px-3 pb-3">
            <SendClipsToEditorButton
              postId={post.id}
              referenceVideoId={post.referenceVideoId}
              status={post.status}
              creativePhase={post.creativePhase}
              job={{
                editClaimDueAt: post.editClaimDueAt,
                editDeliveryDueAt: post.editDeliveryDueAt,
                videoId: post.video?.id ?? post.videoId,
                editedVideoId: post.editedVideo?.id ?? null,
                editorState: post.editorState,
                openPaidEditRequest: post.openPaidEditRequest,
              }}
              hasVideo={Boolean(post.video)}
              brandId={post.campaign?.brandId ?? null}
              size="panel"
              onUpdated={(patch) =>
                setPost((prev) =>
                  prev
                    ? {
                        ...prev,
                        creativePhase: patch.creativePhase,
                        editClaimDueAt: patch.editClaimDueAt ?? prev.editClaimDueAt,
                        openPaidEditRequest: patch.openPaidEditRequest ?? prev.openPaidEditRequest,
                      }
                    : prev,
                )
              }
            />
          </div>}
        </Card>


        {/* Post info */}
        <div className="md:col-span-2 space-y-4">
        {/* What the editor sent back. `lib/posts/editor-hold.ts` names THIS
            page in the held-post sentence ("Open the post and press 'Use this
            video'"), and until now the card lived only in the planner
            slide-out, so the instruction pointed at a control that was not
            here. Same component, same copy, so the sentence is true on both. */}
          <PostEditorContact key={`${post.id}:${post.creativePhase}:${post.editedVideo?.id ?? ""}`} postId={post.id} />
          <EditorDeliveryCard
            postId={post.id}
            editedVideo={post.editedVideo}
            editedVideoUrl={post.editedVideoUrl}
            currentVideoId={post.video?.id ?? post.videoId ?? null}
            hostPlaysVideo={Boolean(post.videoUrl)}
            onUsed={(videoId) => {
              setPost((prev) => (prev ? { ...prev, videoId } : prev));
              // `currentVideoId` reads `post.video?.id` first, so without the
              // refetch the card kept offering Use / Keep my original.
              void fetchPost();
            }}
            onDismissed={() =>
              setPost((prev) =>
                prev ? { ...prev, editedVideo: null, editedVideoUrl: null } : prev,
              )
            }
            onRevisionRequested={() => {
              setPost((prev) =>
                prev ? { ...prev, creativePhase: "EDITING" } : prev,
              );
              // The revision stamps a delivery clock; re-read it so the send
              // control knows the clips are back with the editor.
              void fetchPost();
            }}
          />
          {/* Caption & Script */}
          <Card className="p-5">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1">
                  <div className="flex items-center justify-between mb-1.5">
                    <p className="text-xs font-medium text-themed-muted uppercase tracking-wider">Caption</p>
                    {canEdit && !isEditingCaption && (
                      <button
                        onClick={() => {
                          setEditCaption(post.description ?? "");
                          setEditHashtags(post.hashtags ?? "");
                          setIsEditingCaption(true);
                        }}
                        className="flex items-center gap-1 text-xs text-themed-dim hover:text-[var(--link)] transition-colors"
                      >
                        <Pencil className="w-3 h-3" />
                        Edit
                      </button>
                    )}
                  </div>
                  {isEditingCaption ? (
                    <div className="space-y-3">
                      <textarea
                        value={editCaption}
                        onChange={(e) => setEditCaption(e.target.value)}
                        rows={3}
                        className="w-full bg-[var(--surface-secondary)] border border-themed rounded-xl px-4 py-2.5 text-themed text-sm focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)] resize-none"
                        placeholder="Write your caption..."
                      />
                      <input
                        type="text"
                        value={editHashtags}
                        onChange={(e) => setEditHashtags(e.target.value)}
                        className="w-full bg-[var(--surface-secondary)] border border-themed rounded-xl px-4 py-2.5 text-sm text-[var(--link)] focus:outline-none focus:ring-1 focus:ring-[var(--color-primary)]"
                        placeholder="#hashtags #here"
                      />
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="primary" onClick={handleSaveCaption} isLoading={isSavingCaption}>
                          <Save className="w-3 h-3 mr-1" />
                          Save
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setIsEditingCaption(false)}>
                          <X className="w-3 h-3 mr-1" />
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="text-themed leading-relaxed">
                        {post.description || <span className="text-themed-dim italic">No caption</span>}
                      </p>
                      {post.hashtags && (
                        <p className="mt-2 text-sm text-[var(--link)]">{post.hashtags}</p>
                      )}
                    </>
                  )}
                  {post.firstComment && (
                    <div className="mt-3 p-2.5 rounded-lg surface-secondary border border-themed">
                      <p className="text-xs text-themed-dim mb-1">First Comment</p>
                      <p className="text-sm text-themed-muted">{post.firstComment}</p>
                    </div>
                  )}
                  {post.script && (
                    <div className="mt-3 p-2.5 rounded-lg surface-secondary border border-themed">
                      <p className="text-xs font-medium text-themed-muted uppercase tracking-wider mb-1.5">Script</p>
                      <p className="text-sm text-themed leading-relaxed whitespace-pre-wrap">{post.script}</p>
                    </div>
                  )}
                </div>
              </div>

              {/* Time info */}
              <div className="flex flex-wrap items-center gap-4 pt-3 border-t border-themed">
                <div className="flex items-center gap-2 text-sm text-themed-muted">
                  <MeaningIcon meaning="schedule" icon={CalendarDays} className="w-4 h-4" />
                  <span>{post.publishTransport?.startsWith("SWELLO") || post.targets.some(target => target.remoteScheduledFor) ? "Requested" : "Scheduled"}: {format(new Date(post.scheduledAt), "MMM d, yyyy · h:mm a")}</span>
                </div>
                <div className="flex items-center gap-2 text-sm text-themed-muted">
                  <Clock className="w-4 h-4 text-themed-dim" />
                  <span>Created: {timeAgo(post.createdAt)}</span>
                </div>
                {canReschedule && (
                  <button
                    disabled={boostedDeleteLock !== null}
                    title={boostedDeleteLock ?? undefined}
                    onClick={() => {
                      if (boostedDeleteLock) return;
                      setRescheduleDate(format(new Date(post.scheduledAt), "yyyy-MM-dd'T'HH:mm"));
                      setShowReschedule(!showReschedule);
                    }}
                    className="flex items-center gap-1.5 text-xs text-[var(--link)] hover:underline transition-colors ml-auto"
                  >
                    <CalendarDays className="w-3.5 h-3.5" />
                    {post.status === "FAILED" || heldApproval(post)?.kind === "too-late" ? "Reschedule" : "Change Time"}
                  </button>
                )}
              </div>

              <ProviderScheduleTimes times={post.targets.flatMap(target => target.remoteScheduledFor ? [{ time: target.remoteScheduledFor, label: `${target.connectedAccount.platform} · @${target.connectedAccount.username}`, status: target.providerStatus, permalink: target.providerPermalink }] : [])} />

              {/* Reschedule panel */}
              {showReschedule && canReschedule && (
                <div className="flex items-center gap-3 pt-3 border-t border-themed">
                  <DateTimePicker
                    value={rescheduleDate}
                    onChange={(v) => setRescheduleDate(v)}
                    min={format(new Date(Date.now() + rescheduleLeadMinutes * 60_000), "yyyy-MM-dd'T'HH:mm")}
                    minLeadMinutes={rescheduleLeadMinutes}
                    size="sm"
                    className="flex-1"
                  />
                  <Button
                    size="sm"
                    onClick={handleReschedule}
                    isLoading={isRescheduling}
                    disabled={!rescheduleDate}
                  >
                    {post.status === "FAILED" ? "Reschedule" : "Update"}
                  </Button>
                  <button
                    onClick={() => setShowReschedule(false)}
                    className="text-xs text-themed-dim hover:text-themed transition-colors"
                  >
                    Cancel
                  </button>
                  {reschedulePending && (
                    <p role="status" className="text-xs text-[var(--color-warning)]">
                      Time change requested. Provider confirmation is still pending.
                    </p>
                  )}
                </div>
              )}

              {/* Campaign */}
              {post.campaign && (
                <div className="flex items-center gap-2 pt-2">
                  <div
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: post.campaign.color }}
                  />
                  <Link
                    href={`/campaigns/${post.campaign.id}`}
                    className="text-sm text-themed-muted hover:text-themed transition-colors"
                  >
                    {post.campaign.name}
                  </Link>
                </div>
              )}
            </div>
          </Card>

          {/* Stats overview */}
          <div className="grid grid-cols-3 gap-3">
            <Card className="p-4 text-center">
              <Eye className="w-5 h-5 mx-auto mb-1.5 text-[var(--link)]" />
              <p className="text-2xl font-bold text-themed">{fmtNumber(post.totalViews)}</p>
              <p className="text-xs text-themed-dim mt-0.5">Views</p>
            </Card>
            <Card className="p-4 text-center">
              <Heart className="w-5 h-5 mx-auto mb-1.5 text-[var(--link)]" />
              <p className="text-2xl font-bold text-themed">{fmtNumber(totalLikes)}</p>
              <p className="text-xs text-themed-dim mt-0.5">Likes</p>
            </Card>
            <Card className="p-4 text-center">
              <MessageCircle className="w-5 h-5 mx-auto mb-1.5 text-[var(--link)]" />
              <p className="text-2xl font-bold text-themed">{fmtNumber(totalComments)}</p>
              <p className="text-xs text-themed-dim mt-0.5">Comments</p>
            </Card>
          </div>
        </div>
      </div>

      {/* ─── Views over time ─────────────────────────────────────────────── */}
      <ViewsOverTimeChart series={viewHistory} isLoading={viewHistoryLoading} />

      {/* ─── Transcript (Transcribe my video) ─────────────────────────────── */}
      <PostTranscriptCard
        postId={post.id}
        // The TRANSCRIBE capability follows the uploaded video object, not the
        // (best-effort) public preview URL — getPublicUrl can fail while the
        // S3 object is fine, and the route signs its own URL anyway.
        hasVideo={!!post.video}
        initialTranscript={post.transcript ?? null}
        initialTranscribedAt={post.transcribedAt ?? null}
      />

      {/* ─── Video replacement panel ──────────────────────────────────────── */}
      {showReplace && canReplaceVideo && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          onAnimationComplete={() => {
            if (!scrollToPickerRef.current) return;
            scrollToPickerRef.current = false;
            filePickerRef.current?.closest("label")?.scrollIntoView({ behavior: "smooth", block: "center" });
          }}
        >
          <Card className="p-5">
            <h3 className="text-sm font-semibold text-themed mb-4">Replace Video</h3>

            {/* Mode tabs */}
            <div className="flex gap-2 mb-4">
              <button
                onClick={() => setReplaceMode("upload")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  replaceMode === "upload"
                    ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                    : "text-themed-muted hover:text-themed"
                }`}
              >
                <Upload className="w-3.5 h-3.5" />
                File Upload
              </button>
              <button
                onClick={() => setReplaceMode("drive")}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                  replaceMode === "drive"
                    ? "bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-[var(--link)] border border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)]"
                    : "text-themed-muted hover:text-themed"
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                Google Drive
              </button>
            </div>

            {replaceMode === "upload" ? (
              <div>
                <label className="flex flex-col items-center justify-center w-full h-32 border-2 border-dashed border-themed rounded-xl cursor-pointer hover:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] focus-within:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)] transition-colors">
                  <Upload className="w-8 h-8 text-themed-dim mb-2" />
                  <span className="text-sm text-themed-muted">Click to select video</span>
                  <span className="text-xs text-themed-dim mt-1">MP4, MOV, AVI, WebM (max 500 MB)</span>
                  <input
                    ref={filePickerRef}
                    type="file"
                    className="sr-only"
                    accept="video/mp4,video/quicktime,video/x-msvideo,video/webm"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleFileUpload(file);
                    }}
                    disabled={isReplacing}
                  />
                </label>
                {/* Shown for the whole upload, not only once progress > 0 —
                    the cancel affordance has to exist from the first moment,
                    which is exactly when a user realises the file is huge. */}
                {isReplacing && (
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-xs text-themed-dim mb-1">
                      <span>Uploading...</span>
                      <div className="flex items-center gap-2">
                        <span>{uploadProgress}%</span>
                        <button
                          type="button"
                          onClick={() => uploadAbortRef.current?.abort()}
                          aria-label="Cancel upload"
                          className="rounded-full p-1 text-themed-dim hover:text-themed transition-colors"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="w-full h-2 bg-[var(--surface-secondary)] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[var(--color-primary)] transition-all duration-300"
                        style={{ width: `${uploadProgress}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex gap-2">
                <input
                  type="url"
                  value={driveUrl}
                  onChange={(e) => setDriveUrl(e.target.value)}
                  placeholder="https://drive.google.com/file/d/..."
                  className="flex-1 px-3 py-2 rounded-lg bg-[var(--surface-secondary)] border border-themed text-themed text-sm placeholder:text-themed-dim focus:outline-none focus:border-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
                  disabled={isReplacing}
                />
                <Button
                  size="sm"
                  onClick={handleDriveReplace}
                  isLoading={isReplacing}
                  disabled={!driveUrl.trim()}
                >
                  Replace
                </Button>
              </div>
            )}
          </Card>
        </motion.div>
      )}

      {/* ─── Revenue card ─────────────────────────────────────────────────── */}
      {post.revenue && post.revenue.total > 0 && (
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <MeaningIcon meaning="money" icon={DollarSign} className="w-5 h-5" />
            <h3 className="text-sm font-semibold text-themed">Estimated Revenue</h3>
          </div>
          {/* CPM column renders only when the deal has a CPM component, so
              Base + Bonus (+ CPM) always sum to the Total shown. */}
          <div
            className={`grid gap-4 ${
              (post.revenue.cpm ?? 0) > 0 ? "grid-cols-4" : "grid-cols-3"
            }`}
          >
            <div>
              <p className="text-xs text-themed-dim">Base Payment</p>
              <p className="text-lg font-bold text-themed">{fmtMoney(post.revenue.base)}</p>
            </div>
            <div>
              <p className="text-xs text-themed-dim">View Bonus</p>
              <p className="text-lg font-bold text-[var(--color-success)]">{fmtMoney(post.revenue.bonus)}</p>
            </div>
            {(post.revenue.cpm ?? 0) > 0 && (
              <div>
                <p className="text-xs text-themed-dim">CPM</p>
                <p className="text-lg font-bold text-[var(--color-success)]">
                  {fmtMoney(post.revenue.cpm ?? 0)}
                </p>
              </div>
            )}
            <div>
              <p className="text-xs text-themed-dim">Total</p>
              <p className="text-2xl font-bold text-[var(--color-success)]">
                {fmtMoney(post.revenue.total)}
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* ─── Publishing progress bar ─────────────────────────────────────── */}
      {post.status === "PUBLISHING" && (
        <Card className="p-5">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-2 h-2 rounded-full bg-[var(--color-warning)] animate-pulse" />
            <h3 className="text-sm font-semibold text-themed">Publishing in progress...</h3>
          </div>
          {(() => {
            const total = post.targets.length;
            const done = post.targets.filter((t) =>
              PROGRESS_DONE_TARGET_STATUSES.has(t.status)
            ).length;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            return (
              <div>
                <div className="flex justify-between text-xs text-themed-muted mb-1.5">
                  <span>{done} of {total} targets complete</span>
                  <span>{pct}%</span>
                </div>
                <div className="w-full h-2.5 bg-[var(--surface-secondary)] rounded-full overflow-hidden">
                  <motion.div
                    className="h-full bg-[var(--color-primary)] rounded-full"
                    initial={false}
                    animate={{ width: `${pct}%` }}
                    transition={{ duration: 0.6, ease: "easeOut" }}
                  />
                </div>
                <p className="text-xs text-themed-dim mt-2">
                  Updating live. You can leave this page and come back anytime.
                </p>
              </div>
            );
          })()}
        </Card>
      )}

      {/* Reflect CURRENT state, not log history: once the post is fully
          PUBLISHED (or dead — CANCELLED/REJECTED), a historical ERROR log
          from a since-resolved transient failure must stop latching this
          notice. See lib/posts/session-invalidated.ts's
          isReconnectNoticeMootForPostStatus comment for the production
          scenario this guards. */}
      {!isReconnectNoticeMootForPostStatus(post.status) && (
        <AccountReconnectBanner
          logs={post.logs}
          /* Name the platform ONLY when the post has exactly one failing
             target — with two, an inline button would have to guess which
             account the creator meant, so the notice keeps its accounts link
             instead. */
          reconnectPlatform={(() => {
            const failing = Array.from(
              new Set(
                post.targets
                  .filter((t) => t.status === "FAILED")
                  .map((t) => t.connectedAccount.platform),
              ),
            );
            return failing.length === 1 ? failing[0] : null;
          })()}
          campaignId={post.campaignId ?? post.campaign?.id ?? null}
        />
      )}

      {/* ─── Platform breakdown ───────────────────────────────────────────── */}
      <Card className="p-5">
        <h3 className="text-sm font-semibold text-themed mb-4">Platform Performance</h3>
        <div className="space-y-3">
          {post.targets.map((target) => {
            // `?? target.viewCount ?? 0` used to sit here. `PostTarget.viewCount`
            // is write-dead (PR #1553 deleted its only writer), so it could only
            // ever turn "no reading" into a fabricated 0. `formatViewCount(null)`
            // renders the em dash instead.
            const views = target.metrics?.viewCount ?? null;
            const likes = target.metrics?.likeCount ?? 0;
            const comments = target.metrics?.commentCount ?? 0;

            return (
              <div
                key={target.id}
                // flex-wrap: on narrow viewports the icon/handle + badge +
                // Retry + metrics no longer fit one line — instead of
                // clipping the Retry button and pushing the view/like counts
                // off the card edge, excess items reflow onto a second line.
                // Desktop stays single-row because everything still fits.
                className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 rounded-xl surface-secondary border border-themed"
              >
                {/* Platform icon + username. min-w-0 on mobile lets this
                    block (and the truncating handle inside it) shrink below
                    its content width instead of forcing the row to overflow;
                    sm:min-w-[160px] restores the original fixed floor once
                    there's room, so desktop is pixel-identical. */}
                <div className="flex items-center gap-2.5 min-w-0 sm:min-w-[160px]">
                  {(() => {
                    const platform = target.connectedAccount.platform.toUpperCase();
                    const containerClass =
                      platform === "INSTAGRAM"
                        ? "bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-primary)_20%,transparent)]"
                        : platform === "YOUTUBE"
                          ? "bg-[color-mix(in_srgb,var(--color-danger)_10%,transparent)] border border-[color-mix(in_srgb,var(--color-danger)_20%,transparent)]"
                          : platform === "FACEBOOK"
                            ? "bg-[color-mix(in_srgb,var(--chart-facebook)_10%,transparent)] border border-[color-mix(in_srgb,var(--chart-facebook)_20%,transparent)]"
                            : "bg-[var(--surface-tertiary)] border border-themed";
                    const iconClass =
                      platform === "INSTAGRAM"
                        ? "text-[var(--link)]"
                        : platform === "YOUTUBE"
                          ? "text-[var(--color-danger)]"
                          : platform === "FACEBOOK"
                            ? "text-[var(--chart-facebook)]"
                            : "text-themed-muted";
                    // Click-through to the live post — shared URL builder
                    // (lib/platform-display) covers IG / TikTok / YT / FB.
                    // Only PUBLISHED targets with a platformPostId link out;
                    // unpublished/failed targets stay plain text. The stored
                    // permalink (sync-time canonical URL) wins when present —
                    // IG's numeric Graph id can't construct a working URL (B3).
                    const postUrl =
                      post.publishTransport === "SWELLO" || post.publishTransport === "SWELLO_PENDING"
                        ? (target.status === "PUBLISHED" && target.providerStatus === "posted" ? target.providerPermalink : null)
                        : target.status === "PUBLISHED" && target.platformPostId
                        ? getPlatformPostUrl(
                            platform,
                            target.platformPostId,
                            target.connectedAccount.username,
                            target.metrics?.permalinkUrl,
                          )
                        : null;
                    return (
                      <>
                        <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${containerClass}`}>
                          <PlatformIcon
                            platform={target.connectedAccount.platform}
                            className={`w-4 h-4 ${iconClass}`}
                          />
                        </div>
                        <div className="min-w-0">
                          {postUrl ? (
                            <a
                              href={postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sm font-medium text-themed hover:text-[var(--link)] transition-colors inline-flex items-center gap-1 min-w-0 max-w-full"
                            >
                              <span className="truncate">{formatHandle(target.connectedAccount.username)}</span>
                              <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
                            </a>
                          ) : (
                            <p className="text-sm font-medium text-themed truncate">
                              {formatHandle(target.connectedAccount.username)}
                            </p>
                          )}
                          <p className="text-[10px] text-themed-dim capitalize truncate">
                            {target.connectedAccount.platform.toLowerCase()}
                          </p>
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Per-target status badge */}
                <Badge variant={getStatusBadgeVariant(target.status)} className="shrink-0">
                  {target.status === "SCHEDULED" && post.publishTransport?.startsWith("SWELLO")
                    ? swelloSubmissionLabel([target])
                    : postStatusLabel(target.status)}
                </Badge>

                {/* EVERY FAILED target gets a reachable manual Retry.
                    A pending auto-retry shows ALONGSIDE the button, not
                    instead of it.

                    This block used to HIDE Retry whenever `autoRetryAt` was in
                    the future, on the belief that a manual retry inside a "~24h
                    cap window" could never succeed. That belief was wrong:
                    `reached_active_user_cap` caps how many DISTINCT creators
                    may post through Ripple's TikTok app in 24h — a shared pool
                    whose slots free up continuously — so a retry now has the
                    same real (if modest) chance as the scheduled one. The owner
                    hit the cost of the old rule directly (2026-08-15): three
                    days of failures and a row that offered nothing but a date.

                    It is still NOT the "Retry button on a state that can never
                    succeed" defect this repo shipped before, precisely because
                    this state CAN succeed. What honesty requires here is the
                    plain sentence below — never a promise that the window
                    "resets", which is the false promise this copy replaced. */}
                {/* B13: a post the posting partner owns is not retried here (the
                    worker refuses it as another transport); Reschedule above is
                    the way forward. */}
                {target.status === "FAILED" && post.publishTransport == null && (
                  <div className="flex shrink-0 flex-col items-start gap-1">
                    <div className="flex items-center gap-2">
                      {target.autoRetryAt &&
                        new Date(target.autoRetryAt).getTime() > Date.now() && (
                          <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-[var(--color-warning)]">
                            <Clock className="w-3.5 h-3.5" />
                            Auto-retry{" "}
                            {format(new Date(target.autoRetryAt), "MMM d, h:mm a")}
                          </span>
                        )}
                      {/* Retry a failed publish (same endpoint as the planner
                          slideout) */}
                      <Button
                        variant="secondary"
                        size="sm"
                        isLoading={retryingTargetId === target.id}
                        disabled={retryingTargetId === target.id}
                        onClick={() => handleRetryTarget(target.id)}
                        className="shrink-0"
                      >
                        {retryingTargetId !== target.id && (
                          <RefreshCw className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        {retryingTargetId === target.id ? "Retrying..." : "Retry"}
                      </Button>
                    </div>
                    {target.autoRetryAt &&
                      new Date(target.autoRetryAt).getTime() > Date.now() && (
                        <p className="text-xs text-themed-dim">
                          Ripple is retrying this automatically. The block is on
                          the platform&apos;s side, not your account, so retrying
                          now may not get through either.
                        </p>
                      )}
                  </div>
                )}

                {/* Metrics — flex-wrap lets views/likes/comments break onto
                    their own line rather than overflow the card; ml-auto
                    (desktop only) keeps them flush right exactly as before. */}
                <div className="flex items-center flex-wrap gap-3 sm:gap-5 sm:ml-auto">
                  <div className="flex items-center gap-1 text-sm text-themed-muted">
                    <Eye className="w-3.5 h-3.5 text-[var(--link)]" />
                    <span>{formatViewCount(views)}</span>
                  </div>
                  <div className="flex items-center gap-1 text-sm text-themed-muted">
                    <Heart className="w-3.5 h-3.5 text-[var(--link)]" />
                    <span>{fmtNumber(likes)}</span>
                  </div>
                  <div className="flex items-center gap-1 text-sm text-themed-muted">
                    <MessageCircle className="w-3.5 h-3.5 text-[var(--link)]" />
                    <span>{fmtNumber(comments)}</span>
                  </div>
                </div>

                {/* Published time */}
                {target.publishedAt && (
                  <div className="text-xs text-themed-dim shrink-0">
                    {format(new Date(target.publishedAt), "MMM d, h:mm a")}
                  </div>
                )}

                {/* Unlink from matched pair */}
                {target.linkId && target.unifiedVideoId && post.targets.length >= 2 && (
                  <UnlinkButton
                    unifiedVideoId={target.unifiedVideoId}
                    linkId={target.linkId}
                    onUnlinked={() => fetchPost()}
                  />
                )}

              </div>
            );
          })}
        </div>
      </Card>

      {/* ─── Instagram Insights ──────────────────────────────────────────── */}
      {post.status === "PUBLISHED" &&
        post.targets.some(
          (t) => t.connectedAccount.platform.toUpperCase() === "INSTAGRAM",
        ) && (
          <InstagramInsightsSection
            postId={post.id}
            hasReel={
              !!post.video ||
              post.targets.some(
                (t) => t.connectedAccount.platform.toUpperCase() === "INSTAGRAM",
              )
            }
          />
        )}

      {/* ─── Warmup Recordings ─────────────────────────────────────────────── */}
      {post.engagementSessions && post.engagementSessions.length > 0 && (
        <Card className="p-5">
          <h3 className="text-sm font-semibold text-themed mb-3">Warmup Recordings</h3>
          <div className="space-y-3">
            {post.engagementSessions.map((session) => (
              <div key={session.id} className="rounded-lg border border-themed overflow-hidden">
                <div className="flex items-center gap-2 px-3 py-2 bg-[var(--surface-secondary)]">
                  <span className="text-xs text-themed-muted">
                    {formatHandle(session.connectedAccount.username)}
                  </span>
                  <Badge variant="default" className="text-[10px]">
                    {session.sessionType === "pre-post" ? "Pre-post" : "Post-post"}
                  </Badge>
                  <Badge variant="default" className="text-[10px]">
                    {session.platform}
                  </Badge>
                </div>
                <video
                  src={session.recordingUrl}
                  controls
                  className="w-full max-h-[400px]"
                  preload="metadata"
                />
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* ─── Comment thread ───────────────────────────────────────────────── */}
      <PostCommentThread scheduledPostId={post.id} />

      {/* ─── Activity log ──────────────────────────────────────────────────── */}
      {post.logs.length > 0 && (
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-4">
            <FileText className="w-4 h-4 text-themed-dim" />
            <h3 className="text-sm font-semibold text-themed">Activity Log</h3>
          </div>
          <div className="space-y-2">
            {post.logs.map((log) => (
              <div
                key={log.id}
                className="flex items-start gap-3 text-sm p-2.5 rounded-lg bg-[var(--surface-secondary)]"
              >
                {getLogIcon(log.level)}
                <div className="flex-1 min-w-0">
                  {/* A raw provider failure (Google RPC internals, our own
                      cloud project number, an internal target id) is NEVER the
                      default text a creator reads. summarizePostLogMessage is
                      the single mapping; the untouched original stays one
                      click away for support and for the creator's own bug
                      report. Rows that aren't provider failures come back
                      unchanged with detail === null and render exactly as
                      before. */}
                  {(() => {
                    const { summary, detail } = summarizePostLogMessage(log.message);
                    return (
                      <>
                        <p className="text-themed-muted">{summary}</p>
                        {detail && (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[10px] text-themed-dim hover:text-themed-muted">
                              Technical details
                            </summary>
                            <p className="mt-1 whitespace-pre-wrap break-words font-mono text-[10px] leading-relaxed text-themed-dim">
                              {detail}
                            </p>
                          </details>
                        )}
                      </>
                    );
                  })()}
                  <p className="text-[10px] text-themed-dim mt-0.5">
                    {format(new Date(log.createdAt), "MMM d, h:mm:ss a")}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
