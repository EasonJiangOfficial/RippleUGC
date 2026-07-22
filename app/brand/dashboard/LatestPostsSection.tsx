"use client";

/**
 * Brand dashboard — LATEST POSTS section.
 *
 * The brand's PlatformPosts newest-first, NOT de-duped per UnifiedVideo (a
 * video cross-posted to IG + TikTok renders as TWO rows by design — this feed
 * shows posting activity; the de-duped ranking lives in the Top-Videos card).
 * Reference layout per row: small video thumbnail (play glyph) · caption with
 * an inline "more" expander · platform icon + colored @handle · "· 18h ago" ·
 * right-aligned views (bold) + likes (muted). Header carries the "(N total)"
 * count; the footer is PAGE-BASED pagination (owner 2026-07-21) — Prev/Next
 * with a "1–5 of N" indicator over the server `nextOffset` cursor. The old
 * "View All N Posts" append-expand is gone (generic UX correction, all three
 * dashboards).
 *
 * State machine mirrors BrandTopVideos: a monotonic request id guards
 * against a slow earlier load resolving after a newer one; an INITIAL load
 * failing sets `error` (full-card error + Retry) while a PAGE-NAVIGATION
 * (Prev/Next) failure sets `pageError` (inline alert + retry, keeps the
 * visible rows).
 *
 * Client-safe: imports only React/lucide/framer-motion + client-safe types +
 * the chart-kit formatters (never a server module — `prisma` stays out of the
 * bundle).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { History, ImageOff, Loader2, Play } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import type {
  DashboardPlatform,
  LatestPost,
  LatestPostsPage,
} from "@/lib/community/dashboard-types";
import { timeAgo } from "@/lib/relative-time";
import { fmtCompact } from "@/app/community/dashboard/charts/chart-kit";
import { PostThumbnail } from "@/components/posts/PostThumbnail";
import { getPlatformVideoUrl } from "@/lib/platform-display";

/**
 * Fetch one page of latest posts. Injectable so tests (and future callers)
 * can stub the network; the default fetcher hits `/api/brand/latest-posts`.
 */
export type FetchLatestPosts = (args: {
  offset: number;
  limit: number;
}) => Promise<LatestPostsPage>;

/** Fixed page size (owner 2026-07-21: "keep them at like five posts"). Every
 * page — initial and Prev/Next navigations — uses this limit. */
const PAGE_SIZE = 5;

/**
 * Captions longer than this render truncated with the inline "more" expander.
 * A character threshold (not layout measurement) keeps the cutoff
 * deterministic across SSR/jsdom/browsers — scrollWidth probing is flaky in
 * tests and shifts with viewport width.
 */
const CAPTION_PREVIEW_CHARS = 90;

