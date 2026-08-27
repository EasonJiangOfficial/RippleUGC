"use client";

/**
 * The VA workspace home tiles + assigned-creator roster.
 *
 * TOMBSTONE (2026-08-26): this view was built around the in-app warmup
 * product. It fetched `/api/va/dashboard` (falling back to
 * `/api/va/performance`) for `warmupCompleted` / `warmupTodayDone` /
 * `warmupTodayTotal` / `completionRate`, and rendered a "Warmups done" tile, a
 * "Today x/y" tile, a completion-rate tile, a "Warmups completed" trend chart,
 * a "Today's queue" bar pair footered "Open warmup queue" -> `/va/warmup`, and
 * a recent-warmup activity feed. Every one of those was a `WarmupTask` count.
 * Both endpoints and the queue page are gone, so the panels would have
 * rendered zeroes behind a 404.
 *
 * The VIEW ITSELF STAYS. What is left is ROSTER data the VA seat needs to
 * manage the creators assigned to it — who they are, what they have connected,
 * what they have scheduled — read from `/api/va/creators`, which is unrelated
 * to warming. `VaShiftCard` also stays: it renders the VA's SHIFT PROFILE,
 * which shapes the posting grid (`warmupPreMin` / `warmupPostMin` slot
 * spacing) and is scheduling, not the deleted product.
 *
 * Auto-warmup is still a live PRODUCT — the partner's phone farm warms boosted
 * accounts off-platform. It just has no tasks, counters or queue in this repo.
 * See lib/posts/warmup-gate.ts.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { CalendarClock, Link2, Users } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { VaShiftCard } from "./VaShiftCard";
import { greeting } from "./format";
import {
  greetingNameForPreview,
  usePreviewRoleStatus,
} from "@/lib/org/use-preview-role-status";

interface VaAccount {
  id: string;
  cookieLinked: boolean;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  accounts: VaAccount[];
  upcomingCount: number;
}

export function VaDashboardView() {
  const { data: session } = useSession();
  const [creators, setCreators] = useState<VaCreator[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/va/creators");
      if (!res.ok) throw new Error(`Failed to load creators (${res.status})`);
      const data = (await res.json()) as { creators?: VaCreator[] };
      setCreators(data.creators ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const overviewTiles = useMemo(() => {
    const rows = creators ?? [];
    return [
      { label: "Assigned", value: rows.length, icon: Users },
      {
        label: "Connected accounts",
        value: rows.reduce((n, c) => n + c.accounts.length, 0),
        icon: Link2,
      },
      {
        label: "Upcoming posts",
        value: rows.reduce((n, c) => n + c.upcomingCount, 0),
        icon: CalendarClock,
      },
    ];
  }, [creators]);

  const people = useMemo(
    () =>
      (creators ?? []).map((c) => {
        const linked = c.accounts.filter((a) => a.cookieLinked).length;
        return {
          id: c.id,
          name: c.name,
          email: c.email,
          image: c.image,
          href: `/va/${c.id}`,
          stats: [
            { label: "connected accounts", value: c.accounts.length, icon: Link2 },
            {
              label: "upcoming posts",
              value: c.upcomingCount,
              icon: CalendarClock,
            },
            ...(linked < c.accounts.length && c.accounts.length > 0
              ? [
                  {
                    label: "need cookie link",
                    value: c.accounts.length - linked,
                    icon: Link2,
                  },
                ]
              : []),
          ],
        };
      }),
    [creators],
  );

  // Same rule as the editor workspace: while an owner previews this seat the
  // greeting must name the PREVIEWED VA, not the org. See
  // lib/org/use-preview-role-status.ts.
  const preview = usePreviewRoleStatus();
  const displayName = greetingNameForPreview(preview, session?.user?.name, "VA");

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (loading && !creators) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${greeting()}, ${displayName.split(" ")[0]}`}
        description="Your creator assignments for today."
      />

      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={3} />

      <VaShiftCard />

      <div>
        <h2 className="text-body-sm mb-4 text-themed">Your creators</h2>
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-6 w-6" />}
          emptyTitle="No creators assigned yet"
          emptyDescription="Once a creator is assigned to you, they'll show up here."
        />
      </div>
    </div>
  );
}
