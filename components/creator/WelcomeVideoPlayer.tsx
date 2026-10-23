"use client";

import { cn } from "@/lib/utils";
import type { CreatorWelcomeVideo } from "@/lib/creator/onboarding-roadmap-shared";

/**
 * THE ONE ONBOARDING VIDEO, wherever it is shown.
 *
 * Owner, 2026-09-16: *"replace all the entire onboarding vids with just this
 * video, put it above the roadmap ... there should be a popup that has this
 * video"*. Two surfaces, one component, so the popup and the roadmap can never
 * drift into two different players of the same lesson.
 *
 * ⛳ NOTHING IS TRACKED HERE, AND THAT IS THE RULE RATHER THAN AN OMISSION.
 * The retired step videos banked a playhead and gated a step on reaching the
 * end; this one gates nothing (*"of course they can exit out of it"*), so
 * there is no progress ping, no finish call and no watched stamp. The only
 * thing the product records is that the popup was CLOSED, and the popup itself
 * records that.
 *
 * ⛔ NOT `autoPlay`. A browser blocks autoplay with sound and would either
 * refuse to start or start muted, which reads as a broken video rather than a
 * welcome. `preload="metadata"` so opening the page costs a few KB, not 89 MB.
 */
export function WelcomeVideoPlayer({
  video,
  className,
}: {
  video: CreatorWelcomeVideo;
  className?: string;
}) {
  return (
    <video
      data-testid="welcome-video-player"
      src={video.videoUrl}
      controls
      playsInline
      preload="metadata"
      className={cn("w-full rounded-lg border border-[var(--hairline)] bg-[var(--surface)]", className)}
    />
  );
}
