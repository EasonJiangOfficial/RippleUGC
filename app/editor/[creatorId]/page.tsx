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
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface StudentHead {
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

export default function EditorStudentPlannerPage() {
  const t = useEditorT("workspace");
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
        throw new Error(t("creator.error.notAssigned"));
      }
      if (!res.ok) {
        throw new Error(t("common.error.load", { status: res.status }));
      }
      const json = (await res.json()) as {
        student: StudentHead;
        videos?: { id: string }[];
      };
      setStudent(json.student);
      setVideoCount(json.videos?.length ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("common.error.generic"));
    }
  }, [creatorId, t]);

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
      { label: t("creator.tile.inEditing"), value: videoCount, icon: Film },
    ],
    [videoCount, t],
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
        {
          label: t("creator.tile.videosEdited"),
          value: stats?.videosEdited ?? 0,
          icon: Video,
        },
        {
          label: t("creator.tile.avgEditTime"),
          value: formatDurationMs(stats?.avgEditMs ?? null),
          icon: Timer,
        },
        {
          label: t("creator.tile.inEditingNow"),
          value: stats?.inEditingNow ?? videoCount,
          icon: Film,
        },
      ];
    },
    [videoCount, t],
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
        <RippleLoader
          variant="inline"
          hideLabel
          label={t("creator.loading")}
          size={28}
        />
      </div>
    );
  }

  const label = student.name ?? student.email;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--surface-secondary)] text-sm font-semibold text-themed">
          {initials(student.name, student.email)}
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-heading-3 text-themed">{label}</h1>
          <p className="truncate text-xs text-[var(--glass-text-muted)]">
            {student.email}
          </p>
        </div>
      </div>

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
