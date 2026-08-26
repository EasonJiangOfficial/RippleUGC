"use client";

import { useState } from "react";
import { Link as LinkIcon, Check } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

/**
 * CopyLinkButton — small overlay button for an inspiration video tile that
 * copies the original Instagram/TikTok post permalink to the clipboard.
 *
 * Why: the tiles are anchor links that open the platform in a new tab. To
 * grab the URL the user previously had to open the video, land on IG/TikTok,
 * and copy it by hand. This button copies `postUrl` in place — one click, no
 * navigation — so it must call both `preventDefault` (stop the surrounding
 * anchor from opening) and `stopPropagation` (don't bubble to card handlers).
 *
 * Kept platform-label-aware via `platform` so the toast/title reads naturally.
 * Pure client component — does NOT import the @/lib/community barrel.
 */
export function CopyLinkButton({
  postUrl,
  platform,
  className,
}: {
  postUrl: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  className?: string;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const armTimeout = useUnmountSafeTimeout();

  const platformName =
    platform === "TIKTOK"
      ? "TikTok"
      : platform === "YOUTUBE"
        ? "YouTube"
        : "Instagram";

  const handleCopy = async (e: React.MouseEvent) => {
    // This button is always a SIBLING of the tile trigger, never nested
    // inside it (a <button> can't nest inside another <button>, and can't
    // nest inside an <a> either — both are interactive content). The tile
    // itself is a <button> that opens the on-RippleUGC slide-out for
    // Instagram, or an <a> that links out to TikTok/YouTube (which have no
    // playable media path). Stop the click from navigating (when overlaid
    // on an <a>) and from bubbling to any parent click handler either way.
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(postUrl);
      setCopied(true);
      toast.success("Link copied");
      armTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy link");
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`Copy ${platformName} link`}
      title={`Copy ${platformName} link`}
      className={
        className ??
        "inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm transition-colors hover:bg-black/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
      }
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-white" />
      ) : (
        <LinkIcon className="h-3.5 w-3.5" />
      )}
    </button>
  );
}
