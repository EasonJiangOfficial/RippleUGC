"use client";

/**
 * "Reconnect your Discord to be added back." In-app, dismissible, for creators
 * the Discord sweep removed (free tier, or unlinked after the Oct 15th
 * deadline) or who are otherwise outside the server.
 *
 * Owner, 2026-10-12: "i forgot to warn people from Discord that they would be
 * kicked for Ripple. Can you allow them to reconnect their Discord on the
 * announcement bar? Tell them about it."
 *
 * ═══ WHICH ROW ═════════════════════════════════════════════════════════════
 * `discordRejoinVariant` (lib/discord/rejoin-banner.ts) picks A, B, C or D, or
 * nothing. It is never shown together with DiscordLinkDeadlineBanner. The
 * profile (GET /api/user/profile) says who they are; GET /api/discord/link
 * says whether they are in the guild and on a paid plan. Anything unknown or
 * failed renders nothing.
 *
 * ═══ THE BUTTON ════════════════════════════════════════════════════════════
 * A, B: a plain anchor into GET /api/oauth/discord/link (redirects off-site, so
 * never next/link). The link callback joins the guild, so connecting again IS
 * the rejoin. C, D: free-tier members are kicked again on the next sweep tick,
 * so the way back is /pricing first.
 *
 * Dismissal: `useBannerDismissal` with its OWN column, `discordRejoinBannerDismissed`.
 */

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { BannerRow } from "@/components/layout/BannerRow";
import { useBannerDismissal } from "@/lib/hooks/useBannerDismissal";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";
import {
  discordRejoinVariant,
  isRejoinCandidate,
  type DiscordRejoinProfile,
  type DiscordRejoinStatus,
  type DiscordRejoinVariant,
} from "@/lib/discord/rejoin-banner";

const STORAGE_KEY = "ripple:bannerDismissed:discordRejoin";
/** Session echo of "in the server, nothing to show": one status read per tab, not per page load. */
const NONE_KEY = "ripple:discordRejoin:none";

const PROFILE_FIELD = "discordRejoinBannerDismissed" as const;

const CONNECT_HREF = `${DISCORD_LINK_START_PATH}?returnTo=${encodeURIComponent("/settings")}`;

const COPY: Record<
  DiscordRejoinVariant,
  { lead: string; rest: string; cta: string; href: string }
> = {
  // Owner 2026-10-13: "i forgot to warn people from Discord that they would be
  // kicked ... allow them to reconnect their Discord on the announcement bar.
  // Tell them about it." Say what happened, then the one step that fixes it.
  A: {
    lead: "You're not in the Ripple Discord.",
    rest: "Reconnect your Discord to be added back. It takes one click.",
    cta: "Reconnect Discord",
    href: CONNECT_HREF,
  },
  B: {
    lead: "Connect your Discord.",
    rest: "Connect your Ripple account to join, or rejoin, the Ripple Discord. It takes one click.",
    cta: "Connect Discord",
    href: CONNECT_HREF,
  },
  C: {
    // Not "you were removed": a free account that linked was never let in.
    lead: "You're not in the Ripple Discord.",
    rest: "It is now for members on a paid plan or an active trial, so free accounts were removed. Upgrade, then reconnect your Discord to join.",
    cta: "See plans",
    href: "/pricing",
  },
  D: {
    lead: "The Ripple Discord is for members on a paid plan or an active trial.",
    rest: "Upgrade, then connect your Discord to join.",
    cta: "See plans",
    href: "/pricing",
  },
};

function readNone(): boolean {
  try {
    return window.sessionStorage.getItem(NONE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeNone() {
  try {
    window.sessionStorage.setItem(NONE_KEY, "1");
  } catch {
    /* best effort */
  }
}

export function DiscordRejoinBanner() {
  const { dismissed, dismiss } = useBannerDismissal(STORAGE_KEY, PROFILE_FIELD, true);
  const [variant, setVariant] = useState<DiscordRejoinVariant | null>(null);

  useEffect(() => {
    if (dismissed || readNone()) return;
    try {
      if (window.localStorage.getItem(STORAGE_KEY) === "1") return;
    } catch {
      // Private mode / quota: fall through and ask the server.
    }
    let cancelled = false;
    (async () => {
      const profileRes = await fetch("/api/user/profile");
      if (!profileRes.ok) return;
      const profile = (await profileRes.json()) as DiscordRejoinProfile | null;
      if (!isRejoinCandidate(profile)) return;
      const statusRes = await fetch("/api/discord/link?fields=membership");
      if (!statusRes.ok) return;
      const status = (await statusRes.json()) as DiscordRejoinStatus | null;
      if (cancelled) return;
      const next = discordRejoinVariant(profile, status);
      if (next) setVariant(next);
      else if (status?.membershipReason === "member") writeNone();
    })().catch(() => {
      /* fail quiet: an unknown state shows nothing */
    });
    return () => {
      cancelled = true;
    };
  }, [dismissed]);

  if (dismissed || !variant) return null;
  const copy = COPY[variant];

  return (
    <BannerRow
      tone="accent"
      centered
      emphasis="tint"
      icon={RefreshCw}
      testId="discord-rejoin-banner"
      onDismiss={dismiss}
      dismissLabel="Dismiss the Discord rejoin notice"
    >
      <span className="font-medium text-themed">{copy.lead}</span> {copy.rest}{" "}
      <a
        href={copy.href}
        className="ml-1 inline-flex min-h-11 items-center rounded-md border border-themed-strong bg-[var(--surface-secondary)] px-2 py-1 text-label font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] sm:min-h-0"
      >
        {copy.cta}
      </a>
    </BannerRow>
  );
}
