"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, ChevronLeft, Flame, Link2, Percent, Users } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspacePeriodTabs } from "@/components/workspace/dashboard/WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import type { WorkspacePeriod } from "@/lib/workspace/period";

interface VaHead {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  warmupCompleted: number;
  warmupTodayDone: number;
  warmupTodayTotal: number;
  assignedCreators: number;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  warmupTodayDone: number;
  warmupTodayTotal: number;
  connectedAccounts: number;
  upcomingPosts: number;
}

function formatRate(done: number, total: number): string {
  if (total <= 0) return "—";
  return `${Math.round((done / total) * 100)}%`;
}

export interface LeaderVaDetailViewProps {
  vaId: string;
  detailEndpoint: string;
  /** The VAs tab of the org's Team page. Was the retired /{org}/team/va
   *  overview page, which is now a redirect — pointing at it would cost the
   *  reader an extra hop on every "back" click. */
  overviewHref: "/brand/team?tab=vas" | "/community/team?tab=vas";
}

export function LeaderVaDetailView({
  vaId,
  detailEndpoint,
  overviewHref,
}: LeaderVaDetailViewProps) {
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [va, setVa] = useState<VaHead | null>(null);
  const [creators, setCreators] = useState<VaCreator[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${detailEndpoint}?period=${period}`);
      if (res.status === 404) throw new Error("VA not found");
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const data = (await res.json()) as {
        va?: VaHead;
        creators?: VaCreator[];
      };
      setVa(data.va ?? null);
      setCreators(data.creators ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, [detailEndpoint, period]);

  useEffect(() => {
    void load();
  }, [load]);

  const tiles = useMemo(() => {
    if (!va) return [];
    return [
      {
        label: "Warmups done",
        value: va.warmupCompleted,
        icon: Flame,
        colorClass: "text-[var(--color-warning)]",
      },
      {
        label: "Today",
        value:
          va.warmupTodayTotal > 0
            ? `${va.warmupTodayDone}/${va.warmupTodayTotal}`
            : "—",
        icon: Flame,
      },
      {
        label: "Completion rate",
        value: formatRate(va.warmupTodayDone, va.warmupTodayTotal),
        icon: Percent,
      },
      { label: "Assigned creators", value: va.assignedCreators, icon: Users },
    ];
  }, [va]);

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (loading && !va) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const label = va?.name ?? va?.email ?? "VA";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            href={overviewHref}
            className="inline-flex items-center gap-1 text-xs text-[var(--glass-text-muted)] hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Team / VAs
          </Link>
          <h1 className="mt-1 text-2xl font-bold text-themed">{label}</h1>
          {va?.name && (
            <p className="text-xs text-[var(--glass-text-muted)]">{va.email}</p>
          )}
        </div>
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />

      <div className="space-y-4">
        <h2 className="text-lg font-semibold text-themed">Assigned creators</h2>
        {creators.length === 0 ? (
          <GlassCard className="py-10 text-center text-sm text-[var(--glass-text-muted)]">
            No creators assigned to this VA yet.
          </GlassCard>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {creators.map((creator) => (
              <GlassCard key={creator.id} className="space-y-3">
                <div>
                  <p className="font-semibold text-themed">
                    {creator.name ?? creator.email}
                  </p>
                  {creator.name && (
                    <p className="text-xs text-[var(--glass-text-muted)]">
                      {creator.email}
                    </p>
                  )}
                </div>
                <ul className="space-y-1.5 text-sm text-[var(--glass-text-muted)]">
                  <li className="flex items-center gap-2">
                    <Flame className="h-4 w-4 shrink-0" />
                    Today:{" "}
                    {creator.warmupTodayTotal > 0
                      ? `${creator.warmupTodayDone}/${creator.warmupTodayTotal}`
                      : "—"}
                  </li>
                  <li className="flex items-center gap-2">
                    <Link2 className="h-4 w-4 shrink-0" />
                    {creator.connectedAccounts} connected accounts
                  </li>
                  <li className="flex items-center gap-2">
                    <CalendarClock className="h-4 w-4 shrink-0" />
                    {creator.upcomingPosts} upcoming posts today
                  </li>
                </ul>
              </GlassCard>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
