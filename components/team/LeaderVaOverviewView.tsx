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

/**
 * TOMBSTONE (2026-08-26): every row carried `warmupCompleted` /
 * `warmupTodayDone` / `warmupTodayTotal` — rendered as "Warmups done" and
 * "Today completion" tiles and as two per-VA stat lines — and the page
 * described itself as "Warmup throughput and assigned creators for every VA".
 * All of them were `WarmupTask` counts and went with the in-app warmup
 * product; `getOrgVasOverview` no longer returns them, so leaving the JSX
 * would have rendered `0` / `NaN%`. This mirrors the same strip already
 * applied to LeaderVaDetailView.
 *
 * The VIEW ITSELF STAYS: it is the org's VA ROSTER — who the seats are and how
 * many creators each is assigned — and it is the only way a leader reaches the
 * per-VA drill-down. That is team management, not warming.
 * See lib/posts/warmup-gate.ts.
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
        stats: [{ label: "creators", value: v.assignedCreators, icon: Users }],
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
      {hideHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-caption text-themed">VA roster</h2>
          <WorkspacePeriodTabs value={period} onChange={setPeriod} />
        </div>
      ) : (
        <div>
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
            <Link
              href={teamHref}
              className="text-[var(--color-primary)] hover:underline"
            >
              Team
            </Link>
            {" / "}
            <span className="text-themed">VA overview</span>
          </p>
          <PageHeader
            title="VA overview"
            description="Assigned creators for every VA."
            actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
          />
        </div>
      )}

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
