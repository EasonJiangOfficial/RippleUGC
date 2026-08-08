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
import { Eye } from "lucide-react";
import {
  InstagramIcon,
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { getPlatformProfileUrl } from "@/lib/platform-display";
import type { LeaderboardAccount } from "@/lib/community/types";

// Pure formatters live in ./format (no "use client" boundary) so SERVER
// components can call them; re-exported here so the many client consumers that
// import `{ fmtCompact, fmtMoney }` from this module keep working unchanged.
// SERVER components must import from "./format" directly — importing from this
// "use client" module yields a client reference that throws when CALLED on the
// server.
export { fmtCompact, fmtMoney } from "./format";

/**
 * One creator row the leaderboard renders (cards AND ranked rows). A structural
 * subset of `CommunityLeaderboardEntry` (whose ranked output is directly
 * assignable), so both the community payloads and the brand dashboard payload
 * pass through unchanged. NO email fields ever.
 */
export interface CreatorLeaderboardEntry {
  creatorId: string;
  name: string | null;
  /**
   * Avatar URL as the server payload carries it — kept ONLY so
   * `CommunityLeaderboardEntry` (and the brand dashboard payload) stay
   * structurally assignable. NO leaderboard view renders it: the owner asked
   * for the per-name visuals to go, so identity on the cards AND the ranked
   * rows is name + @handles, text only. Do not reintroduce an <img> here —
   * `components/leaderboard/__tests__/no-name-visuals.test.tsx` guards it.
   */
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
      ? "text-[var(--color-tiktok-accent)]"
      : account.platform === "INSTAGRAM"
        ? "text-instagram"
        : account.platform === "FACEBOOK"
          ? "text-[var(--chart-facebook)]"
          : "text-[var(--chart-youtube)]";
  const Icon =
    account.platform === "TIKTOK"
      ? TikTokIcon
      : account.platform === "INSTAGRAM"
        ? InstagramIcon
        : account.platform === "FACEBOOK"
          ? FacebookIcon
          : YouTubeIcon;

  // Owner 2026-08-08, second pass: "on leaderboard can you remove the visuals
  // for the user names, looks hella ugly." The avatar went in the first pass;
  // what remained was a COLOURED PLATFORM GLYPH on every handle line, so a
  // creator with seven connected accounts rendered as seven tinted rows — the
  // visual noise the owner is still seeing. Identity is now TEXT ONLY: the
  // handle carries the platform in its own quiet muted voice, and the glyph +
  // per-platform tint are gone. `Icon`/`tint`/`cls` are still derived above
  // because the ACCESSIBLE NAME below (and the profile link) still need to say
  // which platform this is — removing a visual must not remove the meaning for
  // a screen reader.
  const base =
    "inline-flex min-w-0 max-w-full items-center text-[11px] font-medium text-themed-muted";
  const inner = <span className="truncate">@{account.username}</span>;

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

/**
 * The SECONDARY "View as" control shared by BOTH leaderboard views (top-5
 * cards + all-creators rows) and therefore by BOTH leader dashboards.
 *
 * It is deliberately a SIBLING of the card/row button, never a child: nesting
 * a button inside a button is invalid HTML and browsers reparent it. The
 * primary click stays the non-destructive detail-page navigation; starting a
 * read-only impersonation session is always an explicit, separately labeled
 * action — the same deal on the brand side and the community side.
 *
 * The caller owns the actual session start (`onViewAs`), so the endpoint /
 * authorization split (brand → /api/brand/impersonate, community →
 * /api/community/impersonate) stays exactly where it was.
 */
export function ViewAsButton({
  entry,
  onViewAs,
  withLabel = false,
}: {
  entry: Pick<CreatorLeaderboardEntry, "creatorId" | "name">;
  onViewAs: (creatorId: string) => void;
  /** Rows have room for the words; the compact cards go icon-only. */
  withLabel?: boolean;
}) {
  return (
    <button
      type="button"
      data-testid="lb-view-as"
      aria-label={`View as ${entry.name ?? "creator"}`}
      title="View as (read-only)"
      onClick={(e) => {
        // The control can sit inside a clickable ancestor on some surfaces —
        // never let it also trigger that surface's row/card navigation.
        e.stopPropagation();
        onViewAs(entry.creatorId);
      }}
      className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-themed bg-[var(--surface)] px-2 py-1.5 text-[11px] font-medium text-themed-muted transition-colors hover:bg-[var(--surface-hover)] hover:text-themed"
    >
      <Eye className="h-3.5 w-3.5" />
      {withLabel && <span className="hidden sm:inline">View as</span>}
    </button>
  );
}
