"use client";

/**
 * CreatorPostSlideout — one member video as a coach sees it: the opened copy
 * playing inside Ripple, the video's best-platform figures (max per count,
 * never a sum; the Videos card tile's figure), a per-platform breakdown, the opened copy's views
 * sparkline, and the feedback thread with its composer.
 *
 * Owner, 2026-10-23: "I should be able to click on the post and it'll give me a
 * slideout of all the metrics on the post along with a feedback field, if I
 * enter feedback for a post it shuold notify the creator in their channel".
 *
 * Owner, 2026-10-24, verbatim: "I should be able to play these videos on
 * ripple, why is this a differnet slideout component I swear theres already a
 * slideout component that shows this for isnpraitoni posts, just use that but
 * wihtout the add to planner thing". So the body IS the inspiration
 * composition, `components/inspiration/VideoDetailBody` (what
 * `VideoPreviewSlideout` mounts), with no planner UI of any kind: no actions,
 * no transcript, nothing from `AddToPlannerSlideout`. Its `insights` slot
 * carries this post's own metrics and the feedback composer (contract A is
 * org-gated; the inspiration insights route is not).
 *
 * Mounted by `CreatorVideosCard` and by the daily-target calendar. It owns its
 * fetches against contracts A (GET .../posts/[postId]) and B (POST
 * .../feedback); the player owns its probe against GET .../play. The parent
 * owns only WHICH post is open and the ordered ids it can step through
 * (Prev/Next and ←/→).
 *
 * - The shadcn Sheet (`bg-[var(--surface)]`), not `components/ui/SlideoutPanel`
 *   (hard-coded light glass, deprecated for new surfaces), widened to the
 *   inspiration panels' `sm:max-w-5xl` so the body goes two-column at `lg`.
 * - Inline player: IMAGE / CAROUSEL show the poster (nothing to play, no
 *   probe); YOUTUBE plays through the privacy-enhanced iframe (`EmbedFrame`,
 *   no probe); everything else is `InlineVideoPlayer` against the org play
 *   route (lib/org/post-playback.ts). "Open on <Platform>" appears only when
 *   playback fails; beside a working player the post is cited by a plain
 *   "View on <Platform>" text link in the facts line.
 * - Never watch time or reach: they are not stored.
 * - View-as (`readOnly`): no composer. The middleware 403s the POST anyway.
 * - One `crypto.randomUUID()` clientKey per submit: a failed send retries with
 *   the SAME key (the server replays, never double-sends); a success, or a
 *   different post, gets a fresh one.
 */
import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  Heart,
  ImageOff,
  MessageCircle,
  Share2,
  TrendingUp,
} from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/shadcn/sheet";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { EmbedFrame } from "@/components/posts/ReferenceVideoViewer";
import { VideoDetailBody } from "@/components/inspiration/VideoDetailBody";
import { COACH_PREPARING_WAIT_MS } from "@/components/inspiration/InlineVideoPlayer";
import { SectionLabel, STAT_TILE_SURFACE } from "@/components/inspiration/VideoInsightsPanel";
import { PlatformGlyph } from "@/components/marketplace/PlatformGlyph";
import { deriveEmbed } from "@/lib/planner/reference-video";
import { formatHandle, platformDisplayName } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";
import { fmtRatePct } from "@/app/community/dashboard/charts/chart-kit";
import type { DashboardPlatform } from "@/lib/community/dashboard-types";
import type {
  PostDetailPayload,
  PostFeedbackPayload,
  StoredDiscordStatus,
} from "@/lib/org/post-detail";
import type { FeedbackDiscordOutcome } from "@/lib/org/post-feedback";

/** lib/org/post-feedback.ts FEEDBACK_BODY_MAX (that module is server-only). */
const BODY_MAX = 2000;
/** The counter shows only within 200 characters of the cap. */
const COUNTER_FROM = BODY_MAX - 200;

