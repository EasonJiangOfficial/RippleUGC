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

const CHART_FALLBACK = (
  <div className="surface-card flex h-[280px] items-center justify-center">
    <Spinner size="md" />
  </div>
);

const WorkspaceTrendChart = dynamic(
  () =>
    import("./WorkspaceTrendChart").then((m) => m.WorkspaceTrendChart),
  {
    ssr: false,
    loading: () => CHART_FALLBACK,
  },
);

// Same lazy split as the trend chart — recharts stays out of the first paint.
// Both distribution cards are ONE component with different buckets, so this is
// one extra chunk, not two.
const WorkspaceDistributionChart = dynamic(
  () =>
    import("./WorkspaceDistributionChart").then((m) => m.WorkspaceDistributionChart),
  {
    ssr: false,
    loading: () => CHART_FALLBACK,
  },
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
};

function formatAvgRevisions(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return value.toFixed(1);
}

// Owner: the activity feed ran ~10 rows off the page unbroken. Reuses the
// repo's existing pager (ScheduledPostsPagination) rather than a second one.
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
        This one card always covers the {windowLabel} — it does not follow the period
        selector above.
      </p>
    </div>
  );
}

export function EditorDashboardView({ initialData = null }: EditorDashboardViewProps) {
  const { data: session } = useSession();
  const [period, setPeriod] = useState<WorkspacePeriod>("30d");
  const [dashboard, setDashboard] = useState<EditorDashboardData | null>(initialData);
  const [students, setStudents] = useState<EditorStudent[] | null>(null);
  // Shared gate (lib/editor/auth.ts `hasOrgRelationship`): false is the safe
  // default while unknown/loading, matching "must NOT render at all" for a
  // no-org editor rather than flashing the card before the fetch resolves.
  const [hasOrgRelationship, setHasOrgRelationship] = useState(
    initialData?.hasOrgRelationship ?? false,
  );
  // NOT "30d" — this is whatever `period` is currently selected (7d/30d/90d).
  // A prior version hardcoded the tile label to "Earned (30d)" while the
  // VALUE correctly followed the selector, so a 7-day or 90-day figure
  // rendered under a false "30d" label (caught in independent review).
  const [earnedCentsForPeriod, setEarnedCentsForPeriod] = useState(
    initialData?.earnedCentsForPeriod ?? 0,
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);
  const [selectedPost, setSelectedPost] = useState<ViewerPlannerPost | null>(null);
  const [activityPage, setActivityPage] = useState(1);

  // Requirement H: an activity row click opens the SAME read-only detail as the
  // planner board — reusing the money-free viewer, not a bespoke one. Only rows
  // the backend enriched with a money-free `post` are click-to-open.
  const onSelectActivity = useCallback((item: WorkspaceActivityItem) => {
    if (item.post) setSelectedPost(item.post);
  }, []);

  /**
   * ⛳ LAST-WRITE-WINS GUARD. `load` is re-created per `period` and re-fired by
   * the effect below, so switching 7d -> 30d -> 90d quickly puts three fetches
   * in flight at once. Responses are NOT ordered: a slow 7-day reply can land
   * after the 90-day one and repaint the page with 7-day numbers under a "90
   * days" selection.
   *
   * That is the SAME defect class as the mislabelled earnings tile this unit
   * already fixed — the figure and the label disagreeing — so a stale-response
   * guard is the other half of that fix, not a separate nicety. It also stops
   * the setState-after-unmount that firing this and navigating away produced.
   *
   * A monotonic token beats an AbortController here: we want to IGNORE a stale
   * reply, not cancel a request whose result may already be cached.
   */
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
          earnedCentsForPeriod?: number;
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
          earnedCentsForPeriod: perfData.earnedCentsForPeriod,
        };
      }

      if (isStale()) return;
      setDashboard(dash);
      setStudents(studentList);
      // A new period fetch is a new activity list — start back at page 1
      // rather than stranding the viewer on a page number the new data may
      // not have.
      setActivityPage(1);
      setHasOrgRelationship(
        dash.hasOrgRelationship ?? videosData.hasOrgRelationship ?? false,
      );
      setEarnedCentsForPeriod(dash.earnedCentsForPeriod ?? 0);
    } catch (e) {
      // A superseded request that fails must not paint an error over the
      // newer period's good data.
      if (isStale()) return;
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      // Only the newest request owns the spinner; an older one finishing must
      // not clear it while the current fetch is still running.
      if (!isStale()) setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    if (initialData) return;
    void load();
  }, [load, initialData]);

  /**
   * ⛳ UNMOUNT INVALIDATES EVERY IN-FLIGHT LOAD.
   *
   * The token above only goes stale when a NEWER load overtakes it. Nothing
   * bumps it on unmount, so a request still in flight when this component goes
   * away is by definition the current one — `isStale()` returns false and it
   * writes state into a dead tree. Switching period and navigating away is the
   * ordinary way to hit it: the fetch outlives the page.
   *
   * Bumping the token here makes every outstanding token stale at once. It has
   * to be its OWN effect with an empty dep array — folding it into the effect
   * above would fire the teardown on every `period` change, which is the case
   * the token already handles correctly.
   */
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
      // Same rename + same shared gate as the assigned-clients card and the
      // nav block — omitted entirely for a no-org editor rather than shown
      // at 0, matching "hide the whole thing", not just an empty count.
      ...(hasOrgRelationship
        ? [{ label: "Assigned clients", value: o?.assignedStudents ?? 0, icon: Users }]
        : []),
      { label: "Queue total", value: o?.queueTotal ?? 0, icon: Layers },
      {
        label: "Completed this week",
        value: o?.completedThisWeek ?? 0,
        icon: CheckCircle2,
        tone: "ok" as const,
      },
      // Every other tile is throughput; this is the one money figure an
      // editor actually cares about, same window as every other tile on this
      // band. The label follows `period` (7d/30d/90d) — NEVER hardcoded —
      // because the VALUE already does (it's fetched with `?period=${period}`),
      // and a fixed "30d" label lying about a 7- or 90-day figure is exactly
      // the bug independent review caught. Reuses `formatCredits` (1 credit =
      // $1.00, lib/credits/cash-value.ts) rather than a second formatter.
      {
        label: withPeriod("Earned", period),
        value: `$${formatCredits(earnedCentsForPeriod)}`,
        icon: DollarSign,
      },
    ];
  }, [dashboard, hasOrgRelationship, earnedCentsForPeriod, period]);
  // 7 or 8 tiles depending on the org gate. 8 divides evenly at every
  // WorkspaceOverviewTiles breakpoint (2/4/8), so the org case never shows a
  // ragged row; the no-org 7-tile case still can at the 2- and 4-col
  // breakpoints, which is exactly what WorkspaceOverviewTiles' hairline-fill
  // container (not a per-tile hardcoded border) closes regardless of count.
  const overviewColumns: 7 | 8 = overviewTiles.length === 8 ? 8 : 7;

  const activity = dashboard?.activity ?? [];
  // Honest count: derived from the ACTUAL array length every render, never a
  // stored/estimated total.
  const activityPageCount = Math.max(1, Math.ceil(activity.length / ACTIVITY_PAGE_SIZE));
  const clampedActivityPage = Math.min(activityPage, activityPageCount);
  const pagedActivity = activity.slice(
    (clampedActivityPage - 1) * ACTIVITY_PAGE_SIZE,
    clampedActivityPage * ACTIVITY_PAGE_SIZE,
  );

  /**
   * Money stays in WHOLE CENTS all the way to the display formatter — the
   * chart's y-domain is cents, `formatCredits` renders them as dollars. No
   * float ever holds an amount, which is the repo's money rule, and it means
   * the bars and the "Earned" tile are formatted from the same integer.
   *
   * `Math.round` guards the formatter, not the data: recharts can hand a
   * tick formatter an interpolated fractional value, and `formatCredits`
   * THROWS on a non-integer rather than rounding it.
   */
  const earningsPoints = useMemo(
    () =>
      (dashboard?.earningsSeries ?? []).map((p) => ({
        date: p.date,
        count: p.cents,
      })),
    [dashboard],
  );
  const formatCents = useCallback(
    (cents: number) => `$${formatCredits(Math.round(cents))}`,
    [],
  );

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
          // Deliberately NOT "No clients assigned yet" — that string is the
          // assigned-clients CARD's empty title below, and this panel is
          // throughput (edit activity), not the relationship declaration.
          // A share-of-work donut sits ABOVE this card's ruled list, never
          // instead of it — the per-client counts stay readable without a
          // hover. It self-suppresses when a share would be meaningless (one
          // contributor, or no work at all); see WorkspacePersonBreakdown.
          emptyMessage="No client activity yet"
        />
      </div>

      {/* The two distributions that give the "Avg edit time" and "Avg
          revisions" tiles a shape. Both are bucketed server-side from the SAME
          rows those tiles average (lib/editor/dashboard.ts
          `buildEditDistributions`), so neither can contradict its tile. */}
      {(dashboard?.editTimeDistribution || dashboard?.revisionDistribution) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {dashboard?.editTimeDistribution && (
            <WorkspaceDistributionChart
              // "Net of breaks" is load-bearing, not a caveat: the tile's
              // average is `editNetMs` (gross minus paused time) and a reader
              // comparing a 2h wall-clock session against a "1-2h" bar
              // deserves to know which number this is.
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

      {/* Earnings over time — pairs with the "Earned" tile, which is literally
          the sum of these bars (one server aggregation feeds both; see the
          route). Rendered only when the payload actually carries a series: the
          degraded /api/editor/performance fallback has a TOTAL but no daily
          breakdown, and an empty chart beside a non-zero tile would read as a
          contradiction rather than as a missing feature. */}
      {dashboard?.earningsSeries && (
        <WorkspaceTrendChart
          data={earningsPoints}
          label={withPeriod("Earned", period)}
          subtitle={`${formatCents(earnedCentsForPeriod)} total`}
          color="var(--chart-earnings)"
          valueFormatter={formatCents}
          loading={loading}
        />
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
          // Matches WorkspaceTrendChart's empty-state wording — the owner
          // has already seen "No data for this period" elsewhere on this
          // exact page; a second, differently-worded empty state here would
          // read as a different (and less honest) kind of "nothing".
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

      {/* Merged from the retired /editor/overall page (redirects here now) —
          everything else it showed (the four stat tiles, the compact
          overview) duplicated data already on this page's own tile band
          one-for-one, so only the planner board itself was net-new content. */}
      <PlannerViewerBoard dataEndpoint="/api/editor/planner" viewerRole="EDITOR" />

      {/* Gated on the SAME hasOrgRelationship the nav block and the overview
          tile read — an editor with no brand/community relationship never
          sees this card at all (not an empty one). */}
      {hasOrgRelationship && (
        <div>
          <h2 className="mb-4 text-heading-2 text-themed">Assigned clients</h2>
          <AssignedPersonGrid
            people={people}
            emptyIcon={<Users className="h-6 w-6" />}
            emptyTitle="No clients assigned yet"
            emptyDescription="Once your brand or community assigns a client to you, they show up here."
          />
        </div>
      )}
    </div>
  );
}
