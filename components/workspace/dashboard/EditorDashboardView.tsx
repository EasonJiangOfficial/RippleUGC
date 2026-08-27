"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import {
  CheckCircle2,
  DollarSign,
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
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import { ScheduledPostsPagination } from "@/components/posts/ScheduledPostsPagination";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { formatCredits } from "@/lib/credits/cash-value";
import { WorkspacePeriodTabs } from "./WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { WorkspacePersonBreakdown } from "./WorkspacePersonBreakdown";
import { WorkspaceActivityFeed } from "./WorkspaceActivityFeed";
import { WorkspaceQueueBars } from "./WorkspaceQueueBars";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import { EditorJobAlertCard } from "@/components/editor/EditorJobAlertCard";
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

/**
 * The 30-day hand-back record `GET /api/editor/dashboard` now returns.
 *
 * ⚠️ ITS WINDOW IS FIXED AND IS **NOT** THE PAGE'S `period`. The server
 * computes it over `EDITOR_RELEASE_WINDOW_DAYS` because that is the window the
 * ADMIN ALERT fires on — an editor looking at this card has to be reading the
 * same number the owner is. Rendering it inside the 7d/30d/90d tile band, or
 * relabelling it with `withPeriod`, would make it look like it followed the
 * selector when nothing about it does.
 *
 * Declared HERE rather than in `./types` so this stays a UI-local extension of
 * the response type — no `any` cast anywhere on the path.
 */
interface EditorReleaseStats {
  releases: number;
  completions: number;
  /** releases + completions. ZERO ⇒ there is no rate, not a rate of 0%. */
  decided: number;
  ratePct: number;
  windowDays: number;
}

type EditorDashboardData = EditorDashboardResponse & {
  releaseStats?: EditorReleaseStats;
  /** Cents earned in the SELECTED period — GET /api/editor/dashboard and
   *  GET /api/editor/performance both return it. Drives the "Earned" tile. */
  earnedCentsForPeriod?: number;
};

function formatAvgRevisions(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(1);
}

const ACTIVITY_PAGE_SIZE = 5;

export interface EditorDashboardViewProps {
  /** Optional injected data for tests / storybook. */
  initialData?: EditorDashboardData | null;
}

/**
 * "Handed back", over the server's fixed window.
 *
 * Every string here names WHAT is counted and OVER WHAT WINDOW, and the window
 * comes off the payload (`windowDays`) — a literal "30" in this file is a
 * second source of truth that goes stale the day the alert threshold moves.
 *
 * `decided === 0` gets a sentence, never `0%`: a rate over no jobs is not a
 * measurement of zero, it is the absence of a measurement, and this card is
 * read next to an alert that can cost an editor work.
 */
function ReleaseStatCard({ stats }: { stats: EditorReleaseStats }) {
  const windowLabel = `last ${stats.windowDays} days`;
  const none = stats.decided === 0;
  return (
    <div
      data-testid="editor-release-stat"
      data-releases={stats.releases}
      data-decided={stats.decided}
      className="surface-card flex flex-col gap-1 p-4 sm:max-w-md"
    >
      <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-themed-dim">
        <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Handed back ({windowLabel})
      </p>
      {none ? (
        <p className="text-body-sm text-themed-muted">
          No jobs finished or handed back yet.
        </p>
      ) : (
        <>
          <p className="text-heading-2 tabular-nums text-themed">
            {stats.releases} of {stats.decided} jobs
          </p>
          <p className="text-body-sm text-themed-muted">
            {stats.ratePct}% of the jobs you finished or handed back in the{" "}
            {windowLabel}.
          </p>
        </>
      )}
      <p className="text-xs text-themed-dim">
        This one card always covers the {windowLabel}. It does not follow the
        period selector above.
      </p>
    </div>
  );
}

export function EditorDashboardView({ initialData = null }: EditorDashboardViewProps) {
  const { data: session } = useSession();
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [dashboard, setDashboard] = useState<EditorDashboardData | null>(initialData);
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  const [hasOrgRelationship, setHasOrgRelationship] = useState(
    initialData?.hasOrgRelationship ?? false,
  );
  // NOT "30d" — this is whatever `period` is currently selected (7d/30d/90d).
  // A prior version hardcoded the tile label to "Earned (30d)" while the VALUE
  // correctly followed the selector, so a 7-day or 90-day figure rendered
  // under a false "30d" label (caught in independent review).
  const [earnedCentsForPeriod, setEarnedCentsForPeriod] = useState(
    initialData?.earnedCentsForPeriod ?? 0,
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

      let dash: EditorDashboardData | null = null;
      if (dashRes.ok) {
        dash = (await dashRes.json()) as EditorDashboardData;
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
      setEarnedCentsForPeriod(dash.earnedCentsForPeriod ?? 0);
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
      // Every other tile is throughput; this is the one money figure an editor
      // actually cares about, over the same window as the rest of the band.
      // The label follows `period` (7d/30d/90d) and is NEVER hardcoded, because
      // the VALUE already does (fetched with `?period=${period}`) — a fixed
      // "30d" label lying about a 7- or 90-day figure is the exact bug review
      // caught. `formatCredits` (1 credit = $1.00) rather than a second
      // formatter. Dropped by the v2/catchup merge, which left its `DollarSign`
      // and `formatCredits` imports behind unused.
      {
        label: withPeriod("Earned", period),
        value: `$${formatCredits(earnedCentsForPeriod)}`,
        icon: DollarSign,
      },
    ];
  }, [dashboard, hasOrgRelationship, earnedCentsForPeriod, period]);

  // 7 or 8 tiles depending on the org gate (the Earned tile is unconditional).
  const overviewColumns: 7 | 8 = overviewTiles.length === 8 ? 8 : 7;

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

      {/* MERGE NOTE: the alert card and `overviewColumns` arrived on two
          different branches and conflicted here. Both are kept. The literal
          `columns={7}` the alert branch carried is deliberately NOT restored —
          the tile count is no longer fixed (an "Earned" tile was added, and the
          clients tile hides for an editor with no org), so a hardcoded 7 would
          reopen the unclosed-grid-edge bug the tile work just fixed. */}
      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={overviewColumns} />

      {/* ⚠️ ITS OWN CARD, DELIBERATELY NOT A NINTH TILE. The tile band is
          typed and laid out for 7 or 8 (`overviewColumns`), and every tile on
          it follows the 7d/30d/90d selector. This figure does neither: its
          window is FIXED at the server's release window, because that is the
          window the owner's alert fires on. A tile would inherit the band's
          period label and quietly misstate it. */}
      {dashboard?.releaseStats && <ReleaseStatCard stats={dashboard.releaseStats} />}

      {/* ⛳ EVERY TITLE BELOW GOES THROUGH `withPeriod`. These cards all follow
          the 7d/30d/90d selector, and a chart heading that names a fixed
          window while its data follows the selector is the same defect the
          "Earned (30d)" tile shipped and review caught. */}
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
        {/* No footer link to /editor/overall — that page now redirects back
            HERE (merged below via PlannerViewerBoard), so a "view overall
            queue" link pointing at this same page would just bounce. */}
        {/* ⚠️ NO `withPeriod` here, deliberately. The queue is a LIVE snapshot
            of what sits in EDITING right now — `lib/editor/dashboard.ts`
            scopes it by creative phase with no `since` at all — so a "(30d)"
            suffix would be the very lie `withPeriod` exists to prevent, just
            pointing the other way. Same for the activity feed beside it. */}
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
