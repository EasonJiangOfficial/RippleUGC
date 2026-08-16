"use client";

/**
 * Community LEADER leaderboard page — the dedicated nav destination
 * (`/community/leaderboard`). HERO: the shared top-5 all-time CARD leaderboard
 * (`CreatorLeaderboard`, Most Views / Most Videos client-side toggle over the
 * full roster — cards-only here, since the fuller list lives right below).
 * Below it, the member list with its 7d/30d/all window toggle and the SAME
 * medal-badge ranked rows the dashboards' "All creators" view renders.
 * Clicking a card or row opens the MEMBER'S DETAIL PAGE; the explicit per-card
 * / per-row "View as" control starts the read-only session — the same pair of
 * affordances both leader dashboards now offer (it used to be view-as-only
 * here, which made /community/creators/[id] unreachable from the ranking).
 * Money-free. See docs/plans/community-feature.md.
 */
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Trophy } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import type { CommunityLeaderboardEntry } from "@/lib/community/types";
import { CreatorLeaderboard } from "@/components/leaderboard/CreatorLeaderboard";
import { CommunityLeaderboard } from "../CommunityLeaderboard";

export default function CommunityLeaderboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [topEntries, setTopEntries] = useState<CommunityLeaderboardEntry[]>([]);
  const [topLoading, setTopLoading] = useState(true);

  // One all-time fetch for the hero cards (the card row is all-time by design;
  // the fuller list below owns the 7d/30d window). The FULL roster feeds the
  // cards so the Most Videos re-sort stays honest. (The payload still carries
  // per-platform `accounts`; no leaderboard view renders them — see
  // components/leaderboard/__tests__/avatar-not-handles.test.tsx.)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/community/leaderboard?window=all");
        if (!res.ok) throw new Error("load-failed");
        const data: CommunityLeaderboardEntry[] = await res.json();
        if (!cancelled) {
          setTopEntries(Array.isArray(data) ? data : []);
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

  /** PRIMARY click — the member's detail page (non-destructive, and the only
   *  way this ranking could reach /community/creators/[id]). */
  const openMember = useCallback(
    (creatorId: string) => {
      router.push(`/community/creators/${creatorId}`);
    },
    [router],
  );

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
        // Follow the start-route redirect. Never fall back to /dashboard —
        // that is the individual-creator Analytics surface this flow must
        // not open (student community UI is /community-view/{id}).
        const dest =
          typeof body.redirect === "string" ? body.redirect : null;
        if (!dest || dest === "/dashboard") {
          throw new Error("Could not open student view");
        }
        router.push(dest);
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

      {/* Hero: the shared top-5 card leaderboard (all-time, re-sortable).
          Cards-only — no "All creators" toggle here, because the fuller
          windowed list below IS that view for this page. */}
      <CreatorLeaderboard
        entries={topEntries}
        isLoading={topLoading}
        onSelect={openMember}
        onViewAs={viewAs}
      />

      {/* Fuller member list — 7d/30d/all window toggle + the shared
          medal-badge ranked rows. Same two affordances as the hero cards. */}
      <CommunityLeaderboard
        apiPath="/api/community/leaderboard"
        onSelect={openMember}
        onViewAs={viewAs}
        title="Top members"
      />
    </div>
  );
}
