"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import {
  CheckCircle2,
  Film,
  Layers,
  RotateCcw,
  Timer,
  Users,
  Video,
} from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { WorkspacePeriodTabs } from "./WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { WorkspacePersonBreakdown } from "./WorkspacePersonBreakdown";
import { WorkspaceActivityFeed } from "./WorkspaceActivityFeed";
import { WorkspaceQueueBars } from "./WorkspaceQueueBars";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import { EditorJobAlertCard } from "@/components/editor/EditorJobAlertCard";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import type { EditorDashboardResponse, WorkspaceActivityItem } from "./types";
import { formatDurationMs, greeting } from "./format";

const WorkspaceTrendChart = dynamic(
  () =>
    import("./WorkspaceTrendChart").then((m) => m.WorkspaceTrendChart),
  {
    ssr: false,
    loading: () => (
      <div className="surface-card flex h-[280px] items-center justify-center">
        <Spinner size="md" />
      </div>
    ),
  },
);

interface EditorStudent {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  videos: { id: string }[];
}

function formatAvgRevisions(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(1);
}

export interface EditorDashboardViewProps {
  /** Optional injected data for tests / storybook. */
  initialData?: EditorDashboardResponse | null;
}

export function EditorDashboardView({ initialData = null }: EditorDashboardViewProps) {
  const { data: session } = useSession();
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [dashboard, setDashboard] = useState<EditorDashboardResponse | null>(initialData);
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [selectedPost, setSelectedPost] = useState<ViewerPlannerPost | null>(null);

  // Requirement H: an activity row click opens the SAME read-only detail as the
  // planner board — reusing the money-free viewer, not a bespoke one. Only rows
  // the backend enriched with a money-free `post` are click-to-open.
  const onSelectActivity = useCallback((item: WorkspaceActivityItem) => {
    if (item.post) setSelectedPost(item.post);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashRes, videosRes] = await Promise.all([
        fetch(`/api/editor/dashboard?period=${period}`),
        fetch("/api/editor/videos"),
      ]);

      let dash: EditorDashboardResponse | null = null;
      if (dashRes.ok) {
        dash = (await dashRes.json()) as EditorDashboardResponse;
      } else if (dashRes.status !== 404) {
        throw new Error(`Dashboard failed (${dashRes.status})`);
      }

      if (!videosRes.ok) throw new Error(`Failed to load students (${videosRes.status})`);
      const videosData = (await videosRes.json()) as { students?: EditorStudent[] };
      const studentList = videosData.students ?? [];

      if (!dash) {
        const perfRes = await fetch(`/api/editor/performance?period=${period}`);
        if (!perfRes.ok) throw new Error(`Failed to load performance (${perfRes.status})`);
        const perfData = (await perfRes.json()) as {
          performance?: {
            videosEdited: number;
            avgEditMs: number | null;
            inEditingNow: number;
            assignedStudents: number;
            avgRevisionsPerVideo?: number | null;
          };
        };
        const p = perfData.performance;
        const inEditing = studentList.reduce((n, s) => n + s.videos.length, 0);
        dash = {
          period,
          overview: {
            videosEdited: p?.videosEdited ?? 0,
            avgEditMs: p?.avgEditMs ?? null,
            avgRevisionsPerVideo: p?.avgRevisionsPerVideo ?? null,
            inEditingNow: p?.inEditingNow ?? inEditing,
            assignedStudents: p?.assignedStudents ?? studentList.length,
            queueTotal: inEditing,
            completedThisWeek: p?.videosEdited ?? 0,
          },
          trend: [],
          byStudent: studentList.map((s) => ({
            id: s.id,
            name: s.name,
            email: s.email,
            image: s.image,
            count: s.videos.length,
            href: `/editor/${s.id}`,
          })),
          queue: [{ label: "Not started editing", count: inEditing }],
          activity: [],
        };
      }

      setDashboard(dash);
      setStudents(studentList);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    if (initialData) return;
    void load();
  }, [load, initialData]);

  const overviewTiles = useMemo(() => {
    const o = dashboard?.overview;
    return [
      { label: "Videos edited", value: o?.videosEdited ?? 0, icon: Video },
      {
        label: "Avg edit time",
        value: formatDurationMs(o?.avgEditMs ?? null),
        icon: Timer,
      },
      {
        label: "Avg revisions",
        value: formatAvgRevisions(o?.avgRevisionsPerVideo),
        icon: RotateCcw,
      },
      { label: "In editing", value: o?.inEditingNow ?? 0, icon: Film },
      { label: "Assigned", value: o?.assignedStudents ?? 0, icon: Users },
      { label: "Queue total", value: o?.queueTotal ?? 0, icon: Layers },
      {
        label: "Completed this week",
        value: o?.completedThisWeek ?? 0,
        icon: CheckCircle2,
        tone: "ok" as const,
      },
    ];
  }, [dashboard]);

  const people = useMemo(
    () =>
      (students ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
        image: s.image,
        href: `/editor/${s.id}`,
        stats: [
          { label: "in editing", value: s.videos.length, icon: Film },
        ],
      })),
    [students],
  );

  const displayName = session?.user?.name ?? "Editor";

  if (error) {
    return (
      <div className="surface-card p-5 text-center">
        <p className="text-body-sm text-[var(--color-danger)]">{error}</p>
      </div>
    );
  }

  if (loading && !dashboard) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={`${greeting()}, ${displayName.split(" ")[0]}`}
        description="Your editing workspace: throughput and queue at a glance."
        actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
      />

      {/* Marketplace work waiting on this editor. Self-hiding (renders null
          while unknown, on error, and for an editor whose scope reaches
          nothing), so it never displaces the tiles below with a wrong number. */}
      <EditorJobAlertCard />

      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={7} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceTrendChart
          data={dashboard?.trend ?? []}
          label="Edits completed"
          loading={loading}
        />
        <WorkspacePersonBreakdown
          title="By student"
          rows={dashboard?.byStudent ?? []}
          loading={loading}
          emptyMessage="No assigned students yet"
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceQueueBars
          title="Queue snapshot"
          bars={dashboard?.queue ?? []}
          loading={loading}
          footerHref="/editor/overall"
          footerLabel="View overall queue"
        />
        <WorkspaceActivityFeed
          items={dashboard?.activity ?? []}
          loading={loading}
          onSelect={onSelectActivity}
        />
      </div>

      <ReadOnlyPostDetail
        post={selectedPost}
        open={selectedPost !== null}
        onClose={() => setSelectedPost(null)}
      />

      <div>
        <h2 className="mb-4 text-heading-2 text-themed">Your students</h2>
        <AssignedPersonGrid
          people={people}
          emptyIcon={<Users className="h-6 w-6" />}
          emptyTitle="No students assigned yet"
          emptyDescription="Once your community assigns a student to you, they show up here."
        />
      </div>
    </div>
  );
}
