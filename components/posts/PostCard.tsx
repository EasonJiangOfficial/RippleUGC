"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Badge } from "@/components/ui/Badge";
import { VideoLinks } from "@/components/ui/VideoLinks";
import {
  Video as VideoIcon,
  Eye,
  TrendingUp,
  CheckCircle2,
  Youtube,
} from "lucide-react";

const TikTokIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 448 512" fill="currentColor">
    <path d="M448,209.91a210.06,210.06,0,0,1-122.77-39.25V349.38A162.55,162.55,0,1,1,185,188.31V278.2a74.62,74.62,0,1,0,52.23,71.18V0l88,0a121.18,121.18,0,0,0,1.86,22.17h0A122.18,122.18,0,0,0,381,102.39a121.43,121.43,0,0,0,67,20.14Z" />
  </svg>
);

const InstagramIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="2" y="2" width="20" height="20" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" y1="6.5" x2="17.51" y2="6.5" />
  </svg>
);

function fmtViews(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

/**
 * Renders video thumbnail.
 * - If thumbnailUrl (JPEG) exists → instant <img>
 * - If not → fetches /api/videos/[id]/stream in a hidden video, captures first
 *   frame, uploads JPEG thumbnail, then shows it. Future loads are instant.
 */
function VideoThumbnail({ videoId, preloadedUrl }: { videoId: string; preloadedUrl?: string }) {
  const [thumbSrc, setThumbSrc] = useState(preloadedUrl || "");
  const attempted = useRef(false);

  useEffect(() => {
    // Already have a JPEG thumbnail or already attempted generation
    if (preloadedUrl || attempted.current) return;
    attempted.current = true;

    // Generate thumbnail from the video stream
    const vid = document.createElement("video");
    vid.crossOrigin = "anonymous";
    vid.muted = true;
    vid.playsInline = true;
    vid.preload = "auto";
    vid.src = `/api/videos/${videoId}/stream`;

    const timeout = setTimeout(() => { vid.src = ""; }, 15000);

    vid.onloadeddata = () => {
      clearTimeout(timeout);
      if (vid.videoWidth === 0) return;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = Math.min(vid.videoWidth, 320);
        canvas.height = Math.round(canvas.width * (vid.videoHeight / vid.videoWidth));
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        canvas.toBlob((blob) => {
          vid.src = ""; // Stop downloading
          if (!blob) return;
          // Show it immediately
          setThumbSrc(URL.createObjectURL(blob));
          // Upload to S3 in the background
          const fd = new FormData();
          fd.append("thumb", blob, "thumb.jpg");
          fetch(`/api/videos/${videoId}/thumb`, { method: "POST", body: fd }).catch(() => {});
        }, "image/jpeg", 0.7);
      } catch {
        vid.src = "";
      }
    };

    vid.onerror = () => { clearTimeout(timeout); };

    return () => { clearTimeout(timeout); vid.src = ""; };
  }, [videoId, preloadedUrl]);

  if (thumbSrc) {
    return (
      <img
        src={thumbSrc}
        alt=""
        className="w-full h-full object-cover"
        onError={() => setThumbSrc("")}
      />
    );
  }

  // No thumbnail yet — show loading spinner while generating
  return (
    <div className="w-full h-full flex items-center justify-center surface-secondary">
      <div className="w-4 h-4 rounded-full border-2 border-blue-500/30 border-t-blue-500 animate-spin" />
    </div>
  );
}

export interface PostCardTarget {
  id: string;
  platformPostId?: string | null;
  connectedAccount: { platform: string; username: string };
  viewCount: number | null;
}

export interface PostCardProps {
  id: string;
  description: string | null;
  status: string;
  video?: { id?: string; filename: string; thumbnailUrl?: string } | null;
  targets: PostCardTarget[];
}

