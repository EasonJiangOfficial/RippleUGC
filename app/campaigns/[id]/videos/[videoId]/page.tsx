"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { StatCard } from "@/components/ui/StatCard";
import { Badge } from "@/components/ui/Badge";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { format } from "date-fns";
import { UnlinkButton } from "@/components/campaigns/UnlinkButton";
import { ViewsOverTimeChart, type ViewHistorySeriesInput } from "@/components/posts/ViewsOverTimeChart";
import { getPlatformPostUrl } from "@/lib/platform-display";
import {
  selfHealingThumbUrl,
  loadedTerminalThumbPixel,
} from "@/lib/inspiration/thumbnail-proxy";
// Canonical TikTok glyph (map §3A #8) — this file used to carry its own
// byte-identical copy. The canonical module exports icons, not a
// platform→icon dispatcher, so the switch below stays local.
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import {
  ArrowLeft,
  Eye,
  Heart,
  MessageCircle,
  CalendarDays,
  Video,
  Instagram,
  Youtube,
  Link2,
  ExternalLink,
} from "lucide-react";

// ─── Types ──────────────────────────────────────────────────────────────────

interface VideoPost {
  readonly id: string;
  readonly platform: string;
  readonly platformPostId: string;
  readonly caption: string | null;
  readonly mediaUrl: string | null;
  /** Canonical post URL captured at sync time — preferred over URL
   *  construction (B3). Optional for older cached payloads. */
  readonly permalinkUrl?: string | null;
  readonly mediaType: string | null;
  readonly viewCount: number;
  readonly likeCount: number;
  readonly commentCount: number;
  readonly postedAt: string;
  readonly username: string;
  readonly linkId?: string;
  readonly unifiedVideoId?: string;
}

interface VideoDetail {
  readonly id: string;
  readonly type: "unified" | "standalone";
  readonly label: string | null;
  readonly posts: readonly VideoPost[];
  readonly totalViews: number;
  readonly totalLikes: number;
  readonly totalComments: number;
  readonly caption: string | null;
  readonly mediaUrl: string | null;
  readonly postedAt: string | null;
  readonly campaign: {
    readonly id: string;
    readonly name: string;
    readonly color: string;
  };
}

// ─── Icons ──────────────────────────────────────────────────────────────────

/**
 * Platform icon for a posted video. Handles all 3 platforms — a YouTube
 * post must NOT fall through to the TikTok icon.
 */
function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  const p = platform.toUpperCase();
  if (p === "INSTAGRAM") {
    return <Instagram className={className} />;
  }
  if (p === "YOUTUBE") {
    return <Youtube className={className} />;
  }
  return <TikTokIcon className={className} />;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * V2.1 card: `.surface-card` (globals.css) — raised bg + 1px hairline, radius
 * 0, flat. shadcn's `Card` still ships `rounded-xl ... shadow`, the blur
 * shadow the spec kills.
 */
const CARD = "surface-card";
const SUBPANEL = "surface-secondary border border-[var(--hairline)]";

function fmtNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function PostedVideoDetailPage() {
  const { id: campaignId, videoId } = useParams<{ id: string; videoId: string }>();
  const router = useRouter();

  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [thumbBroken, setThumbBroken] = useState(false);
  const [viewHistory, setViewHistory] = useState<ViewHistorySeriesInput[]>([]);
  const [viewHistoryLoading, setViewHistoryLoading] = useState(true);

  const fetchVideo = useCallback(async () => {
    if (!campaignId || !videoId) return;
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/videos/${videoId}`);
      if (!res.ok) {
        router.push(`/campaigns/${campaignId}`);
        return;
      }
      setVideo(await res.json());
    } catch {
      router.push(`/campaigns/${campaignId}`);
    } finally {
      setIsLoading(false);
    }
  }, [campaignId, videoId, router]);

  const fetchViewHistory = useCallback(async () => {
    if (!campaignId || !videoId) return;
    try {
      const res = await fetch(`/api/campaigns/${campaignId}/videos/${videoId}/view-history`);
      if (!res.ok) return;
      const data = await res.json();
      setViewHistory(Array.isArray(data.series) ? data.series : []);
    } catch {
      // Non-fatal — the chart just shows its empty state.
    } finally {
      setViewHistoryLoading(false);
    }
  }, [campaignId, videoId]);

  useEffect(() => {
    fetchVideo();
    fetchViewHistory();
  }, [fetchVideo, fetchViewHistory]);

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (!video) return null;

  // Route the thumbnail through the self-heal /api/thumbnail proxy: the
  // representative post's mediaUrl is an ephemeral IG/TikTok CDN URL that
  // expires in hours. Key the heal by a real PlatformPost id (video.id can be a
  // UnifiedVideo id for matched videos, so derive from the post carrying media).
  const thumbPost =
    video.posts.find((p) => p.mediaUrl === video.mediaUrl) ??
    video.posts.find((p) => p.mediaUrl) ??
    null;
  const healedThumbUrl = selfHealingThumbUrl(
    thumbPost?.id ?? video.id,
    "PLATFORM_POST",
    thumbPost?.mediaUrl ?? video.mediaUrl,
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {/* Back + Header */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => router.back()}
          className="flex items-center gap-2 text-themed-muted hover:text-themed transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span className="text-body-sm">Back</span>
        </button>
        <div className="flex items-center gap-2">
          <Badge variant="success">PUBLISHED</Badge>
          {video.type === "unified" && video.posts.length > 1 && (
            <Badge variant="default">
              <Link2 className="mr-1 h-3 w-3" />
              Matched
            </Badge>
          )}
        </div>
      </div>

      {/* ─── Top section: Thumbnail + Info ──────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Video thumbnail */}
        <div className={`overflow-hidden md:col-span-1 ${CARD}`}>
          <div className="relative aspect-[9/16] bg-[var(--surface-secondary)]">
            {healedThumbUrl && !thumbBroken ? (
              <img
                src={healedThumbUrl}
                alt={video.caption || "Video thumbnail"}
                onError={() => setThumbBroken(true)}
                onLoad={(e) => {
                  if (loadedTerminalThumbPixel(e.currentTarget))
                    setThumbBroken(true);
                }}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="flex h-full items-center justify-center">
                <Video className="h-12 w-12 text-themed-muted" />
              </div>
            )}
          </div>
        </div>

        {/* Video info */}
        <div className="md:col-span-2 space-y-4">
          {/* Caption */}
          <div className={`p-5 ${CARD}`}>
            <div className="space-y-3">
              <p className="text-body leading-relaxed text-themed">
                {video.caption || <span className="italic text-themed-muted">No caption</span>}
              </p>

              {/* Time + Campaign info */}
              <div className="flex flex-wrap items-center gap-4 border-t border-[var(--hairline)] pt-3">
                {video.postedAt && (
                  <div className="flex items-center gap-2 text-body-sm text-themed-muted">
                    <CalendarDays className="h-4 w-4 shrink-0" />
                    <span className="font-mono tabular-nums">Posted: {format(new Date(video.postedAt), "MMM d, yyyy · h:mm a")}</span>
                  </div>
                )}
              </div>

              {/* Campaign link */}
              <div className="flex items-center gap-2 pt-2">
                <span
                  aria-hidden="true"
                  className="h-3 w-1 shrink-0"
                  style={{ backgroundColor: video.campaign.color }}
                />
                <Link
                  href={`/campaigns/${video.campaign.id}`}
                  className="text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
                >
                  {video.campaign.name}
                </Link>
              </div>
            </div>
          </div>

          {/* Stats overview */}
          {/* ui/StatCard — the one metric tile, replacing three hand-rolled
              centred plates that set the figure in the UI face. */}
          <div className="grid grid-cols-3 gap-3">
            <StatCard label="Views" value={fmtNumber(video.totalViews)} icon={Eye} />
            <StatCard label="Likes" value={fmtNumber(video.totalLikes)} icon={Heart} />
            <StatCard label="Comments" value={fmtNumber(video.totalComments)} icon={MessageCircle} />
          </div>
        </div>
      </div>

      {/* ─── Views over time ─────────────────────────────────────────────── */}
      <ViewsOverTimeChart series={viewHistory} isLoading={viewHistoryLoading} />

      {/* ─── Platform breakdown ───────────────────────────────────────────── */}
      <div className={`p-5 ${CARD}`}>
        <h3 className="mb-4 text-heading-3 text-themed">Platform Performance</h3>
        <div className="space-y-3">
          {video.posts.map((post) => {
            // Stored permalink wins; IG numeric Graph ids can't construct a
            // working URL, so without one they degrade to the profile (B3).
            const externalUrl = getPlatformPostUrl(
              post.platform,
              post.platformPostId,
              post.username,
              post.permalinkUrl,
            );
            return (
              <div key={post.id}>
                <div className={`flex flex-wrap items-center gap-4 p-4 ${SUBPANEL}`}>
                  {/* Platform icon + username. The glyph is ink: the platform
                      is named right beside it, and `platformStyles`' classes
                      live in lib/**, which Tailwind does not scan — a tinted
                      chip there is one purge away from rendering unstyled. */}
                  <div className="flex min-w-[160px] items-center gap-2.5">
                    <PlatformIcon
                      platform={post.platform}
                      className="h-4 w-4 shrink-0 text-themed-muted"
                    />
                    <div>
                      <p className="font-mono text-body-sm text-themed">
                        @{post.username}
                      </p>
                      <p className="font-mono text-micro uppercase text-themed-muted">
                        {post.platform.toLowerCase()}
                      </p>
                    </div>
                  </div>

                  {/* Status */}
                  <Badge variant="success">PUBLISHED</Badge>

                  {/* Metrics */}
                  <div className="ml-auto flex items-center gap-5">
                    <div className="flex items-center gap-1 text-themed-muted">
                      <Eye className="h-3.5 w-3.5" />
                      <span className="font-mono text-mono-data tabular-nums">{fmtNumber(post.viewCount)}</span>
                    </div>
                    <div className="flex items-center gap-1 text-themed-muted">
                      <Heart className="h-3.5 w-3.5" />
                      <span className="font-mono text-mono-data tabular-nums">{fmtNumber(post.likeCount)}</span>
                    </div>
                    <div className="flex items-center gap-1 text-themed-muted">
                      <MessageCircle className="h-3.5 w-3.5" />
                      <span className="font-mono text-mono-data tabular-nums">{fmtNumber(post.commentCount)}</span>
                    </div>
                  </div>

                  {/* External link */}
                  {externalUrl && (
                    <a
                      href={externalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 text-themed-muted transition-colors duration-state ease-state hover:text-[var(--link)]"
                      title="View on platform"
                    >
                      <ExternalLink className="h-4 w-4" />
                    </a>
                  )}

                  {/* Unlink from matched pair */}
                  {video.type === "unified" && video.posts.length >= 2 && post.linkId && post.unifiedVideoId && (
                    <UnlinkButton
                      unifiedVideoId={post.unifiedVideoId}
                      linkId={post.linkId}
                      onUnlinked={() => {
                        router.push(`/campaigns/${campaignId}`);
                      }}
                    />
                  )}

                  {/* Posted time */}
                  <div className="shrink-0 font-mono text-mono-data tabular-nums text-themed-muted">
                    {format(new Date(post.postedAt), "MMM d, h:mm a")}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ─── Per-platform caption comparison (if different) ────────────────── */}
      {video.posts.length > 1 && video.posts.some((p) => p.caption !== video.posts[0].caption) && (
        <div className={`p-5 ${CARD}`}>
          <h3 className="mb-4 text-heading-3 text-themed">Captions by Platform</h3>
          <div className="space-y-3">
            {video.posts.map((post) => (
              <div key={post.id} className={`p-3 ${SUBPANEL}`}>
                <div className="mb-2 flex items-center gap-2">
                  <PlatformIcon
                    platform={post.platform}
                    className="h-3.5 w-3.5 shrink-0 text-themed-muted"
                  />
                  <span className="font-mono text-mono-data text-themed-muted">@{post.username}</span>
                </div>
                <p className="text-body-sm leading-relaxed text-themed-muted">
                  {post.caption || <span className="italic text-themed-muted">No caption</span>}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
