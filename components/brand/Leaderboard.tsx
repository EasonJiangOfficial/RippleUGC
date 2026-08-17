"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Trophy, Eye, Video, Users } from "lucide-react";

interface LeaderboardEntry {
  rank: number;
  creatorId: string;
  name: string | null;
  image: string | null;
  videoCount: number;
  totalViews: number;
}

interface LeaderboardProps {
  campaignId: string;
  apiPath?: string;
}

function fmtViews(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function RankBadge({ rank }: { rank: number }) {
  if (rank === 1) return <span className="text-lg" title="1st place">&#x1F947;</span>;
  if (rank === 2) return <span className="text-lg" title="2nd place">&#x1F948;</span>;
  if (rank === 3) return <span className="text-lg" title="3rd place">&#x1F949;</span>;
  return <span className="w-7 h-7 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">{rank}</span>;
}

export function Leaderboard({ campaignId, apiPath }: LeaderboardProps) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const basePath = apiPath ?? "/api/brand/leaderboard";
    const url = apiPath
      ? basePath
      : `${basePath}?campaignId=${campaignId}`;

    setIsLoading(true);
    fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("Failed to load leaderboard");
        return res.json();
      })
      .then(setEntries)
      .catch(() => setEntries([]))
      .finally(() => setIsLoading(false));
  }, [campaignId, apiPath]);

  if (isLoading) {
    return (
      <div className="chart-card p-6">
        <div className="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 animate-pulse">
              <div className="w-7 h-7 rounded-full bg-black/10 dark:bg-white/10" />
              <div className="w-8 h-8 rounded-full bg-black/10 dark:bg-white/10" />
              <div className="flex-1 h-4 rounded bg-black/10 dark:bg-white/10" />
              <div className="w-16 h-4 rounded bg-black/10 dark:bg-white/10" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <div className="chart-card p-8 text-center">
        <Users className="w-10 h-10 mx-auto mb-3 text-themed-dim" />
        <p className="text-themed-muted">No published videos yet</p>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className="chart-card overflow-hidden"
    >
      <div className="px-5 py-4 border-b border-themed flex items-center gap-3">
        <span
          aria-hidden
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
        >
          <Trophy className="w-[18px] h-[18px]" />
        </span>
        <h3 className="text-[15px] font-semibold tracking-tight text-themed">
          Leaderboard
        </h3>
      </div>
      <div className="divide-y divide-themed">
        {entries.map((entry, i) => (
          <motion.div
            key={entry.creatorId}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: i * 0.04 }}
            className="flex items-center gap-3 px-5 py-3 hover:bg-black/3 dark:hover:bg-white/3 transition-colors"
          >
            <RankBadge rank={entry.rank} />
            {entry.image ? (
              <img
                src={entry.image}
                alt={entry.name ?? "Creator"}
                className="w-8 h-8 rounded-full object-cover"
              />
            ) : (
              <div className="w-8 h-8 rounded-full surface-secondary flex items-center justify-center text-xs font-bold text-themed-muted">
                {(entry.name ?? "?")[0]?.toUpperCase()}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-themed truncate">
                {entry.name ?? "Unknown Creator"}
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
        ))}
      </div>
    </motion.div>
  );
}
