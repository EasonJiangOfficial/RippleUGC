"use client";

/**
 * Shared leaderboard primitives — the bits BOTH leaderboard views render:
 * the Top-5 CARD view (`CreatorLeaderboard`) and the all-creators medal ROW
 * view (`RankedCreatorRows`), plus the windowed community list that reuses the
 * same rows. One copy of the entry type, the compact formatter, and the
 * "View as" control — zero duplicated markup between views.
 *
 * IDENTITY ON A LEADERBOARD IS AVATAR + NAME, NOTHING ELSE (owner, 2026-08).
 * The per-platform @handle chip that used to live here (`AccountHandle`) is
 * GONE: a creator with seven connected accounts stacked seven @handle lines
 * under their name, and that list — not the profile picture — was the clutter
 * the owner asked to remove. See the note on `accounts` below.
 *
 * Client-safe and money-free by type: entries carry views / videos / handles —
 * no earnings, no emails. Keep it that way.
 */
import { Eye } from "lucide-react";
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
   * Avatar URL as the server payload carries it. BOTH leaderboard views RENDER
   * it (via the shared `components/ui/Avatar` plate, initials when it is
   * null) — the profile picture is the identity visual the owner wanted kept.
   * `components/leaderboard/__tests__/identity-visuals.test.tsx` guards it.
   */
  image: string | null;
  totalViews: number;
  videoCount: number;
  /**
   * Per-platform handles (no "@") as the payload carries them — kept ONLY so
   * `CommunityLeaderboardEntry` (and the brand dashboard payload) stay
   * structurally assignable. NO leaderboard view renders them any more: a
   * creator with seven connected accounts stacked seven @handle lines under
   * their name (owner: "I only wanted the usernames removed"). Identity on the
   * cards AND the ranked rows is avatar + name. The same guard file pins it.
   * Handles still render — with their platform glyph and tint — on the brand
   * dashboard's Top Creators list and on the creator detail pages.
   */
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
