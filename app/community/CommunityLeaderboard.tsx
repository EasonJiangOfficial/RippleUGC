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
    <GlassCard className="p-0 overflow-hidden">
      <div className="px-5 py-4 border-b border-themed flex items-center gap-3">
        <Trophy className="w-4 h-4 text-themed-dim" />
        <h3 className="text-caption text-themed">{title}</h3>
        <div className="ml-auto flex items-center gap-1 rounded-lg surface-secondary p-0.5">
          {WINDOWS.map((w) => (
            <button
              key={w.value}
              type="button"
              onClick={() => setWindow(w.value)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                window === w.value
                  ? "bg-[var(--surface)] text-themed shadow-sm"
                  : "text-themed-muted hover:text-themed"
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        // STATIC placeholder rows — `animate-pulse` is an infinite loop, and
        // V2.1 motion is an event, never an ambience.
        <div className="space-y-3 p-5" aria-busy="true" aria-label="Loading leaderboard">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 animate-pulse">
              <div className="w-7 h-7 rounded-full bg-[var(--surface-hover)]" />
              <div className="w-8 h-8 rounded-full bg-[var(--surface-hover)]" />
              <div className="flex-1 h-4 rounded bg-[var(--surface-hover)]" />
              <div className="w-16 h-4 rounded bg-[var(--surface-hover)]" />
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
