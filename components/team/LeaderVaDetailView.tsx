"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CalendarClock, ChevronLeft, Link2, Users } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { WorkspacePeriodTabs } from "@/components/workspace/dashboard/WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "@/components/workspace/dashboard/WorkspaceOverviewTiles";
import type { WorkspacePeriod } from "@/lib/workspace/period";

/**
 * TOMBSTONE (2026-08-08): the head carried `warmupCompleted` /
 * `warmupTodayDone` / `warmupTodayTotal` (rendered as "Warmups done", "Today
 * x/y" and a completion-rate tile) and each creator row carried
 * `warmupTodayDone` / `warmupTodayTotal` (a "Today: x/y" line). All of them
 * were `WarmupTask` counts and went with the in-app warmup product;
 * `getOrgVaDetail` no longer returns them, so leaving the JSX would have
 * rendered `undefined` / `NaN%`. See lib/posts/warmup-gate.ts.
 */
interface VaHead {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  assignedCreators: number;
}

interface VaCreator {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  connectedAccounts: number;
  upcomingPosts: number;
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
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link
            href={overviewHref}
            className="inline-flex items-center gap-1 text-xs text-[var(--glass-text-muted)] hover:underline"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Team / VAs
          </Link>
          <h1 className="mt-1 text-heading-3 text-themed">{label}</h1>
          {va?.name && (
            <p className="text-xs text-[var(--glass-text-muted)]">{va.email}</p>
          )}
        </div>
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={tiles} loading={loading} columns={2} />

      <div className="space-y-4">
        <h2 className="text-body-sm text-themed">Assigned creators</h2>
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
