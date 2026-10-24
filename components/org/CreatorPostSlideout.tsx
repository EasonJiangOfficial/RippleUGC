"use client";

/**
 * CreatorPostSlideout — one member post as a coach sees it: every stored metric,
 * the video's other platform copies, a views sparkline, and the feedback
 * thread with its composer.
 *
 * Owner, 2026-10-23: "I should be able to click on the post and it'll give me a
 * slideout of all the metrics on the post along with a feedback field, if I
 * enter feedback for a post it shuold notify the creator in their channel".
 *
 * Mounted by `CreatorVideosCard` and by the daily-target calendar. It owns its
 * fetches against contracts A (GET .../posts/[postId]) and B (POST
 * .../feedback); the parent owns only WHICH post is open and the ordered ids it
 * can step through (Prev/Next and ←/→).
 *
 * - The shadcn Sheet (`bg-[var(--surface)]`), not `components/ui/SlideoutPanel`
 *   (hard-coded light glass, deprecated for new surfaces).
 * - No inline player in v1: TikTok/Instagram embeds do not load and the play
 *   route rejects PLATFORM_POST. A poster plus "Watch on <Platform>".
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
} from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff } from "lucide-react";
import { Sheet, SheetContent, SheetTitle } from "@/components/shadcn/sheet";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { PlatformGlyph } from "@/components/marketplace/PlatformGlyph";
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
  | { kind: "ready"; data: PostDetailPayload };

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
  const base = postId
    ? `/api/org/members/${encodeURIComponent(creatorId)}/posts/${encodeURIComponent(postId)}`
    : null;

  // Load the open post. A closed sheet keeps its last state so it animates out
  // with its content instead of blanking.
  useEffect(() => {
    if (!base) return;
    const ctl = new AbortController();
    setDetail({ kind: "loading" });
    fetch(`${base}?orgKind=${orgKind}`, { signal: ctl.signal })
      .then(async (res) => {
        if (res.status === 404) return setDetail({ kind: "missing" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setDetail({ kind: "ready", data: (await res.json()) as PostDetailPayload });
      })
      .catch(() => {
        if (!ctl.signal.aborted) setDetail({ kind: "error" });
      });
    return () => ctl.abort();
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
    // Arrow keys belong to the caret while typing feedback.
    if ((e.target as HTMLElement).closest("textarea, input, select, [contenteditable='true']")) return;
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

  const data = detail.kind === "ready" ? detail.data : null;
  const title = data?.post.caption?.trim() || "Video";
  const navButton =
    "grid h-7 w-7 place-content-center rounded-md text-[var(--text-muted)] transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

  return (
    <Sheet open={postId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        aria-describedby={undefined}
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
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
          {detail.kind === "loading" ? (
            <div aria-busy="true" aria-label="Loading post" className="grid gap-6 sm:grid-cols-[15rem_minmax(0,1fr)]">
              <div className="aspect-[9/16] w-28 animate-pulse rounded-xl surface-secondary sm:w-full" />
              <div className="space-y-3">
                <div className="h-[8.5rem] animate-pulse rounded-xl surface-secondary" />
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
              <div className="grid gap-6 sm:grid-cols-[15rem_minmax(0,1fr)]">
                <PostAside data={data} />
                <div className="min-w-0 space-y-5">
                  <MetricsBlock post={data.post} />
                  {data.history[0] && <ViewsSparkline points={data.history[0].points} />}
                  <section aria-labelledby="post-feedback-heading" className="border-t border-themed pt-5">
                    <h3 id="post-feedback-heading" className="text-body-sm font-semibold text-themed">
                      Feedback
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
              </div>
            )
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function WatchLink({ platform, url }: { platform: string; url: string | null }) {
  if (!url) return <span className="text-label text-themed-dim">No public link</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-label font-medium text-[var(--color-primary)] hover:underline"
    >
      Watch on {platformDisplayName(platform)}
      <ExternalLink className="h-3 w-3" aria-hidden />
    </a>
  );
}

function PostAside({ data }: { data: PostDetailPayload }) {
  const { post, copies } = data;
  return (
    <aside className="flex min-w-0 gap-4 sm:flex-col">
      <div className="relative aspect-[9/16] w-28 shrink-0 overflow-hidden rounded-xl border border-themed surface-secondary sm:w-full">
        <PostThumbnail
          src={post.thumbnailUrl}
          healUrl={platformPostHealUrl(post.postId)}
          alt=""
          imgClassName="h-full w-full object-cover"
          fallback={
            <div className="flex h-full w-full items-center justify-center">
              <ImageOff className="h-6 w-6 text-themed-dim" aria-hidden />
            </div>
          }
        />
      </div>
      <div className="min-w-0 space-y-3">
        <WatchLink platform={post.platform} url={post.videoUrl} />
        {copies.length > 0 && (
          <div>
            <p className="text-micro uppercase text-themed-muted">Also posted on</p>
            <ul className="mt-1.5 space-y-2">
              {copies.map((c) => (
                <li key={c.postId} className="min-w-0">
                  <p className="flex min-w-0 items-center gap-1.5 text-body-sm text-themed">
                    <PlatformMark platform={c.platform} className="h-3 w-3" />
                    <span className="truncate">{formatHandle(c.username)}</span>
                  </p>
                  <p className="nums text-label text-themed-dim">
                    {formatCompactCount(c.metrics.views)} views · {formatCompactCount(c.metrics.likes)} likes ·{" "}
                    {formatCompactCount(c.metrics.comments)} comments
                  </p>
                  <WatchLink platform={c.platform} url={c.videoUrl} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}

function MetricsBlock({ post }: { post: PostDetailPayload["post"] }) {
  const m = post.metrics;
  const notSynced = post.viewsSyncedAt == null && m.views === 0;
  const count = (n: number) => (notSynced ? "—" : n.toLocaleString("en-US"));
  const cells: { label: string; value: string | null }[] = [
    { label: "Views", value: count(m.views) },
    { label: "Likes", value: count(m.likes) },
    { label: "Comments", value: count(m.comments) },
    { label: "Shares", value: m.shares == null ? null : count(m.shares) },
    { label: "Saves", value: m.saves == null ? null : count(m.saves) },
    { label: "Engagement", value: m.engagementRate == null ? "—" : fmtRatePct(m.engagementRate) },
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
    <div>
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-themed bg-[var(--glass-border)] sm:grid-cols-3">
        {cells.map((c) => (
          <div key={c.label} className="bg-[var(--surface)] px-3 py-2.5">
            <dt className="text-micro uppercase text-themed-muted">{c.label}</dt>
            <dd className="mt-1">
              {c.value == null ? (
                <span className="text-body-sm text-themed-dim">Not reported</span>
              ) : (
                <span className="nums text-heading-3 text-themed">{c.value}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-label text-themed-dim">{facts.join(" · ")}</p>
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
