"use client";

/**
 * Creator dashboard — compact "Recent posts" module (redesign plan §5.1: the
 * old vertical PostCard list — "owner HATES it" — is retired). Pattern-
 * matched to the brand/community "Latest Posts" row layout
 * (app/brand/dashboard/LatestPostsSection.tsx: thumbnail w/ play glyph ·
 * caption · platform/@handle/age byline · right-aligned metrics) but stays
 * SELF-CONTAINED — it renders the `recentPosts` slice already returned by
 * GET /api/dashboard (no new fetch, no route/API change) — and scrolls in
 * place instead of paginating, per plan §1 "scroll-in-place modules".
 *
 * Reuses `PostCardProps`/`PostCardTarget` (the exact shape `/api/dashboard`
 * already returns) instead of redefining the type.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarClock, Clock, ImageOff, PlusCircle, Play } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Button } from "@/components/ui/Button";
import {
  TikTokIcon,
  InstagramIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { VideoThumbnail } from "@/components/posts/VideoThumbnail";
import { timeAgo } from "@/lib/relative-time";
import type { PostCardProps, PostCardTarget } from "@/components/posts/PostCard";
import { formatHandle } from "@/lib/platform-display";
import { formatCompactCount } from "@/lib/format-views";

/** Row visible-count before the module scrolls in place (plan §1). */
const VISIBLE_ROWS = 4;
/** Row height budget (thumbnail + padding) used to size the scroll viewport. */
const ROW_HEIGHT_PX = 76;

function fmtViews(n: number): string {
  if (n < 1_000) return n.toLocaleString();
  // Unit ladder, carry rule and B tier live in formatCompactCount
  // (lib/format-views.ts). A private ladder here printed "1000.0K" for 999,950.
  return formatCompactCount(n);
}

function primaryTarget(targets: PostCardTarget[]): PostCardTarget | null {
  return targets[0] ?? null;
}

function PlatformHandle({ target }: { target: PostCardTarget }) {
  const platform = target.connectedAccount.platform.toUpperCase();
  const username = target.connectedAccount.username;
  const cls = "h-3 w-3 shrink-0";
  if (platform === "TIKTOK") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-themed-muted">
        <TikTokIcon className={cls} />
        <span className="truncate">{formatHandle(username)}</span>
      </span>
    );
  }
  if (platform === "INSTAGRAM") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-instagram">
        <InstagramIcon className={cls} />
        <span className="truncate">{formatHandle(username)}</span>
      </span>
    );
  }
  if (platform === "YOUTUBE") {
    return (
      <span className="inline-flex min-w-0 items-center gap-1 font-medium text-[var(--chart-youtube)]">
        <YouTubeIcon className={cls} />
        <span className="truncate">{formatHandle(username)}</span>
      </span>
    );
  }
  return <span className="truncate font-medium">{formatHandle(username)}</span>;
}

function RecentPostRow({ post }: { post: PostCardProps }) {
  const router = useRouter();
  const target = primaryTarget(post.targets);
  // Best platform, never the sum of a cross-posted video's copies.
  const totalViews = post.targets.reduce((m, t) => Math.max(m, t.viewCount ?? 0), 0);
  const isScheduled = post.status === "SCHEDULED";

  const thumb = (
    <div className="relative h-16 w-12 shrink-0 overflow-hidden rounded-lg surface-secondary">
      {post.video?.id ? (
        <VideoThumbnail
          videoId={post.video.id}
          preloadedUrl={post.video.thumbnailUrl ?? undefined}
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center">
          <ImageOff className="h-4 w-4 text-themed-dim" />
        </div>
      )}
      {!isScheduled && (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <Play
            aria-hidden="true"
            className="h-4 w-4 text-[var(--loud-text)] drop-shadow"
            fill="currentColor"
          />
        </span>
      )}
    </div>
  );

  return (
    <li
      className="flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[var(--surface-hover)] cursor-pointer"
      onClick={(e) => {
        // Don't hijack a click on an inner link (e.g. a future "more" toggle).
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(`/posts/${post.id}`);
      }}
    >
      {thumb}

      <div className="min-w-0 flex-1">
        <p className="text-sm text-themed line-clamp-1">
          {post.description?.trim() ? (
            post.description
          ) : (
            <span className="text-themed-dim italic">
              {isScheduled ? "Planned post — no caption yet" : "No description"}
            </span>
          )}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px]">
          {target ? (
            <PlatformHandle target={target} />
          ) : (
            <span className="text-themed-dim">No platform yet</span>
          )}
          {isScheduled && post.scheduledAt ? (
            <span className="inline-flex items-center gap-1 text-themed-dim">
              <Clock className="h-2.5 w-2.5" />
              {new Date(post.scheduledAt).toLocaleString(undefined, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}
            </span>
          ) : post.scheduledAt && !post.scheduledAt.startsWith("1970-01-01") ? (
            <span className="text-themed-dim">· {timeAgo(post.scheduledAt)}</span>
          ) : null}
        </p>
      </div>

      <div className="shrink-0 text-right">
        {isScheduled ? (
          <span className="text-[11px] font-medium text-themed-dim uppercase tracking-wide">
            Scheduled
          </span>
        ) : (
          <>
            <p className="text-sm font-bold leading-tight tabular-nums text-themed">
              {fmtViews(totalViews)}
            </p>
            <p className="text-[10px] leading-tight text-themed-dim">views</p>
          </>
        )}
      </div>
    </li>
  );
}

export function RecentPostsCompact({ posts }: { posts: PostCardProps[] }) {
  if (posts.length === 0) {
    return (
      <Card className="p-5">
        <div className="text-center py-8">
          <CalendarClock className="h-8 w-8 text-themed-dim mx-auto mb-3" />
          <p className="text-sm text-themed-muted mb-1">No posts yet</p>
          <p className="text-xs text-themed-dim mb-4">
            Schedule your first post to see activity here
          </p>
          <Link href="/posts/create">
            <Button variant="primary" size="sm">
              <PlusCircle className="h-4 w-4 mr-2" />
              Create your first post
            </Button>
          </Link>
        </div>
      </Card>
    );
  }

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-themed">Recent posts</h2>
        <Link
          href="/posts/create"
          className="text-xs font-medium text-themed-dim hover:text-themed"
        >
          View all
        </Link>
      </div>
      <ul
        data-testid="recent-posts-scroll"
        className="space-y-1 overflow-y-auto"
        style={{ maxHeight: ROW_HEIGHT_PX * VISIBLE_ROWS }}
      >
        {posts.map((post) => (
          <RecentPostRow key={post.id} post={post} />
        ))}
      </ul>
    </Card>
  );
}
