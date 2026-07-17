"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { DiscordIcon } from "@/components/ui/PlatformIcon";

const DISCORD_INVITE_URL = "https://discord.gg/KCC4QztBh";

// `ripple:` prefix matches the repo's other localStorage keys (e.g.
// `ripple:sidebar-collapsed`, `ripple:roadmapCardDismissed:${id}`).
const DISMISS_KEY = "ripple:joinDiscordDismissed";

/**
 * Join Discord — a general community invite pinned directly above the
 * account/profile footer. Shown for every role and org kind (brand,
 * community, creator) since it is a shared community invite, not
 * plan/role-gated content. Purple → indigo gradient card with a large,
 * faded Discord mark clipped on the right (matches the sidebar's other
 * footer CTA cards for spacing/rounding).
 *
 * Dismissible: a small X in the corner hides the card and persists the
 * choice to localStorage (SSR-safe — mirrors RoadmapNextUpCard's
 * dismiss pattern in components/community/RoadmapNextUpCard.tsx: state
 * starts `null` so server and first client render agree, the real value
 * is read in an effect, and any storage access is try/caught for Safari
 * private mode).
 */
export function JoinDiscordCard() {
  const [dismissed, setDismissed] = useState<boolean | null>(null);

  useEffect(() => {
    try {
      setDismissed(window.localStorage.getItem(DISMISS_KEY) !== null);
    } catch {
      setDismissed(false); // localStorage unavailable — just show the card
    }
  }, []);

  if (dismissed !== false) return null; // dismissed, or check not run yet

  const dismiss = (e: React.MouseEvent<HTMLButtonElement>) => {
    // The X sits inside the <a> — stop it from bubbling into the anchor's
    // click (which would navigate to Discord) and prevent the default
    // anchor navigation as a second layer of defense.
    e.preventDefault();
    e.stopPropagation();
    setDismissed(true);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      // localStorage unavailable — dismissal won't persist across reloads,
      // but it still hides the card for the rest of this session.
    }
  };

  return (
    <div className="mx-4 mb-3">
      <a
        href={DISCORD_INVITE_URL}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Join our Discord community"
        className="group relative flex h-14 items-center overflow-hidden rounded-xl bg-gradient-to-br from-[#5865F2] to-[#4338CA] px-3.5 shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:brightness-110 hover:shadow-md active:translate-y-0 active:scale-[0.98]"
      >
        <DiscordIcon
          className="pointer-events-none absolute -right-4 top-1/2 h-20 w-20 -translate-y-1/2 text-white opacity-[0.14] transition-opacity duration-150 group-hover:opacity-[0.2]"
        />
        <div className="relative z-10 flex items-center gap-2">
          <DiscordIcon className="h-4 w-4 shrink-0 text-white" />
          <span className="text-xs font-bold text-white">Join Discord</span>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss Join Discord"
          className="absolute right-1.5 top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-full text-white/60 transition-colors hover:text-white focus:outline-none focus:ring-2 focus:ring-white/70 focus-visible:ring-2"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </a>
    </div>
  );
}
