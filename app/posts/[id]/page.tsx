"use client";

/**
 * /posts/[id] — the creator's own post detail page (Ripple V2.1 · Signal ·
 * Grid · Klein).
 *
 * WHY THIS IS NOT `components/posts/ReadOnlyPostDetail` (redesign plan unit
 * 3.7 asked the question; this is the reasoned answer, not a skipped one):
 * that component is a MODAL, is money-free by construction, and is driven
 * entirely by a `ViewerPlannerPost` value the caller already holds — it never
 * fetches. This page is the opposite on all three axes. It is a route, it
 * fetches `GET /api/posts/[id]` (revenue, CPM, connected accounts, logs) and
 * polls it on two cadences, and essentially all of it is WRITE surface:
 * caption/hashtag editing, reschedule, video replacement (upload + Drive),
 * per-target retry, resubmit-for-review, delete, comments, transcription.
 * The only genuinely shared shape is "video + caption + script", ~15% of this
 * file, and ReadOnlyPostDetail's own docblock records that it was deliberately
 * built money-free BECAUSE the money-coupled viewer was unsafe to reuse
 * read-only. Folding a mutating, money-bearing page into it would re-introduce
 * exactly the coupling it exists to avoid. Restyled in place instead.
 *
 * V2.1 notes: chrome is Wave-0 primitives (PageHeader / StatCard / Tabs /
 * EmptyState); surfaces are `surface-card` (flat, hairline, radius 0 — the
 * shadcn `Card` still carries a drop `shadow`, which the spec kills); status
 * is TYPOGRAPHIC (7px square dot + micro mono label in the status colour),
 * never a filled pill; every figure is mono + tabular; framer-motion is gone
 * (motion is an event, not an ambience) and with it the `animate-pulse`
 * publishing dot, which was an infinite loop the design-language audit fails.
 */

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { PageHeader } from "@/components/ui/PageHeader";
import { StatCard } from "@/components/ui/StatCard";
import { Tabs } from "@/components/ui/Tabs";
import { EmptyState } from "@/components/ui/EmptyState";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { useToast } from "@/lib/toast-context";
import { uploadVideoFile, isUploadCancelled } from "@/lib/upload/video-upload";
import { UnlinkButton } from "@/components/campaigns/UnlinkButton";
import { PostCommentThread } from "@/components/posts/PostCommentThread";
import { PostTranscriptCard } from "@/components/posts/PostTranscriptCard";
import { ReviewOutcomePanel } from "@/components/posts/ReviewOutcomePanel";
import { EditGateNotice } from "@/components/posts/EditGateNotice";
import type { EditGateSurface } from "@/lib/posts/edit-gates";
import { AccountReconnectBanner } from "@/components/posts/AccountReconnectBanner";
import { isReconnectNoticeMootForPostStatus } from "@/lib/posts/session-invalidated";
import { ViewsOverTimeChart, type ViewHistorySeriesInput } from "@/components/posts/ViewsOverTimeChart";
import { format } from "date-fns";
import { timeAgo } from "@/lib/relative-time";
import { getPlatformPostUrl } from "@/lib/platform-display";
import {
  isTargetlessIncomplete,
  targetlessIncompleteReason,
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
  readonly id: string;
  readonly platformPostId: string | null;
  readonly status: string;
  readonly publishedAt: string | null;
  readonly viewCount: number | null;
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
  /**
   * THE AUTO-EDIT PUBLISH HOLD, derived server-side by `GET /api/posts/[id]`
   * (`lib/posts/edit-gates.ts`). `null` on every post the gates do not govern
   * and on every governed post that is simply going to publish — so
   * `EditGateNotice` renders unconditionally and shows nothing when there is
   * nothing to say. Optional so an older cached payload still typechecks.
   */
  readonly editGate?: EditGateSurface | null;
  /** Raw column, alongside the joined `video` below; either may be present. */
  readonly videoId?: string | null;
  /** Latest decided ApprovalRecord (who/when) — owner-only, from the GET. */
  readonly approvalDecision?: {
    readonly status: string;
    readonly decidedByName: string | null;
    readonly decidedAt: string | null;
  } | null;
  readonly scheduledAt: string;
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
  readonly ultraScriptDroppedAt?: string | null;
  readonly referenceVideoId?: string | null;
}

