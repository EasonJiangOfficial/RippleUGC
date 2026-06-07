"use client";

/**
 * Community leaderboard with a 7d / 30d / all-time window toggle. Ranks members
 * by total video views across ALL their campaigns. Shared by the leader
 * dashboard, the standalone leader leaderboard page, and (via the same shape)
 * the member-facing community page. Money-free by design.
 *
 * Fetches from a caller-supplied `apiPath` (e.g. `/api/community/leaderboard`
 * or `/api/communities/[id]`) and appends `?window=`. See
 * docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Trophy, Eye, Video, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import type {
  CommunityLeaderboardEntry,
  LeaderboardWindow,
} from "@/lib/community/types";

interface CommunityLeaderboardProps {
  /** Endpoint returning a bare CommunityLeaderboardEntry[]. */
  apiPath: string;
  /** Optional click handler per member row (e.g. "View as"). */
  onSelect?: (creatorId: string) => void;
  title?: string;
}

const WINDOWS: { value: LeaderboardWindow; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All time" },
];

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) return <span className="text-lg" title="1st place">&#x1F947;</span>;
  if (rank === 2) return <span className="text-lg" title="2nd place">&#x1F948;</span>;
  if (rank === 3) return <span className="text-lg" title="3rd place">&#x1F949;</span>;
  return (
    <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
      {rank}
    </span>
  );
}

export function CommunityLeaderboard({
  apiPath,
  onSelect,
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
        <Trophy className="w-4 h-4 text-amber-500" />
        <h3 className="text-sm font-semibold text-themed">{title}</h3>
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
        <div className="p-5 space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 animate-pulse">
              <div className="w-7 h-7 rounded-full bg-black/10 dark:bg-white/10" />
              <div className="w-8 h-8 rounded-full bg-black/10 dark:bg-white/10" />
              <div className="flex-1 h-4 rounded bg-black/10 dark:bg-white/10" />
              <div className="w-16 h-4 rounded bg-black/10 dark:bg-white/10" />
            </div>
          ))}
        </div>
      ) : entries.length === 0 ? (
        <div className="p-8 text-center">
          <Users className="w-10 h-10 mx-auto mb-3 text-themed-dim" />
          <p className="text-themed-muted">No published videos in this window</p>
        </div>
      ) : (
        <div className="divide-y divide-themed">
          {entries.map((entry, i) => {
            const clickable = Boolean(onSelect);
            return (
              <motion.div
                key={entry.creatorId}
                initial={{ opacity: 0, x: -8 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: i * 0.03 }}
                onClick={clickable ? () => onSelect?.(entry.creatorId) : undefined}
                className={`flex items-center gap-3 px-5 py-3 transition-colors ${
                  clickable
                    ? "cursor-pointer hover:bg-black/3 dark:hover:bg-white/3"
                    : ""
                }`}
              >
                <RankBadge rank={entry.rank} />
                {entry.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={entry.image}
                    alt={entry.name ?? "Member"}
                    className="w-8 h-8 rounded-full object-cover"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                    {(entry.name ?? "?")[0]?.toUpperCase()}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-themed truncate">
                    {entry.name ?? "Unknown Member"}
                  </p>
                  <div className="flex items-center gap-3 text-xs text-themed-muted">
                    <span className="flex items-center gap-1">
                      <Video className="w-3 h-3" />
                      {entry.videoCount}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1 text-sm font-semibold text-themed">
                  <Eye className="w-3.5 h-3.5 text-themed-dim" />
                  {fmtViews(entry.totalViews)}
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
    </GlassCard>
  );
}
