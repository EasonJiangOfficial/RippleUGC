"use client";

/**
 * /va/[creatorId] — one assigned student's planner + a small stats band.
 *
 * TOMBSTONE (2026-08-08): the head loaded `GET /api/va/creators/[id]/warmup`
 * (that student's daily `WarmupTask` rows) to render a "Today's warmups x/y"
 * tile, and the header carried a "Warmup tasks" link to `/va/[id]/warmup`.
 * Both went with the in-app warmup product; the creator head now comes from the
 * money-free `/api/va/creators/[id]/stats` read the band already made.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { CalendarClock, Link2 } from "lucide-react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspacePersonStatsBand } from "@/components/workspace/dashboard/WorkspacePersonStatsBand";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";
import Link from "next/link";
import { Flame } from "lucide-react";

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
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/va/creators/${creatorId}/stats`);
      if (res.status === 404) {
        throw new Error("This student isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as { creator: CreatorHead };
      setCreator(json.creator);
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
    () => [{ label: "Upcoming posts", value: "—", icon: CalendarClock }],
    [],
  );

  const buildTiles = useMemo(
    () => (data: unknown) => {
      const stats = (data as {
        stats?: {
          connectedAccounts: number;
          upcomingPosts: number;
        };
      }).stats;
      return [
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
    [],
  );

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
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
            <h1 className="truncate text-heading-3 text-themed">{label}</h1>
            <p className="truncate text-xs text-[var(--glass-text-muted)]">
              {creator.email}
            </p>
          </div>
        </div>
        <Link
          href={`/va/${creatorId}/warmup`}
          className="inline-flex items-center gap-1.5 rounded-xl border border-themed px-3 py-2 text-sm font-medium text-themed-muted transition hover:bg-[var(--surface-hover)] hover:text-themed"
        >
          <Flame className="h-4 w-4 text-themed-dim" />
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
