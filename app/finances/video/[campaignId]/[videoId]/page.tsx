"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { format } from "date-fns";
import { timeAgo } from "@/lib/relative-time";
import {
  ArrowLeft,
  Eye,
  Heart,
  MessageCircle,
  Instagram,
  ExternalLink,
  Video as VideoIcon,
  DollarSign,
  TrendingUp,
  Youtube,
} from "lucide-react";
import {
  selfHealingThumbUrl,
  loadedTerminalThumbPixel,
} from "@/lib/inspiration/thumbnail-proxy";
import { StatCard } from "@/components/ui/StatCard";
// The TikTok glyph is the canonical one (map §3A #8) — this file used to
// carry its own byte-identical copy. The canonical module exports icons, not
// a platform→icon dispatcher, so the six-line switch below stays local.
import { TikTokIcon } from "@/components/ui/PlatformIcon";

function PlatformIcon({ platform, className }: { platform: string; className?: string }) {
  if (platform === "INSTAGRAM") return <Instagram className={className} />;
  if (platform === "YOUTUBE") return <Youtube className={className} />;
  return <TikTokIcon className={className} />;
}

function fmtCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function fmtMoney(n: number): string {
  // Values originate from untrusted URL query params (parseFloat can yield
  // NaN). Clamp non-finite input to 0 so the card never renders "$NaN".
  const safe = Number.isFinite(n) ? n : 0;
  return `$${safe.toFixed(2)}`;
}

function buildPlatformUrl(platform: string, username: string, platformPostId: string): string {
  if (platform === "INSTAGRAM") return `https://www.instagram.com/reel/${platformPostId}/`;
  if (platform === "YOUTUBE") return `https://youtu.be/${platformPostId}`;
  return `https://www.tiktok.com/@${username}/video/${platformPostId}`;
}

interface VideoPost {
  id: string;
  platform: string;
  platformPostId: string;
  caption: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  postedAt: string;
  username: string;
}

interface VideoDetail {
  id: string;
  type: "unified" | "standalone" | "inspiration";
  label: string | null;
  posts: VideoPost[];
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  caption: string | null;
  mediaUrl: string | null;
  postedAt: string | null;
  postUrl?: string;
  campaign: { id: string; name: string; color: string | null };
}

