"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Users } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { WorkspacePeriodTabs } from "@/components/workspace/dashboard/WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { Flame, Percent } from "lucide-react";

/**
 * TOMBSTONE (2026-08-08): each row also carried `warmupCompleted`,
 * `warmupTodayDone` and `warmupTodayTotal`, and this view rendered them as a
 * "Warmups done" tile, a "Today completion" rate and two per-VA stat chips.
 * Every one of those was a `WarmupTask` count and went with the in-app warmup
 * product — see lib/posts/warmup-gate.ts. `getOrgVasOverview` no longer returns
 * them, so leaving the JSX would have rendered `undefined` / `NaN%`.
 */
interface VaRow {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  assignedCreators: number;
}

export interface LeaderVaOverviewViewProps {
  overviewEndpoint: string;
  pageBase: "/brand/team/va" | "/community/team/va";
  teamHref: "/brand/team" | "/community/team";
  /**
   * True on the unified Team page's VAs tab, which already names the subject.
   * Drops ONLY the breadcrumb + <h1> + subtitle: the breadcrumb's "Team" crumb
   * would link to the page it is already on, and the <h1> would be the second
   * one on that page. Period tabs, tiles and the person grid are unaffected.
   * Defaults to false so standalone callers are unchanged.
   */
  hideHeader?: boolean;
}

export function LeaderVaOverviewView({
  overviewEndpoint,
  pageBase,
  teamHref,
  hideHeader = false,
}: LeaderVaOverviewViewProps) {
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [vas, setVas] = useState<VaRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${overviewEndpoint}?period=${period}`);
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as { vas?: VaRow[] };
      setVas(data.vas ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, [overviewEndpoint, period]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = useMemo(() => {
    const rows = vas ?? [];
    return {
      vas: rows.length,
      creators: rows.reduce((n, r) => n + r.assignedCreators, 0),
    };
  }, [vas]);

  const tiles = useMemo(
    () => [
      { label: "VAs", value: totals.vas, icon: Users },
      { label: "Assigned creators", value: totals.creators, icon: Users },
      {
        label: "Today completion",
        value: totals.todayRate,
        icon: Percent,
        colorClass: "text-[var(--color-success)]",
      },
    ],
    [totals],
  );

  const people = useMemo(
    () =>
      (vas ?? []).map((v) => ({
        id: v.userId,
        name: v.name,
        email: v.email,
        image: v.image,
        href: `${pageBase}/${v.userId}`,
        stats: [
          {
            label: "warmups done",
            value: v.warmupCompleted,
            icon: Flame,
          },
          {
            label: "today",
            value:
              v.warmupTodayTotal > 0
                ? `${v.warmupTodayDone}/${v.warmupTodayTotal}`
                : "—",
            icon: Flame,
          },
          { label: "creators", value: v.assignedCreators, icon: Users },
        ],
      })),
    [vas, pageBase],
  );

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-center justify-between gap-4"
      >
        {hideHeader && (
          <h2 className="text-caption text-themed">VA activity</h2>
        )}
        {!hideHeader && (
          <div>
            <p className="text-xs text-[var(--glass-text-muted)]">
              <Link href={teamHref} className="hover:underline">
                Team
              </Link>
              {" / "}
              <span className="text-themed">VA overview</span>
            </p>
            <h1 className="mt-1 text-heading-3 text-themed">VA overview</h1>
            <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
              Warmup throughput and assigned creators for every VA.
            </p>
          </div>
        )}
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={2} />

      {loading && !vas ? (
        <div className="relative flex min-h-[30vh] items-center justify-center">
          <RippleLoader variant="drop" className="absolute" />
        </div>
      ) : (
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-8 w-8 text-themed-dim" />}
          emptyTitle="No VAs yet"
          emptyDescription="Invite VAs on the Roster tab, then assign creators to them below."
        />
      )}
    </div>
  );
}
