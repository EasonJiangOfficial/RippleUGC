"use client";

/**
 * Community leaderboard with a 7d / 30d / all-time window toggle. Ranks members
 * by total video views across ALL their campaigns. Money-free by design.
 *
 * The rows are the SHARED medal-badge ranked rows (`RankedCreatorRows`) — the
 * exact row treatment the unified `CreatorLeaderboard` renders in its
 * "All creators" view, so /community/leaderboard's full list matches the
 * dashboards: gold/silver/bronze chips on ranks 1/2/3, the creator AVATAR
 * (image, or an initial fallback) beside each name, and a "Show more" expander
 * past ~15 rows. It renders NO @handle list — the payload still decorates the
 * top rows with `accounts`, but the owner asked for the username lines to go
 * (2026-08-08: "I only wanted the usernames removed"). The 7d/30d/all WINDOW
 * control stays — it scopes the fetch, not the row markup.
 *
 * Fetches from a caller-supplied `apiPath` (e.g. `/api/community/leaderboard`
 * or `/api/communities/[id]`) and appends `?window=`. See
 * docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useState } from "react";
import { Trophy, Users } from "lucide-react";
import { Tabs, type TabItem } from "@/components/ui/Tabs";
import { EmptyState } from "@/components/ui/EmptyState";
import { RankedCreatorRows } from "@/components/leaderboard/RankedCreatorRows";
import type {
  CommunityLeaderboardEntry,
  LeaderboardWindow,
} from "@/lib/community/types";

interface CommunityLeaderboardProps {
  /** Endpoint returning a bare CommunityLeaderboardEntry[]. */
  apiPath: string;
  /** PRIMARY row click — the member's detail page. */
  onSelect?: (creatorId: string) => void;
  /** SECONDARY explicit "View as" action per row (read-only session). */
  onViewAs?: (creatorId: string) => void;
  title?: string;
}

const WINDOWS: readonly TabItem<LeaderboardWindow>[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "all", label: "All time" },
];

export function CommunityLeaderboard({
  apiPath,
  onSelect,
  onViewAs,
  title = "Leaderboard",
}: CommunityLeaderboardProps) {
  const [window, setWindow] = useState<LeaderboardWindow>("all");
  const [entries, setEntries] = useState<CommunityLeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  const load = useCallback(
    async (w: LeaderboardWindow) => {
      setIsLoading(true);
      try {
        const sep = apiPath.includes("?") ? "&" : "?";
        const res = await fetch(`${apiPath}${sep}window=${w}`);
        if (!res.ok) throw new Error("load-failed");
        const data: CommunityLeaderboardEntry[] = await res.json();
        setEntries(Array.isArray(data) ? data : []);
      } catch {
        setEntries([]);
      } finally {
        setIsLoading(false);
      }
    },
    [apiPath],
  );

  useEffect(() => {
    load(window);
  }, [load, window]);

  return (
    <div className="overflow-hidden border border-[var(--hairline)] bg-[var(--surface)]">
      <div className="flex flex-wrap items-center gap-3 border-b border-[var(--border-strong)] px-5 py-3">
        <Trophy className="h-4 w-4 shrink-0 text-[var(--color-warning)]" />
        <h3 className="font-mono text-micro uppercase text-themed-muted">
          {title}
        </h3>
        {/* The one segmented control (ui/Tabs). This used to be a fourth
            hand-rolled `surface-secondary p-0.5` tray with a shadowed active
            chip. The window scopes the FETCH, not the row markup. */}
        <Tabs
          className="ml-auto"
          variant="segmented"
          label="Leaderboard window"
          items={WINDOWS}
          value={window}
          onChange={setWindow}
        />
      </div>

      {isLoading ? (
        // STATIC placeholder rows — `animate-pulse` is an infinite loop, and
        // V2.1 motion is an event, never an ambience.
        <div className="space-y-3 p-5" aria-busy="true" aria-label="Loading leaderboard">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3">
              <div className="h-7 w-7 bg-[var(--surface-secondary)]" />
              <div className="h-8 w-8 bg-[var(--surface-secondary)]" />
              <div className="h-4 flex-1 bg-[var(--surface-secondary)]" />
              <div className="h-4 w-16 bg-[var(--surface-secondary)]" />
            </div>
          ))}
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={Users}
          title="Nothing published yet"
          description="No member published a video inside this window. Widen the range, or check back once the next posts land."
        />
      ) : (
        <div className="p-4">
          {/* Server-ranked window payload — rank is positional, identical to
              the server's `rank` field. Primary click opens the member's
              detail page; the explicit per-row "View as" starts the read-only
              session (both handlers come from the page). */}
          <RankedCreatorRows
            entries={entries}
            onSelect={onSelect}
            onViewAs={onViewAs}
          />
        </div>
      )}
    </div>
  );
}