export default function VideoDetailPage() {
  const { campaignId, videoId } = useParams<{ campaignId: string; videoId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [video, setVideo] = useState<VideoDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [thumbBroken, setThumbBroken] = useState(false);

  // Earnings from query params
  const basePay = parseFloat(searchParams.get("base") ?? "0");
  const bonus = parseFloat(searchParams.get("bonus") ?? "0");
  const totalEarned = parseFloat(searchParams.get("total") ?? "0");
  const tier = searchParams.get("tier") || null;

  useEffect(() => {
    fetch(`/api/campaigns/${campaignId}/videos/${videoId}`)
      .then((res) => {
        if (!res.ok) throw new Error("Video not found");
        return res.json();
      })
      .then(setVideo)
      .catch((err) => setError(err.message))
      .finally(() => setIsLoading(false));
  }, [campaignId, videoId]);

  if (isLoading) {
    return (
      <div className="relative flex h-[50vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  if (error || !video) {
    return (
      <div className="flex h-[50vh] flex-col items-center justify-center gap-4">
        <p className="text-themed-muted">{error ?? "Video not found"}</p>
        <button
          onClick={() => router.back()}
          className="text-body-sm text-[var(--link)] underline-offset-4 hover:underline"
        >
          Go back
        </button>
      </div>
    );
  }

  // Route the thumbnail through the self-heal /api/thumbnail proxy: a post's
  // mediaUrl is an ephemeral IG/TikTok CDN URL that expires in hours. Key the
  // heal by the PlatformPost id carrying the media.
  const thumbPost = video.posts.find((p) => p.mediaUrl) ?? null;
  const thumbnailUrl = thumbPost
    ? selfHealingThumbUrl(thumbPost.id, "PLATFORM_POST", thumbPost.mediaUrl)
    : null;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Back + Header */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => router.back()}
          className="flex items-center gap-2 text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="text-body-sm">{video.type === "inspiration" ? "Back" : "Finances"}</span>
        </button>
        <div className="flex items-center gap-2">
          {/* Tag variant: 1px current-colour border, 2px radius, no fill. */}
          {video.type === "unified" && (
            <span className="rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase text-[var(--color-primary)]">
              Cross-platform match
            </span>
          )}
          {video.type === "inspiration" && (
            <span className="rounded-sm border border-current px-2 py-0.5 font-mono text-micro uppercase text-[var(--color-warning)]">
              Inspiration
            </span>
          )}
          {video.type === "inspiration" && video.postUrl && (
            <a
              href={video.postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm text-[var(--link)] transition-colors duration-state ease-state hover:border-[var(--link)]"
            >
              <ExternalLink className="w-3 h-3" />
              View on Platform
            </a>
          )}
        </div>
      </div>

      {/* ─── Top section: Thumbnail + Info ──────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Thumbnail */}
        <Card className="p-0 overflow-hidden md:col-span-1">
          <div className="aspect-[9/16] relative bg-[var(--surface-secondary)]">
            {thumbnailUrl && !thumbBroken ? (
              <img
                src={thumbnailUrl}
                alt="Video thumbnail"
                onError={() => setThumbBroken(true)}
                onLoad={(e) => {
                  if (loadedTerminalThumbPixel(e.currentTarget))
                    setThumbBroken(true);
                }}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="flex items-center justify-center h-full">
                <VideoIcon className="w-12 h-12 text-themed-dim" />
              </div>
            )}
          </div>
        </Card>

        {/* Info */}
        <div className="md:col-span-2 space-y-4">
          {/* Description */}
          <Card className="p-5">
            <div className="space-y-3">
              <p className="text-themed leading-relaxed">
                {video.caption ?? <span className="text-themed-dim italic">No description</span>}
              </p>
              <div className="flex flex-wrap items-center gap-4 border-t border-[var(--hairline)] pt-3">
                {video.postedAt && (
                  <p className="text-body-sm text-themed-muted">
                    Posted{" "}
                    <span className="font-mono tabular-nums">
                      {format(new Date(video.postedAt), "MMM d, yyyy · h:mm a")}
                    </span>{" "}
                    ({timeAgo(video.postedAt)})
                  </p>
                )}
                <Link
                  href={`/campaigns/${video.campaign.id}`}
                  className="ml-auto flex items-center gap-2 text-body-sm text-themed-muted transition-colors duration-state ease-state hover:text-themed"
                >
                  {/* A campaign's own colour is data, not chrome — the dot is
                      a shape (a swatch), so it keeps rounded-full. */}
                  {video.campaign.color && (
                    <div className="h-3 w-3 rounded-full" style={{ backgroundColor: video.campaign.color }} />
                  )}
                  {video.campaign.name}
                </Link>
              </div>
            </div>
          </Card>

          {/* Stats overview */}
          <div className="grid grid-cols-3 gap-3">
            <StatCard label="Views" value={fmtCount(video.totalViews)} icon={Eye} />
            <StatCard label="Likes" value={fmtCount(video.totalLikes)} icon={Heart} />
            <StatCard label="Comments" value={fmtCount(video.totalComments)} icon={MessageCircle} />
          </div>
        </div>
      </div>

      {/* ─── Revenue card ──────────────────────────────────────────────── */}
      {totalEarned > 0 && (
        <Card className="p-5">
          <div className="mb-4 flex items-center gap-2">
            <DollarSign className="h-5 w-5 text-[var(--color-success)]" />
            <h3 className="text-heading-3 text-themed">Estimated Revenue</h3>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <p className="font-mono text-micro uppercase text-themed-muted">Base Payment</p>
              <p className="mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums text-themed">
                {fmtMoney(basePay)}
              </p>
            </div>
            <div>
              <p className="font-mono text-micro uppercase text-themed-muted">View Bonus</p>
              <p className="mt-1 font-mono text-[20px] font-semibold leading-none tabular-nums text-[var(--color-success)]">
                {fmtMoney(bonus)}
              </p>
              {tier && (
                <p className="mt-1.5 font-mono text-micro uppercase text-themed-dim">Tier: {tier}</p>
              )}
            </div>
            <div>
              <p className="font-mono text-micro uppercase text-themed-muted">Total</p>
              <p className="mt-1 font-mono text-[28px] font-semibold leading-none tracking-tight tabular-nums text-[var(--color-success)]">
                {fmtMoney(totalEarned)}
              </p>
            </div>
          </div>
        </Card>
      )}

      {/* ─── Platform breakdown ───────────────────────────────────────── */}
      <Card className="p-5">
        <h3 className="mb-4 text-heading-3 text-themed">Platform Performance</h3>
        <div className="space-y-3">
          {video.posts.map((post) => {
            const url = buildPlatformUrl(post.platform, post.username, post.platformPostId);
            return (
              <div
                key={post.id}
                className="flex flex-wrap items-center gap-4 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-4"
              >
                {/* Platform icon + username. One plate treatment for every
                    platform — the glyph identifies it, a per-platform tinted
                    chip was decoration. */}
                <div className="flex min-w-[160px] items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center border border-[var(--hairline)] bg-[var(--surface)]">
                    <PlatformIcon platform={post.platform} className="h-4 w-4 text-themed-muted" />
                  </div>
                  <div>
                    <p className="font-mono text-mono-data text-themed">@{post.username}</p>
                    <p className="font-mono text-micro uppercase text-themed-dim">
                      {post.platform.toLowerCase()}
                    </p>
                  </div>
                </div>

                {/* Metrics */}
                <div className="ml-auto flex items-center gap-5 font-mono text-mono-data tabular-nums text-themed-muted">
                  <div className="flex items-center gap-1">
                    <Eye className="h-3.5 w-3.5 text-themed-dim" />
                    <span>{fmtCount(post.viewCount)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <Heart className="h-3.5 w-3.5 text-themed-dim" />
                    <span>{fmtCount(post.likeCount)}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <MessageCircle className="h-3.5 w-3.5 text-themed-dim" />
                    <span>{fmtCount(post.commentCount)}</span>
                  </div>
                </div>

                {/* External link */}
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex shrink-0 items-center gap-1.5 border border-[var(--border-strong)] px-3 py-1.5 text-body-sm text-[var(--link)] transition-colors duration-state ease-state hover:border-[var(--link)]"
                >
                  <ExternalLink className="w-3 h-3" />
                  View
                </a>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
