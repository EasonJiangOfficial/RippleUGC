"use client";

/**
 * VaDashboardView — the VA's own workspace home: their SHIFT and their assigned
 * creators.
 *
 * TOMBSTONE (2026-08-08): this was a warmup dashboard. It rendered
 * "Warmups done" / "Today x/y" / "Completion rate" tiles, a warmup-completion
 * trend chart, a per-creator warmup breakdown, a "Today's queue" bar chart
 * linking to `/va/warmup`, and a warmup activity feed — all fed by
 * `GET /api/va/dashboard` (`lib/va/dashboard.ts`) with a
 * `GET /api/va/performance` (`lib/va/analytics.ts`) fallback. Every one of those
 * read the `WarmupTask` table. The in-app warmup product was deleted, so the
 * warmup surfaces went with it and what remains is the part that was never
 * warmup: the shift editor and the assigned-creator grid, both fed by
 * `GET /api/va/creators`.
 */
import { useCallback, useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { CalendarClock, Link2, Users } from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { VaShiftCard } from "./VaShiftCard";
import type { VaDashboardResponse } from "./types";
import { greeting } from "./format";
import { useMemo } from "react";
import dynamic from "next/dynamic";
import { WorkspacePeriodTabs } from "./WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { WorkspacePersonBreakdown } from "./WorkspacePersonBreakdown";
import { WorkspaceActivityFeed } from "./WorkspaceActivityFeed";
import { WorkspaceQueueBars } from "./WorkspaceQueueBars";
import {
  greetingNameForPreview,
  usePreviewRoleStatus,
} from "@/lib/org/use-preview-role-status";

const WorkspaceTrendChart = dynamic(
  () =>
    import("./WorkspaceTrendChart").then((m) => m.WorkspaceTrendChart),
  {
    ssr: false,
    loading: () => (
      <div className="surface-card flex h-[280px] items-center justify-center rounded-2xl">
        <Spinner size="md" />
      </div>
    ),
  },
);

interface VaAccount {
  id: string;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  accounts: VaAccount[];
  upcomingCount: number;
}

export interface VaDashboardViewProps {
  initialCreators?: VaCreator[] | null;
}

export function VaDashboardView({ initialCreators = null }: VaDashboardViewProps) {
  const { data: session } = useSession();
  const [creators, setCreators] = useState<VaCreator[] | null>(initialCreators);
  const [loading, setLoading] = useState(!initialCreators);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, creatorsRes] = await Promise.all([
        fetch(`/api/va/dashboard?period=${period}`),
        fetch("/api/va/creators"),
      ]);

      let dash: VaDashboardResponse | null = null;
      if (dashRes.ok) {
        dash = (await dashRes.json()) as VaDashboardResponse;
      } else if (dashRes.status !== 404) {
        throw new Error(`Dashboard failed (${dashRes.status})`);
      }

      if (!creatorsRes.ok) throw new Error(`Failed to load creators (${creatorsRes.status})`);
      const creatorsData = (await creatorsRes.json()) as { creators?: VaCreator[] };
      const creatorList = creatorsData.creators ?? [];

      if (!dash) {
        const perfRes = await fetch(`/api/va/performance?period=${period}`);
        if (!perfRes.ok) throw new Error(`Failed to load performance (${perfRes.status})`);
        const perfData = (await perfRes.json()) as {
          performance?: {
            warmupCompleted: number;
            warmupTodayTotal: number;
            warmupTodayDone: number;
            assignedCreators: number;
          };
        };
        const p = perfData.performance;
        const todayTotal = p?.warmupTodayTotal ?? 0;
        const todayDone = p?.warmupTodayDone ?? 0;
        dash = {
          period,
          overview: {
            warmupCompleted: p?.warmupCompleted ?? 0,
            warmupTodayDone: todayDone,
            warmupTodayTotal: todayTotal,
            assignedCreators: p?.assignedCreators ?? creatorList.length,
            upcomingPosts: creatorList.reduce((n, c) => n + c.upcomingCount, 0),
            completionRate: todayTotal > 0 ? todayDone / todayTotal : null,
          },
          trend: [],
          byCreator: creatorList.map((c) => ({
            id: c.id,
            name: c.name,
            email: c.email,
            image: c.image,
            count: c.accounts.length,
            href: `/va/${c.id}`,
          })),
          // Progress, not status: what is done takes the accent and what is
          // left takes the neutral rung. Green/amber read as pass/warn on a
          // queue where "remaining" is simply the rest of the day.
          todayQueue: [
            { label: "Done", count: todayDone, colorClass: "bg-[var(--color-primary)]" },
            {
              label: "Remaining",
              count: Math.max(0, todayTotal - todayDone),
              colorClass: "bg-[var(--surface-hover)]",
            },
          ],
          activity: [],
        };
      }

      setDashboard(dash);
      setCreators(creatorList);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialCreators) return;
    void load();
  }, [load, initialData]);

  const overviewTiles = useMemo(() => {
    const o = dashboard?.overview;
    const todayTotal = o?.warmupTodayTotal ?? 0;
    const todayDone = o?.warmupTodayDone ?? 0;
    return [
      {
        label: "Warmups done",
        value: o?.warmupCompleted ?? 0,
        icon: Flame,
      },
      {
        label: "Today",
        value: todayTotal > 0 ? `${todayDone}/${todayTotal}` : "—",
        icon: Flame,
      },
      { label: "Assigned", value: o?.assignedCreators ?? 0, icon: Users },
      {
        label: "Upcoming posts",
        value: o?.upcomingPosts ?? 0,
        icon: CalendarClock,
      },
      {
        label: "Completion rate",
        value: formatRate(o?.completionRate ?? null),
        icon: Percent,
        colorClass: "text-[var(--color-success)]",
      },
    ];
  }, [dashboard]);

  const people = useMemo(
    () =>
      (creators ?? []).map((c) => {
        const warmupOn = c.accounts.filter((a) => a.autoWarmup).length;
        const linked = c.accounts.filter((a) => a.cookieLinked).length;
        return {
          id: c.id,
          name: c.name,
          email: c.email,
          image: c.image,
          href: `/va/${c.id}`,
          stats: [
            { label: "connected accounts", value: c.accounts.length, icon: Link2 },
            { label: "upcoming posts", value: c.upcomingCount, icon: CalendarClock },
            ...(warmupOn > 0
              ? [{ label: "on auto-warmup", value: warmupOn, icon: Flame }]
              : []),
            ...(linked < c.accounts.length && c.accounts.length > 0
              ? [{
                  label: "need cookie link",
                  value: c.accounts.length - linked,
                  icon: Link2,
                }]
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

  const people = (creators ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    email: c.email,
    image: c.image,
    href: `/va/${c.id}`,
    stats: [
      { label: "connected accounts", value: c.accounts.length, icon: Link2 },
      { label: "upcoming posts", value: c.upcomingCount, icon: CalendarClock },
    ],
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-heading-3 text-themed">
            {greeting()}, {displayName.split(" ")[0]}
          </h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Warmup progress and creator assignments for today.
          </p>
        </div>
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={6} />

      <VaShiftCard />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceTrendChart
          data={dashboard?.trend ?? []}
          label="Warmups completed"
          color="var(--chart-1)"
          loading={loading}
        />
        <WorkspacePersonBreakdown
          title="By creator"
          rows={dashboard?.byCreator ?? []}
          loading={loading}
          emptyMessage="No assigned creators yet"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceQueueBars
          title="Today's queue"
          bars={dashboard?.todayQueue ?? []}
          loading={loading}
          footerHref="/va/warmup"
          footerLabel="Open warmup queue"
        />
        <WorkspaceActivityFeed items={dashboard?.activity ?? []} loading={loading} />
      </div>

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