/** Self-heal rung for a PlatformPost thumbnail; admits both org kinds' leaders. */
export function platformPostHealUrl(postId: string): string {
  return `/api/thumbnail?id=${encodeURIComponent(postId)}&type=PLATFORM_POST`;
}

/** Platform glyph, brand-tinted (TikTok/Instagram/Facebook draw in currentColor). */
export function PlatformMark({
  platform,
  className = "h-3.5 w-3.5",
}: {
  platform: string;
  className?: string;
}) {
  const tint =
    platform === "INSTAGRAM"
      ? "text-instagram"
      : platform === "FACEBOOK"
        ? "text-[var(--chart-facebook)]"
        : "text-themed";
  return (
    <span role="img" aria-label={platformDisplayName(platform)} className={`inline-flex shrink-0 ${tint}`}>
      <PlatformGlyph platform={platform as DashboardPlatform} className={className} />
    </span>
  );
}

/** "3 days ago"; "just now" under a minute ("0 seconds ago" reads broken). */
export function relativeAgo(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (Math.abs(Date.now() - d.getTime()) < 60_000) return "just now";
  return formatDistanceToNowStrict(d, { addSuffix: true });
}

type Tone = "success" | "warning" | "danger" | "muted";
const TONE: Record<Tone, string> = {
  success:
    "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]",
  warning:
    "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]",
  danger:
    "bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] text-[var(--color-danger)]",
  muted: "surface-secondary text-themed-muted",
};

type DeliveryStatus = StoredDiscordStatus | "PENDING";
const DELIVERY: Record<DeliveryStatus, { badge: string; tone: Tone }> = {
  SENT: { badge: "Sent", tone: "success" },
  NO_CHANNEL: { badge: "Not sent: no channel", tone: "warning" },
  NOT_CONNECTED: { badge: "Not sent: Discord not connected", tone: "warning" },
  FAILED: { badge: "Send failed", tone: "danger" },
  PENDING: { badge: "Pending", tone: "muted" },
};

/** What the coach reads after a send, per delivery status (contract B). */
export function deliveryMessage(
  outcome: FeedbackDiscordOutcome,
  creatorName?: string | null,
): string {
  switch (outcome.status) {
    case "SENT":
      return `Sent to ${creatorName?.trim() || "the creator"}'s Discord channel.`;
    case "NO_CHANNEL":
      return "Saved. Not sent: no Discord channel.";
    case "NOT_CONNECTED":
      return "Saved. Discord isn't connected.";
    case "FAILED":
      return `Saved. Discord send failed: ${outcome.error?.trim() || "unknown error"}`;
    default:
      return "Saved.";
  }
}

type Detail =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "missing" }
  /** `forPost` is the id this payload was FETCHED for (the prop, not the body). */
  | { kind: "ready"; data: PostDetailPayload; forPost: string };

/** Stills: nothing to play, so the player slot is the poster and nothing probes. */
const STILL_MEDIA = new Set(["IMAGE", "CAROUSEL", "CAROUSEL_ALBUM"]);

export interface CreatorPostSlideoutProps {
  creatorId: string;
  orgKind: "community" | "brand";
  /** PlatformPost ROW id; null = closed. */
  postId: string | null;
  /** The ids Prev/Next and ←/→ step through, in display order. */
  pageIds: readonly string[];
  onNavigate: (postId: string) => void;
  onClose: () => void;
  /** View-as: no feedback composer. */
  readOnly: boolean;
  /** For "Sent to <name>'s Discord channel." */
  creatorName?: string | null;
}