// ─── Chrome ─────────────────────────────────────────────────────────────────

/** One framed panel: flat `--surface`, hairline, radius 0. Replaces eight
 *  hand-rolled `<Card className="p-5">` blocks (shadcn's Card still ships a
 *  drop shadow, which the V2.1 spec kills outright). */
function Panel({
  title,
  icon: Icon,
  action,
  className,
  bodyClassName,
  children,
}: {
  readonly title?: string;
  readonly icon?: React.ComponentType<{ className?: string }>;
  readonly action?: React.ReactNode;
  readonly className?: string;
  readonly bodyClassName?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className={`surface-card p-5 ${className ?? ""}`}>
      {title && (
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-heading-3 text-themed">
            {Icon && <Icon className="h-4 w-4 shrink-0 text-themed-dim" />}
            {title}
          </h2>
          {action}
        </div>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/**
 * Status, typographic — a 7px square dot plus a micro mono caps label in the
 * status colour. The spec is explicit that status is information, never
 * decoration, so this replaces every filled `Badge` pill on the page (the
 * shared Badge is still stadium-shaped and spends raw emerald/amber/red).
 *
 * Contrast: every colour below is a measured token — success 5.54:1 (Day) /
 * 10.11:1 (Night), warning 5.68 / 11.33, danger 6.02 / 6.88, Klein 10.24 /
 * 7.26, muted 6.64 / 8.58. All clear the 4.5:1 body floor on `bg`, and lose
 * <7% of that on the slightly-lighter Night `raised` these sit on.
 */
function statusColorVar(status: string): string {
  switch (status) {
    case "PUBLISHED":
      return "var(--color-success)";
    case "FAILED":
    case "REJECTED":
      return "var(--color-danger)";
    case "PUBLISHING":
    case "PARTIALLY_PUBLISHED":
    case "PENDING_APPROVAL":
      return "var(--color-warning)";
    case "SCHEDULED":
      return "var(--color-primary)";
    default:
      return "var(--glass-text-muted)";
  }
}

function StatusMark({
  status,
  className,
  title,
  color = statusColorVar(status),
}: {
  readonly status: string;
  readonly className?: string;
  readonly title?: string;
  /** Override for a label that is not a `ScheduledPost.status` value. */
  readonly color?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap font-mono text-micro uppercase ${className ?? ""}`}
      style={{ color }}
    >
      <i
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0"
        style={{ background: color }}
      />
      {status}
    </span>
  );
}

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
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function fmtMoney(n: number): string {
  return `$${n.toFixed(2)}`;
}

function fmtBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000).toFixed(1)} KB`;
}

function getLogIcon(level: string) {
  switch (level) {
    case "ERROR":
      return <XCircle className="w-4 h-4 shrink-0 text-[var(--color-danger)]" />;
    case "WARN":
      return <AlertTriangle className="w-4 h-4 shrink-0 text-[var(--color-warning)]" />;
    default:
      return <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--color-success)]" />;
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
    if (n === null) return "—";
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
    return n.toLocaleString();
  };

  return (
    <Panel title="Instagram insights" icon={Instagram}>
      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <RippleLoader variant="inline" />
        </div>
      ) : errorMessage ? (
        <div className="py-6 text-center">
          <AlertTriangle className="mx-auto mb-2 h-5 w-5 text-[var(--color-warning)]" />
          <p className="text-body text-themed-muted">{errorMessage}</p>
        </div>
      ) : insights === null ? (
        <div className="py-6 text-center">
          <Clock className="mx-auto mb-2 h-5 w-5 text-themed-dim" />
          <p className="text-body text-themed-muted">
            Insights are populating. Check back in a few minutes after publishing.
          </p>
        </div>
      ) : (
        // A divided grid of bare tiles: one frame, 1px rules BOTH ways, rather
        // than eight nested boxes inside an already-framed panel. `gap-px` over
        // the hairline fill (not `divide-y`, which in a grid draws a rule above
        // every cell of the first row too).
        <div className="grid grid-cols-2 gap-px border border-[var(--hairline)] bg-[var(--hairline)] sm:grid-cols-4">
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={Eye} label="Reach" value={fmt(insights.reach)} />
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={TrendingUp} label="Views" value={fmt(insights.views)} />
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={Heart} label="Likes" value={fmt(insights.likes)} />
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={MessageCircle} label="Comments" value={fmt(insights.comments)} />
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={Bookmark} label="Saves" value={fmt(insights.saved)} />
          <StatCard bare className="bg-[var(--surface)]" layout="row" icon={Share2} label="Shares" value={fmt(insights.shares)} />
          <StatCard
            bare
            className="bg-[var(--surface)]"
            layout="row"
            icon={TrendingUp}
            label="Engagement"
            value={engagementRate !== null ? `${engagementRate.toFixed(1)}%` : "—"}
          />
          {hasReel && (
            <StatCard
              bare
              className="bg-[var(--surface)]"
              layout="row"
              icon={Timer}
              label="Avg watch"
              value={
                insights.avgWatchTimeMs !== null
                  ? `${(insights.avgWatchTimeMs / 1000).toFixed(1)}s`
                  : "—"
              }
            />
          )}
        </div>
      )}
    </Panel>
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

  const canReschedule = post?.status === "FAILED" || canEdit;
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
          : "Sent back for review. Share the review link again.",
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
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to reschedule");
      }
      toast.success("Post rescheduled successfully!");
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
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error ?? "Failed to update");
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

  const totalLikes = post.targets.reduce((s, t) => s + (t.metrics?.likeCount ?? 0), 0);
  const totalComments = post.targets.reduce((s, t) => s + (t.metrics?.commentCount ?? 0), 0);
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

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* Back link sits ABOVE the header — PageHeader owns the title row only. */}
      <button
        onClick={() => router.back()}
        className="inline-flex items-center gap-2 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
      >
        <ArrowLeft className="h-4 w-4" />
        Back
      </button>

      {/* No `description`: the schedule/created line already lives in the
          caption card below, next to the control that changes it. */}
      <PageHeader
        title="Post"
        actions={
          <>
            {targetlessIncomplete ? (
              // Task #129 — actionable "why" + "fix", visible without a hover.
              <StatusMark
                status={TARGETLESS_INCOMPLETE_LABEL}
                color="var(--color-danger)"
                title={targetlessIncompleteReason(targetlessStatusArgs)}
              />
            ) : (
              <StatusMark status={post.status} />
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={isDeleting}
              className="text-[var(--color-danger)] hover:text-[var(--color-danger)]"
              onClick={async () => {
                if (!confirm("Are you sure you want to delete this post? This will remove the video and all data permanently.")) return;
                setIsDeleting(true);
                try {
                  const res = await fetch(`/api/posts/${post.id}`, { method: "DELETE" });
                  const data = await res.json();
                  if (res.ok) {
                    deletedRef.current = true;
                    toast.success("Post deleted");
                    router.replace("/posts/create");
                    router.refresh();
                  } else {
                    toast.error(data.error || "Failed to delete");
                  }
                } catch {
                  toast.error("Failed to delete post");
                } finally {
                  setIsDeleting(false);
                }
              }}
            >
              <Trash2 className="mr-1.5 h-3.5 w-3.5" />
              {isDeleting ? "Deleting…" : "Delete"}
            </Button>
          </>
        }
      />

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
      {/* ─── The auto-edit publish hold (owner 2026-08-04) ──────────────────
          ABOVE the review outcome, and above the fold, for the same reason
          `ReviewOutcomePanel` was moved here: a creator opening a post that did
          not go out needs the WHY at the top, next to the badge that still says
          SCHEDULED next to a time that has already passed.

          `post.editGate` is derived server-side by `GET /api/posts/[id]` from
          the exact facts the worker and both sweeps act on, so this cannot
          disagree with the pipeline. It is `null` for every post that has
          nothing to say, which is why it renders unconditionally. */}
      <EditGateNotice surface={post.editGate} />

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
        <div className="surface-card overflow-hidden p-0 md:col-span-1">
          {/* The video well is an instrument screen — the display fill, the
              same in both themes. */}
          <div className="relative aspect-[9/16] bg-[var(--loud)]">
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
                <div className="flex h-full items-center justify-center">
                  <Video className="h-12 w-12 text-[var(--loud-muted)]" />
                </div>
              );
            })()}
          </div>
          {post.video && (
            <div className="border-t border-[var(--hairline)] p-3">
              <p className="truncate font-mono text-mono-data text-themed-muted">
                {post.video.filename}
              </p>
              <p className="mt-1 font-mono text-micro uppercase text-themed-dim">
                {fmtBytes(Number(post.video.sizeBytes))} · {post.video.mimeType}
              </p>
            </div>
          )}
          {canReplaceVideo && (
            <div className="border-t border-[var(--hairline)] p-3">
              <button
                onClick={() => setShowReplace(!showReplace)}
                className="flex w-full items-center justify-center gap-2 py-1.5 text-body-sm font-medium text-[var(--color-primary)] transition-opacity duration-state ease-state hover:opacity-80"
              >
                <Upload className="h-3.5 w-3.5" />
                Replace Video
              </button>
            </div>
          )}
        </div>

        {/* Post info */}
        <div className="md:col-span-2 space-y-4">
          {/* Caption & Script */}
          <section className="surface-card space-y-3 p-5">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <p className="font-mono text-micro uppercase text-themed-muted">Caption</p>
                {canEdit && !isEditingCaption && (
                  <button
                    onClick={() => {
                      setEditCaption(post.description ?? "");
                      setEditHashtags(post.hashtags ?? "");
                      setIsEditingCaption(true);
                    }}
                    className="flex items-center gap-1 text-body-sm text-themed-dim transition-colors duration-state ease-state hover:text-[var(--color-primary)]"
                  >
                    <Pencil className="h-3 w-3" />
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
                    className="glass-input w-full resize-none px-4 py-2.5 text-body focus:outline-none"
                    placeholder="Write your caption..."
                  />
                  <input
                    type="text"
                    value={editHashtags}
                    onChange={(e) => setEditHashtags(e.target.value)}
                    className="glass-input w-full px-4 py-2.5 font-mono text-body-sm focus:outline-none"
                    placeholder="#hashtags #here"
                  />
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="primary" onClick={handleSaveCaption} isLoading={isSavingCaption}>
                      <Save className="mr-1 h-3 w-3" />
                      Save
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setIsEditingCaption(false)}>
                      <X className="mr-1 h-3 w-3" />
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-body text-themed">
                    {post.description || <span className="italic text-themed-dim">No caption</span>}
                  </p>
                  {post.hashtags && (
                    // Handles, tags and tokens are the data voice, not links —
                    // Klein is reserved for action, selection, focus and links.
                    <p className="mt-2 font-mono text-mono-data text-themed-muted">{post.hashtags}</p>
                  )}
                </>
              )}
              {post.firstComment && (
                <div className="surface-secondary mt-3 border border-[var(--hairline)] p-2.5">
                  <p className="mb-1 font-mono text-micro uppercase text-themed-dim">First comment</p>
                  <p className="text-body-sm text-themed-muted">{post.firstComment}</p>
                </div>
              )}
              {post.script && (
                <div className="surface-secondary mt-3 border border-[var(--hairline)] p-2.5">
                  <p className="mb-1.5 font-mono text-micro uppercase text-themed-muted">Script</p>
                  <p className="whitespace-pre-wrap text-body-sm text-themed">{post.script}</p>
                </div>
              )}
            </div>

            {/* Time info */}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[var(--hairline)] pt-3">
              <div className="flex items-center gap-2 text-themed-muted">
                <CalendarDays className="h-4 w-4 shrink-0 text-themed-dim" />
                <span className="font-mono text-mono-data">
                  Scheduled {format(new Date(post.scheduledAt), "MMM d, yyyy · h:mm a")}
                </span>
              </div>
              <div className="flex items-center gap-2 text-themed-muted">
                <Clock className="h-4 w-4 shrink-0 text-themed-dim" />
                <span className="font-mono text-mono-data">Created {timeAgo(post.createdAt)}</span>
              </div>
              {canReschedule && (
                <button
                  onClick={() => {
                    setRescheduleDate(format(new Date(post.scheduledAt), "yyyy-MM-dd'T'HH:mm"));
                    setShowReschedule(!showReschedule);
                  }}
                  className="ml-auto flex items-center gap-1.5 text-body-sm font-medium text-[var(--color-primary)] transition-opacity duration-state ease-state hover:opacity-80"
                >
                  <CalendarDays className="h-3.5 w-3.5" />
                  {post.status === "FAILED" ? "Reschedule" : "Change Time"}
                </button>
              )}
            </div>

            {/* Reschedule panel */}
            {showReschedule && canReschedule && (
              <div className="flex items-center gap-3 border-t border-[var(--hairline)] pt-3">
                <DateTimePicker
                  value={rescheduleDate}
                  onChange={(v) => setRescheduleDate(v)}
                  min={format(new Date(), "yyyy-MM-dd'T'HH:mm")}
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
                  className="text-body-sm text-themed-dim transition-colors duration-state ease-state hover:text-themed"
                >
                  Cancel
                </button>
              </div>
            )}

            {/* Campaign */}
            {post.campaign && (
              <div className="flex items-center gap-2 pt-2">
                {/* rounded-full is a SHAPE here (a colour dot), not an edge step. */}
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: post.campaign.color }}
                />
                <Link
                  href={`/campaigns/${post.campaign.id}`}
                  className="text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
                >
                  {post.campaign.name}
                </Link>
              </div>
            )}
          </section>

          {/* Stats overview — one framed strip, hairline-divided. */}
          <div className="grid grid-cols-3 divide-x divide-[var(--hairline)] border border-[var(--hairline)] bg-[var(--surface)]">
            <StatCard bare icon={Eye} label="Views" value={fmtNumber(post.totalViews)} />
            <StatCard bare icon={Heart} label="Likes" value={fmtNumber(totalLikes)} />
            <StatCard bare icon={MessageCircle} label="Comments" value={fmtNumber(totalComments)} />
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
        <Panel
          title="Replace video"
          icon={Upload}
          action={
            <Tabs
              variant="segmented"
              label="Replacement source"
              value={replaceMode}
              onChange={(m) => setReplaceMode(m)}
              items={[
                { id: "upload" as const, label: "File upload" },
                { id: "drive" as const, label: "Google Drive" },
              ]}
            />
          }
        >
          {replaceMode === "upload" ? (
            <div>
              <label className="flex h-32 w-full cursor-pointer flex-col items-center justify-center border border-dashed border-[var(--border-strong)] transition-colors duration-state ease-state hover:border-[var(--color-primary)]">
                <Upload className="mb-2 h-8 w-8 text-themed-dim" />
                <span className="text-body text-themed-muted">Click to select video</span>
                <span className="mt-1 font-mono text-micro uppercase text-themed-dim">
                  MP4, MOV, AVI, WebM · max 500 MB
                </span>
                <input
                  type="file"
                  className="hidden"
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
                  <div className="mb-1 flex items-center justify-between font-mono text-micro uppercase text-themed-muted">
                    <span className="inline-flex items-center gap-2">
                      <RippleLoader
                        variant="inline"
                        hideLabel
                        color="current"
                        label="Uploading"
                        size={12}
                      />
                      Uploading
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums">{uploadProgress}%</span>
                      <button
                        type="button"
                        onClick={() => uploadAbortRef.current?.abort()}
                        aria-label="Cancel upload"
                        className="p-1 text-themed-dim transition-colors duration-state ease-state hover:text-themed"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden bg-[var(--surface-hover)]">
                    <div
                      className="h-full bg-[var(--color-primary)] transition-[width] duration-state ease-state"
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
                className="glass-input h-9 flex-1 px-3 font-mono text-body-sm focus:outline-none"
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
        </Panel>
      )}

      {/* ─── Revenue card ─────────────────────────────────────────────────── */}
      {post.revenue && post.revenue.total > 0 && (
        <Panel title="Estimated revenue" icon={DollarSign}>
          {/* CPM column renders only when the deal has a CPM component, so
              Base + Bonus (+ CPM) always sum to the Total shown. */}
          <div
            className={`grid divide-x divide-[var(--hairline)] border border-[var(--hairline)] ${
              (post.revenue.cpm ?? 0) > 0 ? "grid-cols-4" : "grid-cols-3"
            }`}
          >
            <StatCard bare label="Base payment" value={fmtMoney(post.revenue.base)} />
            <StatCard bare label="View bonus" value={fmtMoney(post.revenue.bonus)} />
            {(post.revenue.cpm ?? 0) > 0 && (
              <StatCard bare label="CPM" value={fmtMoney(post.revenue.cpm ?? 0)} />
            )}
            <StatCard
              bare
              label="Total"
              value={
                <span className="text-[var(--color-success)]">{fmtMoney(post.revenue.total)}</span>
              }
            />
          </div>
        </Panel>
      )}

      {/* ─── Publishing progress bar ─────────────────────────────────────── */}
      {post.status === "PUBLISHING" && (
        <Panel>
          <div className="mb-3 flex items-center gap-2.5">
            {/* Was an `animate-pulse` dot — an infinite loop the design-language
                audit fails. RippleLoader is the one sanctioned waiting mark and
                it already honours prefers-reduced-motion. */}
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Publishing"
              size={14}
            />
            <h2 className="text-heading-3 text-themed">Publishing in progress</h2>
          </div>
          {(() => {
            const total = post.targets.length;
            const done = post.targets.filter((t) =>
              PROGRESS_DONE_TARGET_STATUSES.has(t.status)
            ).length;
            const pct = total > 0 ? Math.round((done / total) * 100) : 0;
            return (
              <div>
                <div className="mb-1.5 flex justify-between font-mono text-micro uppercase text-themed-muted">
                  <span>{done} of {total} targets complete</span>
                  <span className="tabular-nums">{pct}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden bg-[var(--surface-hover)]">
                  <div
                    className="h-full bg-[var(--color-primary)] transition-[width] duration-reveal ease-state"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <p className="mt-2 text-body-sm text-themed-dim">
                  Updating live. You can leave this page and come back anytime.
                </p>
              </div>
            );
          })()}
        </Panel>
      )}

      {/* Reflect CURRENT state, not log history: once the post is fully
          PUBLISHED (or dead — CANCELLED/REJECTED), a historical ERROR log
          from a since-resolved transient failure must stop latching this
          notice. See lib/posts/session-invalidated.ts's
          isReconnectNoticeMootForPostStatus comment for the production
          scenario this guards. */}
      {!isReconnectNoticeMootForPostStatus(post.status) && (
        <AccountReconnectBanner logs={post.logs} />
      )}

      {/* ─── Platform breakdown ───────────────────────────────────────────── */}
      {post.targets.length === 0 ? (
        // A post with zero targets can never publish (the worker's
        // `targets.length > 0` precondition) — the same defect the status mark
        // above flags. Say so where the platforms would have been, and point at
        // the fix rather than rendering an empty frame.
        <EmptyState
          icon={Link2}
          title="No platforms yet"
          description="This post has no destination accounts, so it can't publish. Connect an account and add it to the post."
          action={{ label: "Go to Accounts", href: ACCOUNTS_SURFACE_PATH }}
        />
      ) : (
        <Panel title="Platform performance" bodyClassName="space-y-3">
          {post.targets.map((target) => {
            const views = target.metrics?.viewCount ?? target.viewCount ?? 0;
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
                className="surface-secondary flex flex-wrap items-center gap-x-4 gap-y-2 border border-[var(--hairline)] p-4"
              >
                {/* Platform icon + username. min-w-0 on mobile lets this
                    block (and the truncating handle inside it) shrink below
                    its content width instead of forcing the row to overflow;
                    sm:min-w-[160px] restores the original fixed floor once
                    there's room, so desktop is pixel-identical. */}
                <div className="flex items-center gap-2.5 min-w-0 sm:min-w-[160px]">
                  {(() => {
                    const platform = target.connectedAccount.platform.toUpperCase();
                    // Click-through to the live post — shared URL builder
                    // (lib/platform-display) covers IG / TikTok / YT / FB.
                    // Only PUBLISHED targets with a platformPostId link out;
                    // unpublished/failed targets stay plain text. The stored
                    // permalink (sync-time canonical URL) wins when present —
                    // IG's numeric Graph id can't construct a working URL (B3).
                    const postUrl =
                      target.status === "PUBLISHED" && target.platformPostId
                        ? getPlatformPostUrl(
                            platform,
                            target.platformPostId,
                            target.connectedAccount.username,
                            target.metrics?.permalinkUrl,
                          )
                        : null;
                    return (
                      <>
                        {/* Neutral plate in every theme, for every platform:
                            identity is carried by the GLYPH (structure), not by
                            four hand-mixed brand tints (decoration) — and it
                            retires the last `bg-white/10`, invisible on Day. */}
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]">
                          <PlatformIcon
                            platform={target.connectedAccount.platform}
                            className="h-4 w-4 text-themed-muted"
                          />
                        </div>
                        <div className="min-w-0">
                          {postUrl ? (
                            <a
                              href={postUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-mono-data text-themed transition-colors duration-state ease-state hover:text-[var(--color-primary)]"
                            >
                              <span className="truncate">@{target.connectedAccount.username}</span>
                              <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
                            </a>
                          ) : (
                            <p className="truncate font-mono text-mono-data text-themed">
                              @{target.connectedAccount.username}
                            </p>
                          )}
                          <p className="truncate font-mono text-micro uppercase text-themed-dim">
                            {target.connectedAccount.platform.toLowerCase()}
                          </p>
                        </div>
                      </>
                    );
                  })()}
                </div>

                {/* Per-target status — typographic, never a filled pill. */}
                <StatusMark status={target.status} />

                {/* EVERY FAILED target gets a reachable manual Retry.
                    A pending auto-retry now shows ALONGSIDE the button, not
                    instead of it.

                    This block used to HIDE Retry whenever `autoRetryAt` was in
                    the future, on the belief that a manual retry inside a "~24h
                    cap window" could never succeed. That belief was wrong:
                    `reached_active_user_cap` caps how many DISTINCT creators
                    may post through Ripple's TikTok app in 24h — a shared pool
                    whose slots free up continuously — so a retry now has the
                    same real (if modest) chance as the scheduled one. The owner
                    hit the cost of the old rule directly: three days of
                    failures and a row that offered nothing but a date.

                    It is still NOT the "Retry button on a state that can never
                    succeed" defect this repo shipped before, precisely because
                    this state CAN succeed. What honesty requires here is the
                    plain sentence below, not a disabled control that would
                    overclaim in the other direction. */}
                {target.status === "FAILED" && (
                  <div className="flex shrink-0 flex-col items-start gap-1">
                    <div className="flex items-center gap-2">
                      {target.autoRetryAt &&
                        new Date(target.autoRetryAt).getTime() > Date.now() && (
                          <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-micro uppercase text-[var(--color-warning)]">
                            <Clock className="h-3.5 w-3.5" />
                            Auto-retry{" "}
                            {format(new Date(target.autoRetryAt), "MMM d, h:mm a")}
                          </span>
                        )}
                      {/* Same endpoint as the planner slideout */}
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
                        <p className="font-mono text-micro text-themed-dim">
                          Ripple is retrying this automatically. The block is on the
                          platform&apos;s side, not your account, so retrying now may
                          not get through either.
                        </p>
                      )}
                  </div>
                )}

                {/* Metrics — flex-wrap lets views/likes/comments break onto
                    their own line rather than overflow the card; ml-auto
                    (desktop only) keeps them flush right exactly as before. */}
                <div className="flex flex-wrap items-center gap-3 font-mono text-mono-data tabular-nums text-themed-muted sm:ml-auto sm:gap-5">
                  <span className="flex items-center gap-1.5">
                    <Eye className="h-3.5 w-3.5 text-themed-dim" />
                    {fmtNumber(views)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Heart className="h-3.5 w-3.5 text-themed-dim" />
                    {fmtNumber(likes)}
                  </span>
                  <span className="flex items-center gap-1.5">
                    <MessageCircle className="h-3.5 w-3.5 text-themed-dim" />
                    {fmtNumber(comments)}
                  </span>
                </div>

                {/* Published time */}
                {target.publishedAt && (
                  <div className="shrink-0 font-mono text-micro uppercase text-themed-dim">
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
        </Panel>
      )}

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
        <Panel title="Warmup recordings" bodyClassName="space-y-3">
          {post.engagementSessions.map((session) => (
            <div key={session.id} className="overflow-hidden border border-[var(--hairline)]">
              <div className="surface-secondary flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 font-mono text-micro uppercase text-themed-muted">
                <span className="text-themed">@{session.connectedAccount.username}</span>
                <span aria-hidden="true" className="text-themed-dim">·</span>
                <span>{session.sessionType === "pre-post" ? "Pre-post" : "Post-post"}</span>
                <span aria-hidden="true" className="text-themed-dim">·</span>
                <span>{session.platform}</span>
              </div>
              <video
                src={session.recordingUrl}
                controls
                className="max-h-[400px] w-full bg-[var(--loud)]"
                preload="metadata"
              />
            </div>
          ))}
        </Panel>
      )}

      {/* ─── Comment thread ───────────────────────────────────────────────── */}
      <PostCommentThread scheduledPostId={post.id} />

      {/* ─── Activity log ──────────────────────────────────────────────────── */}
      {post.logs.length > 0 && (
        <Panel
          title="Activity log"
          icon={FileText}
          bodyClassName="divide-y divide-[var(--hairline)] border-y border-[var(--hairline)]"
        >
          {post.logs.map((log) => (
            <div key={log.id} className="flex items-start gap-3 py-2.5">
              {getLogIcon(log.level)}
              <div className="min-w-0 flex-1">
                <p className="text-body-sm text-themed-muted">{log.message}</p>
                <p className="mt-0.5 font-mono text-micro uppercase text-themed-dim">
                  {format(new Date(log.createdAt), "MMM d, h:mm:ss a")}
                </p>
              </div>
            </div>
          ))}
        </Panel>
      )}
    </div>
  );
}
