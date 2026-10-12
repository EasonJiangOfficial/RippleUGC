"use client";

/**
 * "Connect your Discord by October 15th or you will be removed from the
 * Discord." In-app, dismissible, shown only to unlinked creators.
 *
 * Modelled on V2LaunchBanner (read its header for the stack position and the
 * reasons the row is not `collapsible` and has no `action` slot: at 390px both
 * starve the message). The button is therefore INLINE in the sentence.
 *
 * ═══ WHO SEES IT ═══════════════════════════════════════════════════════════
 * `shouldShowDiscordLinkDeadline` (lib/discord/link-deadline.ts): unlinked,
 * creator-capable, not admin, before the deadline, not dismissed. The server
 * serves `discordLinked` as a boolean on GET /api/user/profile. Anything
 * unknown renders nothing: a row that threatens removal must never guess.
 *
 * ═══ TONE ══════════════════════════════════════════════════════════════════
 * `warning`: unlike the V2 launch news, this one reports a real consequence
 * with a date on it.
 *
 * ═══ DISMISSAL ═════════════════════════════════════════════════════════════
 * `useBannerDismissal` with its OWN column, `discordLinkDeadlineBannerDismissed`.
 * Dismissing hides the row only; the deadline still applies.
 *
 * The button is a plain anchor into GET /api/oauth/discord/link (a route that
 * redirects off-site, so never next/link, which would prefetch it), with
 * `returnTo=/settings` so the creator lands where the link status is shown.
 */

import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import {
  DISCORD_LINK_DEADLINE_LABEL,
  shouldShowDiscordLinkDeadline,
  type DiscordLinkDeadlineProfile,
} from "@/lib/discord/link-deadline";

const STORAGE_KEY = "ripple:bannerDismissed:discordLinkDeadline";

// ponytail: the hook's BannerField union lives in lib/hooks/useBannerDismissal.ts
// (outside this unit's owned paths). Runtime is generic on the key; widen the
// union there and drop this cast.
const PROFILE_FIELD =
  "discordLinkDeadlineBannerDismissed" as Parameters<typeof useBannerDismissal>[1];

const CONNECT_HREF = `${DISCORD_LINK_START_PATH}?returnTo=${encodeURIComponent("/settings")}`;

export function DiscordLinkDeadlineBanner() {
  const { dismissed, dismiss } = useBannerDismissal(
    STORAGE_KEY,
    PROFILE_FIELD,
    true,
  );
  const [eligible, setEligible] = useState(false);

  useEffect(() => {
    if (dismissed) return;
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") return;
    } catch {
      // Private mode / quota: fall through and ask the server.
    }
    let cancelled = false;
    fetch("/api/user/profile")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DiscordLinkDeadlineProfile | null) => {
        if (!cancelled) setEligible(shouldShowDiscordLinkDeadline(data));
      })
      .catch(() => {
        /* fail quiet: an unknown state shows nothing */
      });
    return () => {
      cancelled = true;
    };
  }, [dismissed]);

  if (dismissed || !eligible) return null;

  return (
    <BannerRow
      tone="warning"
      centered
      emphasis="tint"
      icon={AlertTriangle}
      testId="discord-link-deadline-banner"
      onDismiss={dismiss}
      dismissLabel="Dismiss the Discord connection reminder"
    >
      <span className="font-medium text-themed">
        Connect your Discord by {DISCORD_LINK_DEADLINE_LABEL}
      </span>{" "}
      or you will be removed from the Ripple Discord.{" "}
      <a
        href={CONNECT_HREF}
        className="ml-1 inline-flex min-h-11 items-center rounded-md border border-themed-strong bg-[var(--surface-secondary)] px-2 py-1 text-label font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:min-h-0"
      >
        Connect Discord
      </a>
    </BannerRow>
  );
}