export function CreatorPostSlideout({
  creatorId,
  orgKind,
  postId,
  pageIds,
  onNavigate,
  onClose,
  readOnly,
  creatorName,
}: CreatorPostSlideoutProps) {
  const [detail, setDetail] = useState<Detail>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<FeedbackDiscordOutcome | null>(null);
  const [sendError, setSendError] = useState("");
  const clientKey = useRef("");
  const currentPost = useRef<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  currentPost.current = postId;
  // The post on screen: the open one, else (while the sheet animates out) the last.
  const shownPost = useRef<string | null>(null);
  if (postId) shownPost.current = postId;
  const base = postId
    ? `/api/org/members/${encodeURIComponent(creatorId)}/posts/${encodeURIComponent(postId)}`
    : null;

  // Load the open post. A closed sheet keeps its last state so it animates out
  // with its content instead of blanking.
  useEffect(() => {
    if (!base) return;
    const ctl = new AbortController();
    setDetail({ kind: "loading" });
    const forPost = postId!;
    fetch(`${base}?orgKind=${orgKind}`, { signal: ctl.signal })
      .then(async (res) => {
        if (res.status === 404) return setDetail({ kind: "missing" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setDetail({ kind: "ready", data: (await res.json()) as PostDetailPayload, forPost });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setDetail({ kind: "error" });
      });
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `base` encodes postId.
  }, [base, orgKind, attempt]);

  // A different post starts a fresh composer.
  useEffect(() => {
    setDraft("");
    setResult(null);
    setSendError("");
    clientKey.current = crypto.randomUUID();
  }, [postId]);

  // On a phone the composer sits at the fold, so the outcome of a send would
  // land just out of sight. Bring it into view (jsdom has no scrollIntoView).
  const outcomeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (result || sendError) outcomeRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [result, sendError]);

  const index = postId ? pageIds.indexOf(postId) : -1;
  const prevId = index > 0 ? pageIds[index - 1] : null;
  const nextId = index >= 0 && index < pageIds.length - 1 ? pageIds[index + 1] : null;

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Arrow keys belong to the caret while typing feedback, and to the native
    // seek of a focused <video>.
    if ((e.target as HTMLElement).closest("textarea, input, select, video, [contenteditable='true']")) return;
    if (e.key === "ArrowLeft" && prevId) {
      e.preventDefault();
      onNavigate(prevId);
    } else if (e.key === "ArrowRight" && nextId) {
      e.preventDefault();
      onNavigate(nextId);
    }
  }

  async function send() {
    const body = draft.trim();
    if (!base || !body || sending) return;
    const forPost = postId;
    setSending(true);
    setSendError("");
    setResult(null);
    try {
      const res = await fetch(`${base}/feedback?orgKind=${orgKind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body, clientKey: clientKey.current }),
      });
      const json = (await res.json().catch(() => null)) as {
        feedback?: PostFeedbackPayload;
        discord?: FeedbackDiscordOutcome;
        error?: string;
      } | null;
      if (!res.ok || !json?.feedback || !json.discord) {
        throw new Error(json?.error || "Couldn't send feedback. Try again.");
      }
      if (currentPost.current !== forPost) return;
      const saved = json.feedback;
      setDetail((d) =>
        d.kind === "ready"
          ? {
              ...d,
              data: {
                ...d.data,
                feedback: [saved, ...d.data.feedback.filter((f) => f.id !== saved.id)],
              },
            }
          : d,
      );
      setResult(json.discord);
      setDraft("");
      clientKey.current = crypto.randomUUID();
    } catch (err: unknown) {
      if (currentPost.current === forPost) {
        setSendError(err instanceof Error ? err.message : "Couldn't send feedback. Try again.");
      }
    } finally {
      setSending(false);
    }
  }

  // A payload fetched for a different post than the one on screen is stale
  // (the render between a Prev/Next and the load effect): show the skeleton,
  // never the old post's player probing under the new post's key.
  const data =
    detail.kind === "ready" && detail.forPost === shownPost.current ? detail.data : null;
  const loading = detail.kind === "loading" || (detail.kind === "ready" && !data);
  /** The row id the open payload was fetched for: the body's key and play route. */
  const shownId = shownPost.current ?? "";
  const title = data?.post.caption?.trim() || "Video";
  const navButton =
    "grid h-7 w-7 place-content-center rounded-md text-[var(--text-muted)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

  return (
    <Sheet open={postId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        aria-describedby={undefined}
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl"
        onOpenAutoFocus={() => {
          // Radix fires this before it moves focus in, so this is the opener.
          opener.current = document.activeElement as HTMLElement | null;
        }}
        onCloseAutoFocus={(e) => {
          // With no Radix Trigger the default would drop focus on <body>.
          e.preventDefault();
          if (opener.current?.isConnected) opener.current.focus();
        }}
        onKeyDown={onKeyDown}
      >
        <header className="shrink-0 border-b border-themed px-5 py-4 pr-28 sm:px-6 sm:pr-28">
          <SheetTitle className="line-clamp-2 break-words">{title}</SheetTitle>
          {data && (
            <p className="mt-1 flex min-w-0 items-center gap-1.5 text-label text-themed-dim">
              <PlatformMark platform={data.post.platform} className="h-3 w-3" />
              <span className="truncate">{formatHandle(data.post.username)}</span>
              {index >= 0 && pageIds.length > 1 && (
                <span className="nums shrink-0">
                  · {index + 1} of {pageIds.length}
                </span>
              )}
            </p>
          )}
          <div className="absolute right-12 top-3 flex items-center gap-0.5">
            <button
              type="button"
              aria-label="Previous video"
              disabled={!prevId}
              onClick={() => prevId && onNavigate(prevId)}
              className={navButton}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next video"
              disabled={!nextId}
              onClick={() => nextId && onNavigate(nextId)}
              className={navButton}
            >
              <ChevronRight className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          {loading ? (
            <div
              aria-busy="true"
              aria-label="Loading post"
              className="flex flex-col gap-5 lg:flex-row lg:items-start"
            >
              <div className="mx-auto aspect-[9/16] max-h-[70vh] w-full animate-pulse rounded-xl surface-secondary lg:w-[280px] lg:shrink-0" />
              <div className="min-w-0 flex-1 space-y-3">
                <div className="h-3 w-24 animate-pulse rounded-sm surface-secondary" />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {Array.from({ length: 6 }, (_, i) => (
                    <div key={i} className="h-[3.25rem] animate-pulse rounded-lg surface-secondary" />
                  ))}
                </div>
                <div className="h-4 w-1/2 animate-pulse rounded-sm surface-secondary" />
                <div className="h-14 animate-pulse rounded-lg surface-secondary" />
              </div>
            </div>
          ) : detail.kind === "missing" ? (
            <p className="text-body-sm text-themed-muted">This post is no longer available</p>
          ) : detail.kind === "error" ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <p className="text-body-sm text-themed-muted">Couldn&apos;t load this post.</p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="rounded-md surface-secondary px-3 py-1.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                Retry
              </button>
            </div>
          ) : (
            data && (
              <VideoDetailBody
                key={shownId}
                id={shownId}
                platform={data.post.platform}
                posterUrl={data.post.thumbnailUrl}
                postUrl={data.post.videoUrl ?? undefined}
                player={postPlayer(data.post)}
                playUrl={`/api/org/members/${encodeURIComponent(creatorId)}/posts/${encodeURIComponent(
                  shownId,
                )}/play?orgKind=${orgKind}`}
                preparingWaitMs={COACH_PREPARING_WAIT_MS}
                insights={
                  <div className="space-y-5">
                    <MetricsBlock post={data.post} combined={data.combined} />
                    {data.history[0] && (
                      <div className="border-t border-themed pt-4">
                        <ViewsSparkline points={data.history[0].points} />
                      </div>
                    )}
                    <ByPlatform post={data.post} copies={data.copies} />
                    <section aria-labelledby="post-feedback-heading" className="border-t border-themed pt-4">
                      <h3 id="post-feedback-heading">
                        <SectionLabel>Feedback</SectionLabel>
                      </h3>
                      {!readOnly && (
                        <div className="mt-2">
                          {!data.discord.channelMapped && (
                            <p className="mb-2 text-label text-themed-muted">
                              No Discord channel for this creator.{" "}
                              <Link
                                href={`/${orgKind}/alerts`}
                                className="font-medium text-[var(--color-primary)] hover:underline"
                              >
                                Map one
                              </Link>
                            </p>
                          )}
                          <div className="flex items-end gap-2">
                            <textarea
                              value={draft}
                              onChange={(e) => setDraft(e.target.value)}
                              maxLength={BODY_MAX}
                              rows={2}
                              placeholder={
                                creatorName?.trim()
                                  ? `Feedback for ${creatorName.trim().split(/\s+/)[0]}…`
                                  : "Feedback for the creator…"
                              }
                              aria-label="Feedback"
                              className="glass-input max-h-48 min-h-[3.75rem] min-w-0 flex-1 resize-none px-3 py-[7px] text-sm leading-5"
                              style={{ fieldSizing: "content" } as CSSProperties}
                            />
                            <button
                              type="button"
                              onClick={() => void send()}
                              disabled={!draft.trim() || sending}
                              className="inline-flex h-9 shrink-0 items-center rounded-control bg-[var(--color-primary)] px-3 text-sm font-medium text-[var(--color-primary-foreground)] transition-colors duration-state ease-state hover:bg-[var(--color-primary-hover)] disabled:opacity-40"
                            >
                              {sending ? "Sending…" : "Send"}
                            </button>
                          </div>
                          {draft.length >= COUNTER_FROM && (
                            <p className="mt-1 text-right text-xs tabular-nums text-themed-dim">
                              {draft.length}/{BODY_MAX}
                            </p>
                          )}
                          <div ref={outcomeRef}>
                            {sendError && (
                              <p role="alert" className="mt-2 text-label text-[var(--color-danger)]">
                                {sendError}
                              </p>
                            )}
                            {result && (
                              <p
                                role="status"
                                className={`mt-2 inline-flex rounded-md px-2 py-1 text-label ${
                                  TONE[DELIVERY[result.status]?.tone ?? "muted"]
                                }`}
                              >
                                {deliveryMessage(result, creatorName)}
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                      <FeedbackHistory feedback={data.feedback} />
                    </section>
                  </div>
                }
              />
            )
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** "View on <Platform>": the plain citation link to the original post (no URL, no link). */
function ViewOnLink({ platform, url }: { platform: string; url: string | null }) {
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-[var(--link)] hover:underline"
    >
      View on {platformDisplayName(platform)}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </a>
  );
}

/** The poster, healing through /api/thumbnail, for a still or a failed embed. */
function PostPoster({ post }: { post: PostDetailPayload["post"] }) {
  return (
    <PostThumbnail
      src={post.thumbnailUrl}
      healUrl={platformPostHealUrl(post.postId)}
      alt=""
      imgClassName="h-full w-full object-contain"
      fallback={
        <div className="flex h-full w-full items-center justify-center">
          <ImageOff className="h-6 w-6 text-[color-mix(in_srgb,#ffffff_50%,transparent)]" aria-hidden />
        </div>
      }
    />
  );
}

/**
 * The player slot. A still has nothing to play; YouTube plays through the
 * privacy-enhanced iframe; `undefined` lets `VideoDetailBody` mount
 * `InlineVideoPlayer` against the org play route.
 */
function postPlayer(post: PostDetailPayload["post"]) {
  if (STILL_MEDIA.has((post.mediaType ?? "").toUpperCase())) {
    return (
      <div className="h-full w-full" data-testid="post-still-poster">
        <PostPoster post={post} />
      </div>
    );
  }
  if (post.platform === "YOUTUBE") {
    return (
      <EmbedFrame
        embed={deriveEmbed({ platform: post.platform, videoUrl: post.videoUrl })}
        snapshot={{
          title: post.caption,
          thumbnailUrl: post.thumbnailUrl,
          videoUrl: post.videoUrl,
          postUrl: post.videoUrl,
          platform: post.platform,
          createdAt: post.postedAt,
        }}
        externalUrl={post.videoUrl}
      />
    );
  }
  return undefined;
}

const PLATFORM_ORDER = ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"];
const platformRank = (p: string) => {
  const i = PLATFORM_ORDER.indexOf(p);
  return i === -1 ? PLATFORM_ORDER.length : i;
};

/**
 * Every platform copy of the video, the opened one included, each with its
 * own counts (owner 2026-10-28: the block is the video, not one platform).
 * Only when the video went out on more than one; the opened copy carries no
 * link here, because the facts line above already cites it.
 */
function ByPlatform({
  post,
  copies,
}: {
  post: PostDetailPayload["post"];
  copies: PostDetailPayload["copies"];
}) {
  if (copies.length === 0) return null;
  const rows = [
    { postId: post.postId, platform: post.platform, username: post.username, videoUrl: null, metrics: post.metrics },
    ...copies,
  ].sort((a, b) => platformRank(a.platform) - platformRank(b.platform));
  return (
    <div className="space-y-2 border-t border-themed pt-4" data-testid="post-by-platform">
      <SectionLabel>By platform</SectionLabel>
      <ul className="space-y-2">
        {rows.map((c) => (
          <li key={c.postId} className={`min-w-0 ${STAT_TILE_SURFACE}`}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="flex min-w-0 items-center gap-1.5 text-sm text-themed">
                <PlatformMark platform={c.platform} className="h-3 w-3" />
                <span className="truncate">{formatHandle(c.username)}</span>
              </p>
              <span className="text-xs">
                <ViewOnLink platform={c.platform} url={c.videoUrl} />
              </span>
            </div>
            <p className="nums mt-0.5 text-xs text-themed-dim">
              {formatCompactCount(c.metrics.views)} views · {formatCompactCount(c.metrics.likes)} likes ·{" "}
              {formatCompactCount(c.metrics.comments)} comments
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Performance: the VIDEO's best-platform figures (`combined`: max per count,
 * never a sum; the same figure as the Videos card tile) when it went out on more than one, else this
 * post's own counts.
 */
function MetricsBlock({
  post,
  combined,
}: {
  post: PostDetailPayload["post"];
  combined: PostDetailPayload["combined"];
}) {
  const m = combined ?? post.metrics;
  const notSynced = post.viewsSyncedAt == null && m.views === 0;
  const count = (n: number) => (notSynced ? "—" : n.toLocaleString("en-US"));
  const icon = "mr-1 inline-block h-3 w-3 align-[-2px]";
  const cells: { label: string; icon: ReactNode; value: string | null }[] = [
    { label: "Views", icon: <Eye className={icon} aria-hidden />, value: count(m.views) },
    { label: "Likes", icon: <Heart className={icon} aria-hidden />, value: count(m.likes) },
    { label: "Comments", icon: <MessageCircle className={icon} aria-hidden />, value: count(m.comments) },
    {
      label: "Shares",
      icon: <Share2 className={icon} aria-hidden />,
      value: m.shares == null ? null : count(m.shares),
    },
    {
      label: "Saves",
      icon: <Bookmark className={icon} aria-hidden />,
      value: m.saves == null ? null : count(m.saves),
    },
    {
      label: "Engagement",
      icon: <TrendingUp className={icon} aria-hidden />,
      value: m.engagementRate == null ? "—" : fmtRatePct(m.engagementRate),
    },
  ];
  const facts = [
    `Posted ${format(new Date(post.postedAt), "MMM d, yyyy")}`,
    notSynced
      ? "Metrics not synced yet"
      : post.viewsSyncedAt
        ? `Synced ${relativeAgo(post.viewsSyncedAt)}`
        : null,
    post.importedPost ? `Imported from ${platformDisplayName(post.platform)}` : null,
  ].filter(Boolean);
  return (
    <div className="space-y-2" data-testid="post-performance">
      <SectionLabel>Performance</SectionLabel>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cells.map((c) => (
          // dt before dd in the DOM (the pair reads label, value); the value
          // paints on top, as StatTile's does.
          <div key={c.label} className={`flex min-w-0 flex-col-reverse gap-0.5 ${STAT_TILE_SURFACE}`}>
            <dt className="truncate text-[10px] text-themed-dim">
              {c.icon}
              {c.label}
            </dt>
            <dd className="min-w-0">
              {c.value == null ? (
                <span className="text-sm text-themed-dim">Not reported</span>
              ) : (
                <span className="nums block truncate text-sm font-semibold text-themed">{c.value}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <p className="flex flex-wrap items-center gap-x-1 text-xs text-themed-dim">
        <span>{facts.join(" · ")}</span>
        {post.videoUrl && (
          <>
            <span aria-hidden>·</span>
            <ViewOnLink platform={post.platform} url={post.videoUrl} />
          </>
        )}
      </p>
    </div>
  );
}

/** The post's PostViewSnapshot series. Under two points there is no line to draw. */
function ViewsSparkline({ points }: { points: readonly { capturedAt: string; views: number }[] }) {
  if (points.length < 2) return null;
  const W = 320;
  const H = 56;
  const ts = points.map((p) => Date.parse(p.capturedAt));
  const vs = points.map((p) => p.views);
  const t0 = ts[0];
  const t1 = ts[ts.length - 1];
  const lo = Math.min(...vs);
  const hi = Math.max(...vs);
  const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * W);
  const y = (v: number) => (hi === lo ? H / 2 : H - 2 - ((v - lo) / (hi - lo)) * (H - 4));
  const line = points.map((p, i) => `${x(ts[i]).toFixed(1)},${y(p.views).toFixed(1)}`).join(" ");
  const gain = vs[vs.length - 1] - vs[0];
  return (
    <figure data-testid="views-sparkline">
      <figcaption className="flex items-baseline justify-between gap-2">
        <span className="text-micro uppercase text-themed-muted">Views over time</span>
        <span className="nums text-label text-themed">
          {gain >= 0 ? "+" : "−"}
          {formatCompactCount(Math.abs(gain))}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-2 h-14 w-full"
        role="img"
        aria-label={`Views over time, ${gain >= 0 ? "up" : "down"} ${formatCompactCount(Math.abs(gain))}`}
      >
        <polygon
          points={`0,${H} ${line} ${W},${H}`}
          fill="color-mix(in srgb, var(--color-primary) 10%, transparent)"
        />
        <polyline
          points={line}
          fill="none"
          stroke="var(--color-primary)"
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="mt-1 flex justify-between text-label text-themed-dim">
        <span>{format(new Date(t0), "MMM d")}</span>
        <span>{format(new Date(t1), "MMM d")}</span>
      </div>
    </figure>
  );
}

function FeedbackHistory({ feedback }: { feedback: readonly PostFeedbackPayload[] }) {
  if (feedback.length === 0) {
    return <p className="mt-3 text-body-sm text-themed-muted">No feedback yet.</p>;
  }
  return (
    <ul className="mt-3 space-y-1.5" aria-label="Feedback history">
      {feedback.map((f) => {
        const d = DELIVERY[f.discordStatus ?? "PENDING"];
        return (
          <li key={f.id} className="rounded-lg surface-secondary px-3 py-2">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-themed-dim">
              <span className="font-medium text-themed">{f.authorName || "Team"}</span>
              <span aria-hidden>·</span>
              <time dateTime={f.createdAt} title={new Date(f.createdAt).toLocaleString()}>
                {relativeAgo(f.createdAt)}
              </time>
              <span className={`rounded-full px-2 py-0.5 font-medium ${TONE[d.tone]}`}>{d.badge}</span>
            </div>
            <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-themed">{f.body}</p>
          </li>
        );
      })}
    </ul>
  );
}
