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
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { Spinner } from "@/components/ui/Spinner";
import { WorkspacePersonStatsBand } from "@/components/workspace/dashboard/WorkspacePersonStatsBand";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";

interface CreatorHead {
  id: string;
  name: string | null;
  email: string;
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

  return (
    <div className="space-y-6">
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <Avatar name={creator.name} fallback={creator.email} size={40} />
            <span className="min-w-0 truncate">
              {creator.name ?? creator.email}
            </span>
          </span>
        }
        description={
          <span className="block truncate font-mono text-mono-data text-themed-dim">
            {creator.email}
          </span>
        }
      />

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
