"use client";

/**
 * Shared leaderboard primitives — the bits BOTH leaderboard views render:
 * the Top-5 CARD view (`CreatorLeaderboard`) and the all-creators medal ROW
 * view (`RankedCreatorRows`), plus the windowed community list that reuses the
 * same rows. One copy of the entry type, the compact formatter, and the
 * platform-handle chip — zero duplicated markup between views.
 *
 * Client-safe and money-free by type: entries carry views / videos / handles —
 * no earnings, no emails. Keep it that way.
 */
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import type { LeaderboardAccount } from "@/lib/community/types";

/**
 * Compact metric formatter (8123456 → "8.1M"). Local copy (mirrors chart-kit's
 * `fmtCompact`) so the leaderboard never drags the recharts-importing chart-kit
 * module into recharts-free pages like /community/leaderboard.
 */
export function fmtCompact(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "0";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(Math.round(v));
}

/**
 * One creator row the leaderboard renders (cards AND ranked rows). A structural
 * subset of `CommunityLeaderboardEntry` (whose ranked output is directly
 * assignable), so both the community payloads and the brand dashboard payload
 * pass through unchanged. NO email fields ever.
 */
export interface CreatorLeaderboardEntry {
  creatorId: string;
  name: string | null;
  image: string | null;
  totalViews: number;
  videoCount: number;
  /** Per-platform handles (no "@"); rows without a lookup render none. */
  accounts?: LeaderboardAccount[];
  /**
   * LEADER-ONLY read-only earnings metric (owner: the coach dashboard must
   * show how much each creator made). Optional by design: member-facing
   * payloads MUST never set it - the money UI renders only when present.
   */
  totalEarnings?: number;
}

/** The Most Views / Most Videos / Top Earning client-side sort key. */
export type LeaderboardMetric = "views" | "videos" | "earnings";

/** Whole-dollar currency formatter for leaderboard money ("$1,234"). */
export function fmtMoney(n: number): string {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return "$0";
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
}

/**
 * One platform-icon + @handle chip (platform-colored). When the platform +
 * username resolve to a profile URL, the chip is a link to that social
 * account (new tab). It stops click propagation so opening the profile never
 * also triggers the surrounding leaderboard row/card select (View-as /
 * creator page). A row with no resolvable URL renders a plain, non-link chip.
 */
export function AccountHandle({ account }: { account: LeaderboardAccount }) {
  const cls = "h-3 w-3 shrink-0";
  const tint =
    account.platform === "TIKTOK"
      ? "text-cyan-600 dark:text-cyan-400"
      : account.platform === "INSTAGRAM"
        ? "text-pink-600 dark:text-pink-400"
        : account.platform === "FACEBOOK"
          ? "text-[var(--chart-facebook)]"
          : "text-red-600 dark:text-red-400";
  const Icon =
    account.platform === "TIKTOK"
      ? TikTokIcon
      : account.platform === "INSTAGRAM"
        ? InstagramIcon
        : account.platform === "FACEBOOK"
          ? FacebookIcon
          : YouTubeIcon;

  const base = `inline-flex min-w-0 max-w-full items-center gap-1 text-[11px] font-medium ${tint}`;
  const inner = (
    <>
      <Icon className={cls} />
      <span className="truncate">@{account.username}</span>
    </>
  );

  // Server-resolved URL (YouTube channel id / TikTok permalink handle); fall
  // back to the username builder for any payload that didn't decorate it.
  const href =
    account.profileUrl ??
    getPlatformProfileUrl(account.platform, account.username);
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        // Don't let opening the profile also fire the row/card onSelect.
        onClick={(e) => e.stopPropagation()}
        className={`${base} hover:underline`}
        aria-label={`Open @${account.username} on ${account.platform}`}
      >
        {inner}
      </a>
    );
  }
  return <span className={base}>{inner}</span>;
}
