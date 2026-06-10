"use client";

/**
 * Community LEADER leaderboard page — the dedicated nav destination
 * (`/community/leaderboard`). HERO: the shared top-5 all-time CARD leaderboard
 * (`TopFiveLeaderboard`, Most Views / Most Videos client-side toggle, top ~10
 * fetched so the re-sort stays honest). Below it, the fuller member list with
 * its 7d/30d/all window toggle. Clicking a card or row starts a read-only
 * "View as" session. Money-free. See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Trophy } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";
import {
  TopFiveLeaderboard,
  TOP_FIVE_SOURCE_ROWS,
} from "@/components/leaderboard/TopFiveLeaderboard";
import { CommunityLeaderboard } from "../CommunityLeaderboard";

export default function CommunityLeaderboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [topEntries, setTopEntries] = useState<CommunityLeaderboardEntry[]>([]);
  const [topLoading, setTopLoading] = useState(true);

  // One all-time fetch for the hero cards (the card row is all-time by design;
  // the fuller list below owns the 7d/30d window). Top rows carry @handles.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/community/leaderboard?window=all");
        if (!res.ok) throw new Error("load-failed");
        const data: CommunityLeaderboardEntry[] = await res.json();
        if (!cancelled) {
          setTopEntries(
            Array.isArray(data) ? data.slice(0, TOP_FIVE_SOURCE_ROWS) : [],
          );
        }
      } catch {
        // The hero degrades to its empty state; the list below still loads.
        if (!cancelled) setTopEntries([]);
      } finally {
        if (!cancelled) setTopLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const viewAs = useCallback(
    async (creatorId: string) => {
      if (busy) return;
      setBusy(true);
      try {
        const res = await fetch(`/api/community/impersonate/${creatorId}`, {
          method: "POST",
        });
        if (!res.ok) {
          const body = await res
            .json()
            .catch(() => ({ error: "Could not start view-as session" }));
          throw new Error(body.error ?? `HTTP ${res.status}`);
        }
        const body: { redirect?: string } = await res.json();
        router.push(body.redirect ?? "/dashboard");
      } catch (err: unknown) {
        toast.error(
          err instanceof Error ? err.message : "Could not start view-as session",
        );
        setBusy(false);
      }
    },
    [busy, router, toast],
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Trophy className="h-6 w-6 text-amber-500" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-themed">
            Community{" "}
            <span className="font-display italic text-blue-600 dark:text-blue-400">
              leaderboard
            </span>
          </h1>
          <p className="mt-1 text-sm text-themed-muted">
            Members ranked by total video views across all their campaigns.
          </p>
        </div>
      </div>

      {/* Hero: the shared top-5 card leaderboard (all-time, re-sortable). */}
      <TopFiveLeaderboard
        entries={topEntries}
        isLoading={topLoading}
        onSelect={viewAs}
      />

      {/* Fuller member list with its own 7d/30d/all window toggle. */}
      <CommunityLeaderboard
        apiPath="/api/community/leaderboard"
        onSelect={viewAs}
        title="Top members"
      />
    </div>
  );
}
