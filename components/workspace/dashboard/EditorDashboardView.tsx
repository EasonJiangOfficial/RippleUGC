"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { GlassCard } from "@/components/ui/GlassCard";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { ScheduledPostsPagination } from "@/components/posts/ScheduledPostsPagination";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { WorkspacePeriodTabs } from "./WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { WorkspacePersonBreakdown } from "./WorkspacePersonBreakdown";
import { WorkspaceActivityFeed } from "./WorkspaceActivityFeed";
import { WorkspaceQueueBars } from "./WorkspaceQueueBars";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import type { EditorDashboardResponse, WorkspaceActivityItem } from "./types";
import { formatDurationMs, greeting, withPeriod } from "./format";
import {
  greetingNameForPreview,
  usePreviewRoleStatus,
} from "@/lib/org/use-preview-role-status";


const CHART_FALLBACK = (
  <div className="surface-card flex h-[280px] items-center justify-center rounded-2xl">
    <Spinner size="md" />
  </div>
);

const WorkspaceTrendChart = dynamic(
  () => import("./WorkspaceTrendChart").then((m) => m.WorkspaceTrendChart),
  { ssr: false, loading: () => CHART_FALLBACK },
);

const WorkspaceDistributionChart = dynamic(
  () =>
    import("./WorkspaceDistributionChart").then((m) => m.WorkspaceDistributionChart),
  { ssr: false, loading: () => CHART_FALLBACK },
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

const ACTIVITY_PAGE_SIZE = 5;

export interface EditorDashboardViewProps {
  /** Optional injected data for tests / storybook. */
  initialData?: EditorDashboardResponse | null;
}

export function EditorDashboardView({ initialData = null }: EditorDashboardViewProps) {
  const { data: session } = useSession();
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [dashboard, setDashboard] = useState<EditorDashboardResponse | null>(initialData);
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  const [hasOrgRelationship, setHasOrgRelationship] = useState(
    initialData?.hasOrgRelationship ?? false,
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [selectedPost, setSelectedPost] = useState<ViewerPlannerPost | null>(null);
  const [activityPage, setActivityPage] = useState(1);

  const onSelectActivity = useCallback((item: WorkspaceActivityItem) => {
    if (item.post) setSelectedPost(item.post);
  }, []);

  const loadToken = useRef(0);

  const load = useCallback(async () => {
    const token = ++loadToken.current;
    const isStale = () => token !== loadToken.current;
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
      const videosData = (await videosRes.json()) as {
        students?: EditorStudent[];
        hasOrgRelationship?: boolean;
      };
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
          hasOrgRelationship?: boolean;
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
          hasOrgRelationship: perfData.hasOrgRelationship,
        };
      }

      if (isStale()) return;
      setDashboard(dash);
      setStudents(studentList);
      setActivityPage(1);
      setHasOrgRelationship(
        dash.hasOrgRelationship ?? videosData.hasOrgRelationship ?? false,
      );
    } catch (e) {
      if (isStale()) return;
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    if (initialData) return;
    void load();
  }, [load, initialData]);

  useEffect(
    () => () => {
      loadToken.current += 1;
    },
    [],
  );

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
      ...(hasOrgRelationship
        ? [{ label: "Assigned clients", value: o?.assignedStudents ?? 0, icon: Users }]
        : []),
      { label: "Queue total", value: o?.queueTotal ?? 0, icon: Layers },
      {
        label: "Completed this week",
        value: o?.completedThisWeek ?? 0,
        icon: CheckCircle2,
        colorClass: "text-[var(--color-success)]",
      },
    ];
  }, [dashboard, hasOrgRelationship]);

  const overviewColumns: 6 | 7 = overviewTiles.length === 7 ? 7 : 6;

  const activity = dashboard?.activity ?? [];
  const activityPageCount = Math.max(1, Math.ceil(activity.length / ACTIVITY_PAGE_SIZE));
  const clampedActivityPage = Math.min(activityPage, activityPageCount);
  const pagedActivity = activity.slice(
    (clampedActivityPage - 1) * ACTIVITY_PAGE_SIZE,
    clampedActivityPage * ACTIVITY_PAGE_SIZE,
  );

  const people = useMemo(
    () =>
      (students ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
        image: s.image,
        href: `/editor/${s.id}`,
        stats: [{ label: "in editing", value: s.videos.length, icon: Film }],
      })),
    [students],
  );

  // An owner previewing this seat is NOT the person whose work is on screen:
  // rc_preview_role caps `teamRole` but never swaps the session user, so
  // `session.user.name` is the ORG's name here. Greeting the owner over the
  // editor's numbers is the mismatch an org leader reported as "inaccurate".
  const preview = usePreviewRoleStatus();
  const displayName = greetingNameForPreview(
    preview,
    session?.user?.name,
    "Editor",
  );

  if (error) {
    return (
      <GlassCard className="text-center">
        <p className="text-sm text-[var(--color-danger)]">{error}</p>
      </GlassCard>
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
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-heading-3 text-themed">
            {greeting()}, {displayName.split(" ")[0]}
          </h1>
          <p className="mt-1 text-sm text-[var(--glass-text-muted)]">
            Your editing workspace: throughput and queue at a glance.
          </p>
        </div>
        <WorkspacePeriodTabs value={period} onChange={setPeriod} />
      </div>

      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={overviewColumns} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceTrendChart
          data={dashboard?.trend ?? []}
          label={withPeriod("Edits completed", period)}
          loading={loading}
        />
        <WorkspacePersonBreakdown
          title={withPeriod("By client", period)}
          rows={dashboard?.byStudent ?? []}
          loading={loading}
          emptyMessage="No client activity yet"
        />
      </div>

      {(dashboard?.editTimeDistribution || dashboard?.revisionDistribution) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {dashboard?.editTimeDistribution && (
            <WorkspaceDistributionChart
              title={withPeriod("Edit time spread, net of breaks", period)}
              distribution={dashboard.editTimeDistribution}
              loading={loading}
            />
          )}
          {dashboard?.revisionDistribution && (
            <WorkspaceDistributionChart
              title={withPeriod("Revisions per edit", period)}
              distribution={dashboard.revisionDistribution}
              loading={loading}
            />
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <WorkspaceQueueBars
          title="Queue snapshot"
          bars={dashboard?.queue ?? []}
          loading={loading}
          emptyMessage="No data for this period"
        />
        <div className="space-y-2">
          <WorkspaceActivityFeed
            items={pagedActivity}
            loading={loading}
            onSelect={onSelectActivity}
          />
          <ScheduledPostsPagination
            page={clampedActivityPage}
            pageCount={activityPageCount}
            onPageChange={setActivityPage}
            ariaLabel="Recent activity pagination"
          />
        </div>
      </div>

      <ReadOnlyPostDetail
        post={selectedPost}
        open={selectedPost !== null}
        onClose={() => setSelectedPost(null)}
      />

      <PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />

      {hasOrgRelationship && (
        <div>
          <h2 className="text-body-sm mb-4 text-themed">Assigned clients</h2>
          <AssignedPersonGrid
            people={people}
            emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
            emptyTitle="No clients assigned yet"
            emptyDescription="Once your brand or community assigns a client to you, they show up here."
          />
        </div>
      )}
    </div>
  );
}
