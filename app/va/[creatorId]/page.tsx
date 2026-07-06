"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CalendarClock, Flame, Link2 } from "lucide-react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspacePersonStatsBand } from "@/components/workspace/dashboard/WorkspacePersonStatsBand";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";

interface CreatorHead {
  id: string;
  name: string | null;
  email: string;
}

function initials(name: string | null, email: string): string {
  const base = (name ?? email).trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.slice(0, 2).toUpperCase();
}

export default function VaStudentPlannerPage() {
  const params = useParams<{ creatorId: string }>();
  const creatorId = params?.creatorId;
  const [creator, setCreator] = useState<CreatorHead | null>(null);
  const [taskStats, setTaskStats] = useState({ total: 0, done: 0 });
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/va/creators/${creatorId}/warmup`);
      if (res.status === 404) {
        throw new Error("This student isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as {
        creator: CreatorHead;
        tasks?: { status: string }[];
      };
      setCreator(json.creator);
      const tasks = json.tasks ?? [];
      const done = tasks.filter((t) =>
        ["DONE", "QA_PASSED"].includes(t.status),
      ).length;
      setTaskStats({ total: tasks.length, done });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    }
  }, [creatorId]);

  useEffect(() => {
    void load();
  }, [load]);

  const plannerEndpoint = useMemo(
    () =>
      creatorId
        ? `/api/va/planner?creatorId=${encodeURIComponent(creatorId)}`
        : "/api/va/planner",
    [creatorId],
  );

  const fallbackTiles = useMemo<WorkspaceOverviewTile[]>(
    () => [
      {
        label: "Today's warmups",
        value:
          taskStats.total > 0
            ? `${taskStats.done}/${taskStats.total}`
            : "—",
        icon: Flame,
        colorClass: "text-[var(--color-warning)]",
      },
    ],
    [taskStats],
  );

  const buildTiles = useMemo(
    () => (data: unknown) => {
      const stats = (data as {
        stats?: {
          warmupTodayDone: number;
          warmupTodayTotal: number;
          connectedAccounts: number;
          upcomingPosts: number;
        };
      }).stats;
      const total = stats?.warmupTodayTotal ?? taskStats.total;
      const done = stats?.warmupTodayDone ?? taskStats.done;
      return [
        {
          label: "Today's warmups",
          value: total > 0 ? `${done}/${total}` : "—",
          icon: Flame,
          colorClass: "text-[var(--color-warning)]",
        },
        {
          label: "Connected accounts",
          value: stats?.connectedAccounts ?? 0,
          icon: Link2,
        },
        {
          label: "Upcoming posts",
          value: stats?.upcomingPosts ?? 0,
          icon: CalendarClock,
        },
      ];
    },
    [taskStats],
  );

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
    );
  }

  if (creator === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  const label = creator.name ?? creator.email;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
            {initials(creator.name, creator.email)}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold text-themed">{label}</h1>
            <p className="truncate text-xs text-[var(--glass-text-muted)]">
              {creator.email}
            </p>
          </div>
        </div>
        <Link
          href={`/va/${creatorId}/warmup`}
          className="inline-flex items-center gap-1.5 rounded-xl border border-themed px-3 py-2 text-sm font-medium text-themed-muted transition hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <Flame className="h-4 w-4 text-[var(--color-warning)]" />
          Warmup tasks
        </Link>
      </div>

      {creatorId ? (
        <WorkspacePersonStatsBand
          statsEndpoint={`/api/va/creators/${creatorId}/stats?period=30d`}
          buildTiles={buildTiles}
          fallbackTiles={fallbackTiles}
        />
      ) : null}

      <PlannerViewerBoard dataEndpoint={plannerEndpoint} viewerRole="VA" />
    </div>
  );
}
