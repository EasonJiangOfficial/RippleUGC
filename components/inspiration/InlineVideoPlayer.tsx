"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";

export interface InlineVideoPlayerProps {
  readonly id: string;
  readonly source: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | "TRENDING_FORMAT_EXAMPLE";
  readonly posterUrl: string | null;
  readonly platform: string;
}

/**
 * Inline, on-RippleUGC playback for a trending/popular inspiration video —
 * the owner's explicit ask: "the video should be playable on RippleUGC ...
 * you shouldn't have to go to Instagram or TikTok to watch it. There
 * shouldn't be a button to do that." No external link, ever, in any state
 * this component renders.
 *
 * Points a native <video> at the server-side resolve+redirect route
 * (app/api/inspiration/video/[id]/play/route.ts), which redirects to a
 * freshly-resolved playable CDN url when one can be obtained, or answers a
 * non-2xx status when it can't — see lib/inspiration/media-proxy.ts for why
 * (short answer: TikTok has no playable-media path anywhere in this codebase
 * today; Instagram's stored CDN url is signed and expires within hours, so
 * it's resolved fresh server-side instead of served as-is).
 *
 * A <video>'s `error` event can't read the failed response's HTTP status, so
 * both failure modes land in the same degraded UI: poster + a short, honest,
 * platform-aware message + a harmless Retry (re-issues the request; genuinely
 * useful for Instagram's transient/budget-exhausted case, a no-op for
 * TikTok's permanent one) — never a link out.
 */
export function InlineVideoPlayer({ id, source, posterUrl, platform }: InlineVideoPlayerProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  const src = `/api/inspiration/video/${encodeURIComponent(id)}/play?source=${source}&attempt=${attempt}`;

  const unavailableMessage =
    platform === "TIKTOK"
      ? "TikTok playback isn't available on RippleUGC yet."
      : "Playback isn't available for this video right now.";

  if (failed) {
    return (
      <div className="relative h-full w-full" data-testid="inline-video-player-unavailable">
        {posterUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- poster-only
          // fallback for a failed inline player; no next/image size context here.
          <img src={posterUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        )}
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center">
          <span className="text-xs text-white/90">{unavailableMessage}</span>
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt((n) => n + 1);
            }}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/95 px-3 py-1.5 text-xs font-semibold text-black shadow"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      </div>
    );
  }

  return (
    <video
      key={attempt}
      src={src}
      poster={posterUrl ?? undefined}
      controls
      autoPlay
      muted
      playsInline
      className="h-full w-full object-contain"
      onError={() => setFailed(true)}
      data-testid="inline-video-player"
    />
  );
}
