"use client";

/**
 * Community LEADER leaderboard page — standalone view of members ranked by
 * total video views with a 7d/30d/all window toggle. The dashboard embeds the
 * same component; this is the dedicated nav destination
 * (`/community/leaderboard`). Clicking a row starts a read-only "View as"
 * session. Money-free. See docs/plans/community-feature.md.
 */
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Trophy } from "lucide-react";
import { useToast } from "@/lib/toast-context";
import { CommunityLeaderboard } from "../CommunityLeaderboard";

export default function CommunityLeaderboardPage() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);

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

      <CommunityLeaderboard
        apiPath="/api/community/leaderboard"
        onSelect={viewAs}
        title="Top members"
      />
    </div>
  );
}