/** Default fetcher — the brand endpoint; throws on a non-2xx for the retry UI. */
const defaultFetchLatestPosts: FetchLatestPosts = async ({ offset, limit }) => {
  const params = new URLSearchParams({
    offset: String(offset),
    limit: String(limit),
  });
  const res = await fetch(`/api/brand/latest-posts?${params.toString()}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: "Request failed" }));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return (await res.json()) as LatestPostsPage;
};

interface LatestPostsSectionProps {
  /** Override the page fetcher (tests / the community dashboard, which points
   *  it at `/api/community/latest-posts`); defaults to the brand endpoint. */
  fetchLatestPosts?: FetchLatestPosts;
  /** Header subtitle — the community dashboard reframes the brand copy. */
  subtitle?: string;
  /**
   * Self-heal endpoint builder for a row's thumbnail, keyed by the
   * PlatformPost ROW id. The BRAND dashboard passes its lens-scoped route;
   * surfaces without one (community dashboard) omit it — broken thumbnails
   * fall straight to the placeholder (mirrors BrandTopVideos).
   */
  thumbnailHealUrl?: (postId: string) => string;
}

export function LatestPostsSection({
  fetchLatestPosts = defaultFetchLatestPosts,
  subtitle = "Newest posts on your campaigns · cross-platform copies listed separately",
  thumbnailHealUrl,
}: LatestPostsSectionProps) {
  const [posts, setPosts] = useState<LatestPost[]>([]);
  // 0-based offset of the CURRENT page's first row (drives the "X–Y of N"
  // indicator; "Prev" targets pageOffset − PAGE_SIZE).
  const [pageOffset, setPageOffset] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const requestIdRef = useRef(0);
  // Offset of the last attempted Prev/Next navigation — the inline retry target.
  const navOffsetRef = useRef(0);

  /**
   * Load ONE page at `offset` (replaces the visible rows). Error handling
   * splits by intent: the INITIAL load (mount / retry, `nav` unset) failing
   * sets `error` (full-card error + retry); a PAGE NAVIGATION (`nav: true`,
   * Prev/Next) failing sets `pageError` (inline, keeps the visible rows).
   */
  const load = useCallback(
    async (opts: { offset: number; nav?: boolean }) => {
      const reqId = ++requestIdRef.current;
      setIsLoading(true);
      if (opts.nav) {
        navOffsetRef.current = opts.offset;
        setPageError("");
      } else {
        setError("");
        setPageError("");
      }
      try {
        const page = await fetchLatestPosts({
          offset: opts.offset,
          limit: PAGE_SIZE,
        });
        if (reqId !== requestIdRef.current) return; // superseded by a newer load
        setPosts(page.posts);
        setPageOffset(opts.offset);
        setNextOffset(page.nextOffset);
        setTotal(page.total);
      } catch (err: unknown) {
        if (reqId !== requestIdRef.current) return;
        const message =
          err instanceof Error ? err.message : "Failed to load latest posts";
        if (opts.nav) setPageError(message);
        else setError(message);
      } finally {
        if (reqId === requestIdRef.current) setIsLoading(false);
      }
    },
    [fetchLatestPosts],
  );

  // One initial page-0 load on mount.
  useEffect(() => {
    void load({ offset: 0 });
    // `load` intentionally omitted — mount-only fetch, not on every cursor
    // mutation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pager bounds: "Prev" steps back one fixed-size page; "Next" follows the
  // server cursor. The indicator is 1-based inclusive ("1–5 of 578").
  const hasPrev = pageOffset > 0;
  const hasNext = nextOffset != null;
  const pagerLabel =
    posts.length > 0
      ? `${pageOffset + 1}–${pageOffset + posts.length}${
          total != null ? ` of ${total}` : ""
        }`
      : "";

  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
    >
      <Card className="p-5">
        <div className="mb-5 flex flex-wrap items-center gap-3 border-b border-themed pb-4">
          <History className="h-5 w-5 text-blue-500 dark:text-blue-400" />
          <div>
            <h2 className="text-base font-semibold text-themed">
              Latest Posts{" "}
              {total != null && (
                <span className="font-normal text-themed-dim">
                  ({total} total)
                </span>
              )}
            </h2>
            <p className="text-xs text-themed-dim">{subtitle}</p>
          </div>
        </div>

        {error ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <p className="text-sm text-themed-muted">{error}</p>
            <button
              type="button"
              onClick={() => void load({ offset: 0 })}
              className="mt-3 rounded-md surface-secondary px-3 py-1.5 text-xs font-medium text-themed hover:bg-[var(--surface-hover)]"
            >
              Retry
            </button>
          </div>
        ) : posts.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            {isLoading ? (
              <RippleLoader variant="inline" />
            ) : (
              <>
                <History className="mb-3 h-10 w-10 text-themed-dim" />
                <p className="text-sm text-themed-muted">
                  No posts yet. Posts appear here as your creators&apos;
                  content syncs.
                </p>
              </>
            )}
          </div>
        ) : (
          <>
            <ul className="space-y-1">
              {posts.map((p) => (
                <LatestPostRow
                  key={p.platformPostId}
                  post={p}
                  thumbnailHealUrl={thumbnailHealUrl}
                />
              ))}
            </ul>
            {pageError && (
              <div
                role="alert"
                className="mt-4 flex flex-wrap items-center justify-center gap-2 text-center"
              >
                <span className="text-xs text-themed-muted">{pageError}</span>
                <button
                  type="button"
                  onClick={() =>
                    void load({ offset: navOffsetRef.current, nav: true })
                  }
                  disabled={isLoading}
                  className="rounded-md surface-secondary px-2.5 py-1 text-xs font-medium text-themed hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  Retry
                </button>
              </div>
            )}
            {/* Prev/Next PAGE pagination over the server cursor (replaces the
                old "View All N Posts" append-expand). Hidden when everything
                fits on one page. */}
            {(hasPrev || hasNext) && (
              <div className="mt-4 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() =>
                    void load({
                      offset: Math.max(0, pageOffset - PAGE_SIZE),
                      nav: true,
                    })
                  }
                  disabled={isLoading || !hasPrev}
                  className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  Prev
                </button>
                <span
                  aria-label="Latest posts page"
                  className="inline-flex items-center gap-1.5 text-xs tabular-nums text-themed-dim"
                >
                  {isLoading && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  {pagerLabel}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (nextOffset != null)
                      void load({ offset: nextOffset, nav: true });
                  }}
                  disabled={isLoading || !hasNext}
                  className="rounded-lg surface-secondary px-3 py-1.5 text-xs font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-60"
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </Card>
    </motion.div>
  );
}

/**
 * Platform icon + colored @handle, inline — the same platform-token pattern as
 * the ranked-row PlatformInline / AccountHandle chips (IG .text-instagram,
 * TikTok --color-tiktok-accent, YT red, FB --chart-facebook). Falls back to the
 * platform NAME for legacy rows with no handle.
 */
function PlatformHandle({
  platform,
  username,
}: {
  platform: DashboardPlatform;
  username: string | null;
}) {
  const cls = "h-3 w-3 shrink-0";
  const text = username
    ? `@${username}`
    : platform === "TIKTOK"
      ? "TikTok"
      : platform === "INSTAGRAM"
        ? "Instagram"
        : platform === "FACEBOOK"
          ? "Facebook"
          : "YouTube";
  if (platform === "TIKTOK") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[var(--color-tiktok-accent)]">
        <TikTokIcon className={cls} />
        <span className="truncate">{text}</span>
      </span>
    );
  }
  if (platform === "INSTAGRAM") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-instagram">
        <InstagramIcon className={cls} />
        <span className="truncate">{text}</span>
      </span>
    );
  }
  if (platform === "FACEBOOK") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[var(--chart-facebook)]">
        <FacebookIcon className={cls} />
        <span className="truncate">{text}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex min-w-0 items-center gap-1 font-medium text-red-600 dark:text-red-400">
      <YouTubeIcon className={cls} />
      <span className="truncate">{text}</span>
    </span>
  );
}

/**
 * Caption with the inline "more" expander: long captions render a character
 *-bounded preview + a "more" toggle that expands the FULL caption in place
 * ("less" collapses it back). Short captions render whole, no toggle.
 */
function ExpandableCaption({ caption }: { caption: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const text = caption?.trim() ?? "";
  if (!text) {
    return <p className="text-sm text-themed-dim">No caption</p>;
  }
  const needsExpander = text.length > CAPTION_PREVIEW_CHARS;
  const shown =
    !needsExpander || expanded
      ? text
      : `${text.slice(0, CAPTION_PREVIEW_CHARS).trimEnd()}…`;
  return (
    <p className="text-sm text-themed">
      {shown}
      {needsExpander && (
        <>
          {" "}
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="font-medium text-themed-dim underline-offset-2 hover:text-themed hover:underline"
          >
            {expanded ? "less" : "more"}
          </button>
        </>
      )}
    </p>
  );
}

/**
 * One Latest-Posts row (reference layout): vertical thumbnail with a play
 * glyph · caption (+"more") over the platform-handle/age byline ·
 * right-aligned views (bold) + likes (muted).
 */
function LatestPostRow({
  post,
  thumbnailHealUrl,
}: {
  post: LatestPost;
  thumbnailHealUrl?: (postId: string) => string;
}) {
  // Post-or-nothing click-through (owner: "when I click on the thumbnails it
  // should go to the video"): permalink-first; unresolvable posts render a
  // plain non-link thumbnail, never a dead destination.
  const videoUrl = getPlatformVideoUrl(
    post.platform,
    post.platformPostId,
    post.username ?? "",
    post.permalinkUrl,
  );
  const thumb = (
    <div className="relative h-12 w-9 shrink-0 overflow-hidden rounded-lg surface-secondary">
      <PostThumbnail
        src={post.thumbnailUrl}
        healUrl={thumbnailHealUrl ? thumbnailHealUrl(post.postId) : null}
        alt={post.caption ?? "Post"}
        imgClassName="h-full w-full object-cover"
        fallback={
          <div className="flex h-full w-full items-center justify-center">
            <ImageOff className="h-4 w-4 text-themed-dim" />
          </div>
        }
      />
      <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <Play
          aria-hidden="true"
          className="h-4 w-4 text-white drop-shadow"
          fill="currentColor"
        />
      </span>
    </div>
  );
  return (
    <li className="flex items-center gap-2.5 rounded-xl px-2 py-1 transition-colors hover:bg-[var(--surface-hover)]">
      {videoUrl ? (
        <a
          href={videoUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Open this post on the platform"
          className="shrink-0 rounded-lg focus-visible:outline focus-visible:outline-2"
        >
          {thumb}
        </a>
      ) : (
        thumb
      )}

      {/* Caption (inline "more") + platform/@handle/age byline. */}
      <div className="min-w-0 flex-1">
        <ExpandableCaption caption={post.caption} />
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
          <PlatformHandle platform={post.platform} username={post.username} />
          {/* The data layer coalesces a missing postedAt to the Unix epoch —
              suppress the age for those legacy rows instead of rendering
              "56 years ago" (same guard as the Top-Videos ranked row). */}
          {!post.postedAt.startsWith("1970-01-01") && (
            <span className="text-themed-dim">· {timeAgo(post.postedAt)}</span>
          )}
        </p>
      </div>

      {/* Metrics — views dominant, likes quiet beneath. */}
      <div className="shrink-0 text-right">
        <p className="text-sm font-bold leading-tight tabular-nums text-themed">
          {fmtCompact(post.views)}
        </p>
        <p className="text-[10px] leading-tight text-themed-dim">views</p>
        <p className="mt-0.5 text-[11px] tabular-nums text-themed-muted">
          {fmtCompact(post.likes)} likes
        </p>
      </div>
    </li>
  );
}