export function PostCard({ id, description, status, video, targets }: PostCardProps) {
  const router = useRouter();
  const igTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "instagram");
  const ttTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "tiktok");
  const ytTarget = targets.find((t) => t.connectedAccount.platform.toLowerCase() === "youtube");
  const totalViews = targets.reduce((s, t) => s + (t.viewCount ?? 0), 0);

  return (
    <div
      onClick={(e) => {
        // Don't navigate if user clicked an inner link
        if ((e.target as HTMLElement).closest("a")) return;
        router.push(`/posts/${id}`);
      }}
      className="flex-1 flex gap-4 p-4 rounded-xl surface-secondary border border-themed hover:border-blue-600/30 dark:hover:border-blue-600/30 transition-colors cursor-pointer"
    >
      {/* Video thumbnail */}
      {video?.id ? (
        <div className="shrink-0 w-16 h-28 rounded-lg overflow-hidden bg-black/10 dark:bg-white/5">
          <VideoThumbnail videoId={video.id} preloadedUrl={video.thumbnailUrl ?? undefined} />
        </div>
      ) : (
        <div className="shrink-0 w-16 h-28 rounded-lg surface-secondary border border-themed flex items-center justify-center">
          <VideoIcon className="w-5 h-5 text-blue-500/70" />
        </div>
      )}

      <div className="flex-1 min-w-0">
        <div className="flex items-start justify-between gap-3 mb-3">
          <p className="text-themed text-sm leading-relaxed line-clamp-2">
            {description || <span className="text-themed-dim italic">No description</span>}
          </p>
          <Badge
            variant={
              status === "PUBLISHED" ? "success"
                : status === "FAILED" ? "error"
                : status === "REJECTED" ? "error"
                : status === "PUBLISHING" ? "warning"
                : status === "PENDING_APPROVAL" ? "warning"
                : status === "SCHEDULED" ? "default"
                : "glass"
            }
          >
            {status === "PUBLISHING" && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />
            )}
            {status === "PENDING_APPROVAL" && (
              <span className="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse mr-1.5" />
            )}
            {status === "PENDING_APPROVAL" ? "PENDING APPROVAL" : status}
          </Badge>
        </div>

        <div className="flex items-center gap-4 flex-wrap">
          {/* Video filename + links */}
          <div className="flex items-center gap-1.5 text-xs text-themed-dim">
            <VideoIcon className="w-3.5 h-3.5 text-blue-500/70" />
            <span className="truncate max-w-[140px]">{video?.filename}</span>
            <VideoLinks filename={video?.filename} targets={targets} />
          </div>

          {/* Platform badges */}
          {igTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <InstagramIcon className="w-3.5 h-3.5 text-blue-400" />
              <span>@{igTarget.connectedAccount.username}</span>
              {igTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(igTarget.viewCount)}
                </span>
              )}
            </div>
          )}
          {ttTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <TikTokIcon className="w-3 h-3 text-themed-muted" />
              <span>@{ttTarget.connectedAccount.username}</span>
              {ttTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(ttTarget.viewCount)}
                </span>
              )}
            </div>
          )}
          {ytTarget && (
            <div className="flex items-center gap-1 text-xs text-themed-muted">
              <Youtube className="w-3.5 h-3.5 text-red-500" />
              {status === "PUBLISHED" && ytTarget.platformPostId ? (
                <a
                  href={`https://youtu.be/${ytTarget.platformPostId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="hover:underline"
                >
                  @{ytTarget.connectedAccount.username}
                </a>
              ) : (
                <span>@{ytTarget.connectedAccount.username}</span>
              )}
              {ytTarget.viewCount != null && (
                <span className="text-themed-dim ml-1 flex items-center gap-0.5">
                  <Eye className="w-3 h-3" />{fmtViews(ytTarget.viewCount)}
                </span>
              )}
            </div>
          )}

          {/* Total views */}
          {totalViews > 0 && (
            <div className="flex items-center gap-1 text-xs text-emerald-400/80 ml-auto">
              <TrendingUp className="w-3.5 h-3.5" />
              <span>{fmtViews(totalViews)} total views</span>
            </div>
          )}

          {/* Published tick */}
          {status === "PUBLISHED" && totalViews === 0 && (
            <div className="flex items-center gap-1 text-xs text-emerald-400/60 ml-auto">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Published</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
