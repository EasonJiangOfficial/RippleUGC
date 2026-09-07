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

/** Podium semantics, exposed as `data-medal` for tests and styling hooks. */
const MEDALS = ["gold", "silver", "bronze"] as const;

/**
 * Rank chip classes. #1 carries the "top" accent; #2/#3 (and the rest) are the
 * neutral themed plate — the podium is still legible via `data-medal`, but
 * off-palette silver/bronze tints have no token and are not invented here.
 *
 * TOKENS ONLY. This used to be `border-amber-400 bg-amber-400 text-white`,
 * which is why `components/leaderboard/RankedCreatorRows.tsx` sat on the
 * hardcoded-palette allowlist; that entry is now DELETED, because raw amber
 * cannot respond to Day/Night while `--color-warning` does. The gold reads as
 * an OUTLINE + tint rather than a filled chip on purpose: Night's
 * `--color-warning` is a bright #E2C14B, and white-on-that fails the text
 * contrast floor, whereas the token as FOREGROUND clears it in both themes
 * (pinned by __tests__/design/palette-contrast.test.ts).
 */
export function rankBadgeClass(rank: number): string {
  if (rank === 1) {
    return "border-[var(--color-warning)] bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] text-[var(--color-warning)]";
  }
  return "border-[var(--hairline)] bg-[var(--surface)] text-themed-muted";
}

/**
 * THE rank marker — ONE implementation for every leaderboard surface.
 *
 * HISTORY (owner, 2026-08-08, looking at a screenshot: "why does the student
 * view of the community dashboard leaderboard thing look different than the
 * team member view"). It looked different because it WAS different: the
 * team/staff rows rendered this styled chip, while
 * `app/community-view/[communityId]/MemberLeaderboardClient.tsx` kept a private
 * `RankBadge` that painted EMOJI MEDALS on ranks 1-3. Emoji ignore the palette
 * completely, cannot be tinted, and rasterise differently on every OS — three
 * reasons a rank marker cannot be one. One concept had two implementations and
 * had already drifted, so it now has exactly one, and it lives in the shared
 * leaderboard barrel with the other shared primitives.
 *
 * The V2.1 data voice: a square hairline plate with a mono, tabular numeral —
 * an identifier, not a grey bubble (the rationale the member view documented
 * for its own sub-podium ranks, now applied to every rank on both sides).
 *
 * `app/community-view/[communityId]/__tests__/leaderboard-parity.test.tsx`
 * asserts the two call sites render a BYTE-IDENTICAL chip for the same rank —
 * in the DOM, not in the source — and ratchets the remaining forks (the
 * campaign/onboarding boards, deliberately untouched) so a new one is caught.
 */
export function RankBadge({ rank }: { rank: number }) {
  const medal = rank <= 3 ? MEDALS[rank - 1] : undefined;
  return (
    <span
      data-testid="lb-rank-badge"
      data-medal={medal}
      aria-label={medal ? `Rank ${rank}, ${medal} medal` : `Rank ${rank}`}
      className={`flex h-7 w-7 shrink-0 items-center justify-center border font-mono text-mono-data font-medium tabular-nums ${rankBadgeClass(
        rank,
      )}`}
    >
      {rank}
    </span>
  );
}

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
