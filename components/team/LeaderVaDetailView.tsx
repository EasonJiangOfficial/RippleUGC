"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, ChevronLeft, Flame, Link2, Percent, Users } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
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
  overviewHref: "/brand/team/va" | "/community/team/va";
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
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (loading && !va) {
    return (
      <div className="relative flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="drop" className="absolute" />
      </div>
    );
  }

  const label = va?.name ?? va?.email ?? "VA";

  return (
    <div className="space-y-6">
      <div>
        <Link
          href={overviewHref}
          className="mb-2 inline-flex items-center gap-1 font-mono text-micro uppercase text-themed-muted transition-colors duration-state ease-state hover:text-themed"
        >
          <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
          VA overview
        </Link>
        <PageHeader
          title={label}
          description={
            va?.name ? (
              <span className="font-mono text-mono-data">{va.email}</span>
            ) : undefined
          }
          actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
        />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={4} />

      <div className="space-y-4">
        <h2 className="text-heading-2 text-themed">Assigned creators</h2>
        {creators.length === 0 ? (
          <div className="surface-card py-10 text-center text-body-sm text-themed-muted">
            No creators assigned to this VA yet.
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {creators.map((creator) => (
              <div key={creator.id} className="surface-card space-y-3 p-5">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar
                    name={creator.name}
                    fallback={creator.email}
                    src={creator.image}
                    size={36}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-heading-3 text-themed">
                      {creator.name ?? creator.email}
                    </p>
                    {creator.name && (
                      <p className="truncate font-mono text-mono-data text-themed-muted">
                        {creator.email}
                      </p>
                    )}
                  </div>
                </div>
                <ul className="space-y-1.5 font-mono text-mono-data nums text-themed-muted">
                  <li className="flex items-center gap-2">
                    <Flame className="h-4 w-4 shrink-0" aria-hidden="true" />
                    Today:{" "}
                    {creator.warmupTodayTotal > 0
                      ? `${creator.warmupTodayDone}/${creator.warmupTodayTotal}`
                      : "—"}
                  </li>
                  <li className="flex items-center gap-2">
                    <Link2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {creator.connectedAccounts} connected accounts
                  </li>
                  <li className="flex items-center gap-2">
                    <CalendarClock className="h-4 w-4 shrink-0" aria-hidden="true" />
                    {creator.upcomingPosts} upcoming posts today
                  </li>
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
