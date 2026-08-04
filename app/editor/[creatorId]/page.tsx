"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { Film, Timer, Video } from "lucide-react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { DriveFoldersCard } from "@/components/editor/DriveFoldersCard";
import { Avatar } from "@/components/ui/Avatar";
import { PageHeader } from "@/components/ui/PageHeader";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { WorkspacePersonStatsBand } from "@/components/workspace/dashboard/WorkspacePersonStatsBand";
import { formatDurationMs } from "@/components/workspace/dashboard/format";
import type { WorkspaceOverviewTile } from "@/components/workspace/dashboard/types";

interface StudentHead {
  id: string;
  name: string | null;
  email: string;
}

export default function EditorStudentPlannerPage() {
  const params = useParams<{ creatorId: string }>();
  const creatorId = params?.creatorId;
  const [student, setStudent] = useState<StudentHead | null>(null);
  const [videoCount, setVideoCount] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!creatorId) return;
    try {
      const res = await fetch(`/api/editor/creators/${creatorId}/videos`);
      if (res.status === 404) {
        throw new Error("This student isn't assigned to you.");
      }
      if (!res.ok) throw new Error(`Failed to load (${res.status})`);
      const json = (await res.json()) as {
        student: StudentHead;
        videos?: { id: string }[];
      };
      setStudent(json.student);
      setVideoCount(json.videos?.length ?? 0);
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
        ? `/api/editor/planner?creatorId=${encodeURIComponent(creatorId)}`
        : "/api/editor/planner",
    [creatorId],
  );

  const fallbackTiles = useMemo<WorkspaceOverviewTile[]>(
    () => [
      { label: "In editing", value: videoCount, icon: Film },
    ],
    [videoCount],
  );

  const buildTiles = useMemo(
    () => (data: unknown) => {
      const stats = (data as {
        stats?: {
          videosEdited: number;
          avgEditMs: number | null;
          inEditingNow: number;
        };
      }).stats;
      return [
        { label: "Videos edited (30d)", value: stats?.videosEdited ?? 0, icon: Video },
        {
          label: "Avg edit time",
          value: formatDurationMs(stats?.avgEditMs ?? null),
          icon: Timer,
        },
        { label: "In editing now", value: stats?.inEditingNow ?? videoCount, icon: Film },
      ];
    },
    [videoCount],
  );

  if (error) {
    return (
      <div className="surface-card p-6 shadow-[inset_2px_0_0_var(--color-danger)]">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (student === null) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <RippleLoader variant="inline" hideLabel label="Loading this student" size={28} />
      </div>
    );
  }

  const label = student.name ?? student.email;

  return (
    <div className="space-y-8">
      {/* The identity plate rides INSIDE PageHeader's title node — the primitive
          takes an icon component, not an element, so an <Avatar> cannot go in
          its `icon` slot (noted as a gap in the unit report). The email is an
          identifier, so it is set in the mono data voice. */}
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <Avatar name={student.name} fallback={student.email} size={40} />
            <span className="truncate">{label}</span>
          </span>
        }
        description={
          <span className="font-mono text-body-sm">{student.email}</span>
        }
      />

      {creatorId ? (
        <WorkspacePersonStatsBand
          statsEndpoint={`/api/editor/creators/${creatorId}/stats?period=30d`}
          buildTiles={buildTiles}
          fallbackTiles={fallbackTiles}
        />
      ) : null}

      <PlannerViewerBoard
        dataEndpoint={plannerEndpoint}
        viewerRole="EDITOR"
      />

      {creatorId ? <DriveFoldersCard creatorId={creatorId} /> : null}
    </div>
  );
}
