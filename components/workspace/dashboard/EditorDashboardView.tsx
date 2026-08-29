"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useSession } from "next-auth/react";
import {
  DollarSign,
  Film,
  RotateCcw,
  Timer,
  Users,
  Video,
} from "lucide-react";
import { Spinner } from "@/components/ui/Spinner";
import { PageHeader } from "@/components/ui/PageHeader";
import { EditorJobAlertCard } from "@/components/editor/EditorJobAlertCard";
import { AssignedPersonGrid } from "@/components/workspace/AssignedPersonGrid";
// The creator analytics page's own band header (eyebrow + title + rule),
// imported rather than reimplemented — `app/dashboard/CreatorAnalyticsBands`
// pulls the same symbol from the same module. It is what breaks a long
// dashboard into scannable bands, and its absence here was the loudest
// structural difference between the two pages.
import { SectionHeading } from "@/app/community/dashboard/charts/TrendsSection";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import { formatCredits } from "@/lib/credits/cash-value";
import { WorkspacePeriodTabs } from "./WorkspacePeriodTabs";
import { WorkspaceOverviewTiles } from "./WorkspaceOverviewTiles";
import { WorkspacePersonBreakdown } from "./WorkspacePersonBreakdown";
import { WorkspaceActivityFeed } from "./WorkspaceActivityFeed";
import { WorkspaceQueueBars } from "./WorkspaceQueueBars";
import { EDITOR_QUEUE_META } from "@/lib/editor/queue";
import { REVISION_BUCKET_LABELS } from "@/lib/editor/edit-distribution";
import type { MessageKey, Translator } from "@/lib/i18n/catalogue";
import { ReadOnlyPostDetail } from "@/components/posts/ReadOnlyPostDetail";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";
import { useEditorT } from "@/lib/i18n/useEditorLocale";
import type { EditorDashboardResponse, WorkspaceActivityItem } from "./types";
import { formatDurationMs } from "./format";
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
  /**
   * releases / decided, as a FRACTION 0..1 — the shape
   * `buildEditorReleaseStats` actually returns (lib/alerts/editor-releases.ts).
   *
   * ⚠️ This field was typed `ratePct` here and read as one, but the server has
   * always sent `rate`. TypeScript could not catch it: the payload arrives as
   * JSON through a hand-written interface, so the wrong name type-checked
   * cleanly and rendered the literal string "undefined%" to every editor whose
   * card had any decided job. Percent conversion is presentation and happens at
   * the point of display, below.
   */
  rate: number;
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


/**
 * The greeting band, as a KEY rather than a phrase.
 *
 * `./format`'s `greeting()` returns English prose and is still used verbatim
 * by `VaDashboardView`, which never renders under `EditorLocaleProvider`. This
 * picks the same three bands (< 12, < 17, else) and hands the CATALOGUE the
 * choice, so each band is one key carrying its own `{name}` token. A greeting
 * concatenated with a name cannot be translated into a language that puts the
 * name first.
 */
function greetingKeyForHour(hour: number) {
  if (hour < 12) return "dashboard.greeting.morning" as const;
  if (hour < 17) return "dashboard.greeting.afternoon" as const;
  return "dashboard.greeting.evening" as const;
}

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
  const t = useEditorT("workspace");
  // The window is a NUMBER off the payload, handed to each sentence as a
  // `{days}` token. It is never assembled into a "last N days" fragment and
  // stitched into three different sentences: a translator cannot re-case or
  // re-order a phrase that arrives pre-built.
  const days = stats.windowDays;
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
        {t("dashboard.handback.label", { days })}
      </p>
      {none ? (
        <p className="text-body-sm text-themed-muted">
          {t("dashboard.handback.none")}
        </p>
      ) : (
        <>
          {/* `text-heading-3` (18px), NOT `text-heading-2` (32px). Owner:
              *"this looks bad, why is the card so big for job count"*. This is
              one stat card among siblings — VaShiftCard sets the house size for
              a dashboard count and uses heading-3. At heading-2 this card's
              number was the largest type on the page, which read as the most
              important number on the dashboard when it is a secondary quality
              stat. */}
          <p className="text-heading-3 tabular-nums text-themed">
            {t("dashboard.handback.count", {
              releases: stats.releases,
              decided: stats.decided,
            })}
          </p>
          <p className="text-body-sm text-themed-muted">
            {t("dashboard.handback.rate", { pct: Math.round(stats.rate * 100), days })}
          </p>
        </>
      )}
      <p className="text-xs text-themed-dim">
        {t("dashboard.handback.note", { days })}
      </p>
    </div>
  );
}


/**
 * ═══ THE SERVER WRITES THESE THREE VOCABULARIES, AND KEEPS WRITING THEM ════
 * The queue bars (lib/editor/queue.ts) and the revision buckets
 * (lib/editor/edit-distribution.ts) arrive with their label already composed,
 * because the API and the admin surfaces must never call one bucket two
 * different things. Re-keying them HERE, off the constants both sides import,
 * localises the word without moving that authority into the browser: a label
 * these maps do not know renders exactly what the server sent.
 */
const QUEUE_LABEL_KEYS: Record<string, MessageKey<"workspace">> = {
  [EDITOR_QUEUE_META.NOT_STARTED.label]: "planner.state.notStarted",
  [EDITOR_QUEUE_META.IN_PROGRESS.label]: "planner.state.inProgress",
};

const REVISION_LABEL_KEYS: Record<string, MessageKey<"workspace">> = {
  [REVISION_BUCKET_LABELS[0]]: "planner.revisions.none",
  [REVISION_BUCKET_LABELS[1]]: "planner.revisions.one",
  [REVISION_BUCKET_LABELS[2]]: "planner.revisions.many",
};

function relabel<T extends { readonly label: string }>(
  rows: readonly T[],
  keys: Record<string, MessageKey<"workspace">>,
  t: Translator<"workspace">,
): T[] {
  return rows.map((row) => {
    const key = keys[row.label];
    return key ? { ...row, label: t(key) } : row;
  });
}

export function EditorDashboardView({ initialData = null }: EditorDashboardViewProps) {
  const t = useEditorT("workspace");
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
        throw new Error(
          t("dashboard.error.dashboard", { status: dashRes.status }),
        );
      }

      if (!videosRes.ok)
        throw new Error(
          t("dashboard.error.students", { status: videosRes.status }),
        );
      const videosData = (await videosRes.json()) as {
        students?: EditorStudent[];
        hasOrgRelationship?: boolean;
      };
      const studentList = videosData.students ?? [];

      if (!dash) {
        const perfRes = await fetch(`/api/editor/performance?period=${period}`);
        if (!perfRes.ok)
          throw new Error(
            t("dashboard.error.performance", { status: perfRes.status }),
          );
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
          queue: [
            { label: t("dashboard.queue.notStarted"), count: inEditing },
          ],
          activity: [],
          hasOrgRelationship: perfData.hasOrgRelationship,
          // The FALLBACK path had the same hole as the primary one: GET
          // /api/editor/performance returns `earnedCentsForPeriod` and this
          // hand-built object simply did not copy it across, so an editor who
          // fell back to this branch also saw $0.00 forever.
          earnedCentsForPeriod: perfData.earnedCentsForPeriod,
        };
      }

      if (isStale()) return;
      setDashboard(dash);
      setStudents(studentList);
      setHasOrgRelationship(
        dash.hasOrgRelationship ?? videosData.hasOrgRelationship ?? false,
      );
      setEarnedCentsForPeriod(dash.earnedCentsForPeriod ?? 0);
    } catch (e) {
      if (isStale()) return;
      setError(e instanceof Error ? e.message : t("common.error.generic"));
    } finally {
      if (!isStale()) setLoading(false);
    }
    // `t` is memoised per (locale, namespace), so it only changes when the
    // editor changes language, which is exactly when these messages must be
    // rebuilt.
  }, [period, t]);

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

  /**
   * ═══ FOUR TILES, ONE ROW ═══════════════════════════════════════════════
   * Owner, 2026-08-27: *"fix this information, you can compact this probably
   * into 1 line"*. There were SEVEN (eight with an org), laid out in a
   * 4-column grid — 4 + 3, with a hole in the last cell — as seven
   * near-identical grey label/value pairs with no chart, no trend and no
   * colour.
   *
   * Every cut is a figure ALREADY on this page in a better form. Nothing was
   * dropped to make the row fit, and no server field changed:
   *   · `Queue total`         — the sum of the WorkspaceQueueBars segments
   *     right below, and that card already prints every segment's count. In
   *     the fallback path it and `In editing` even read the same number.
   *   · `Completed this week` — at 7d it IS `Videos edited`, and its FIXED
   *     window fights the 7d/30d/90d selector. That is the exact `withPeriod`
   *     lie review already caught once on the Earned tile.
   *   · `Avg revisions`       — the "Revisions per edit" distribution below
   *     prints the mean in its own header, plus the spread the mean hides.
   *   · `Assigned clients`    — said twice already (the "By client"
   *     breakdown and the AssignedPersonGrid). It becomes that grid's
   *     heading instead.
   *
   * Deleting the conditional tile also deletes `overviewColumns: 7 | 8` and
   * the conditional-tile-count merge hazard this file's MERGE NOTE warned
   * about: the count is now FOUR, unconditionally.
   *
   * ⚠️ TONE IS EARNED BY A NON-ZERO VALUE. A green glyph on a `0` is a false
   * signal that has shipped here once — see WorkspaceOverviewTiles.
   */
  const overviewTiles = useMemo(() => {
    const o = dashboard?.overview;
    const inEditing = o?.inEditingNow ?? 0;
    return [
      // The one money figure an editor actually cares about, first. The label
      // follows `period` and is NEVER hardcoded, because the VALUE already
      // does (fetched with `?period=${period}`).
      {
        label: t("dashboard.tile.earned", { period }),
        value: `$${formatCredits(earnedCentsForPeriod)}`,
        icon: DollarSign,
        tone: earnedCentsForPeriod > 0 ? ("ok" as const) : undefined,
      },
      {
        label: t("dashboard.tile.videosEdited"),
        value: o?.videosEdited ?? 0,
        icon: Video,
      },
      {
        label: t("dashboard.tile.avgEditTime"),
        value: formatDurationMs(o?.avgEditMs ?? null),
        icon: Timer,
      },
      {
        label: t("dashboard.tile.inEditing"),
        value: inEditing,
        icon: Film,
        tone: inEditing > 0 ? ("warn" as const) : undefined,
      },
    ];
  }, [dashboard, earnedCentsForPeriod, period, t]);

  const activity = dashboard?.activity ?? [];

  const people = useMemo(
    () =>
      (students ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        email: s.email,
        image: s.image,
        href: `/editor/${s.id}`,
        stats: [
          {
            label: t("dashboard.person.inEditing"),
            value: s.videos.length,
            icon: Film,
          },
        ],
      })),
    [students, t],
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
      {/* ONE heading size across every editor page. This hand-rolled the same
          `flex-wrap items-start justify-between gap-4` row `PageHeader`
          already is, at `text-heading-3` (18px), while /editor/marketplace and
          /editor/orgs used PageHeader's `text-heading-1` (32px). The period
          tabs go in the `actions` slot they were already sitting in. */}
      <PageHeader
        title={t(greetingKeyForHour(new Date().getHours()), {
          name: displayName.split(" ")[0],
        })}
        description={t("dashboard.subtitle")}
        actions={<WorkspacePeriodTabs value={period} onChange={setPeriod} />}
      />

      {/* "there is work waiting", on the page the editor already opens.
          It was written, tested and shipped with a live /api/editor/job-alerts
          route — and never mounted anywhere, so no editor has ever seen it.
          It renders NOTHING while loading, after a failed fetch, and for
          anyone out of marketplace scope, so it can never leave a gap here or
          become a broken banner. */}
      <EditorJobAlertCard />

      {/* `columns={4}`, unconditionally. `COL_CLASS[4]` is
          `grid-cols-2 sm:grid-cols-4` — a genuine single row from `sm` up, with
          no hole and no dangling divider, which is what the owner asked for.
          It is a literal again ONLY because the tile count is now fixed at four
          (see `overviewTiles`); the old MERGE NOTE forbidding a literal was
          right while the count could change under it, and that condition is
          gone. */}
      <WorkspaceOverviewTiles tiles={overviewTiles} loading={loading} columns={4} />

      <SectionHeading
        eyebrow={t("dashboard.section.throughput.eyebrow")}
        title={t("dashboard.section.throughput.title")}
      />

      {/* ⛳ EVERY TITLE BELOW GOES THROUGH `withPeriod`. These cards all follow
          the 7d/30d/90d selector, and a chart heading that names a fixed
          window while its data follows the selector is the same defect the
          "Earned (30d)" tile shipped and review caught. */}
      {/* ═══ ONE BAND, NOT THREE STACKED TWO-UPS ═══════════════════════════
          The trend takes two of three columns because it is the only chart
          here with a time axis; the queue snapshot rides beside it. All the
          same components, all the same data they already received — zero new
          chart code. */}
      {/* NO `items-start` on THIS row, deliberately — the default `stretch` is
          what gives the cell a definite height for `h-full` to resolve
          against. Start-aligning here shrinks the cell to content and silently
          turns the `h-full` below into a no-op. (Row two below DOES want
          `items-start`, because there each card should end at its own
          content.) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* `[&>section]:h-full` makes the trend CARD fill its cell. Without it
            the card stops at its own 220px chart while the queue card beside it
            runs ~140px taller, and the row shows a slab of bare page between
            them — loudest in dark, where it reads as a hole rather than
            whitespace. `WorkspaceTrendChart` takes no `className`, and one
            arbitrary variant here is cheaper than a prop on a component four
            other dashboards render. */}
        <div className="lg:col-span-2 [&>section]:h-full">
          <WorkspaceTrendChart
            data={dashboard?.trend ?? []}
            label={t("dashboard.trend.title", { period })}
            loading={loading}
            emptyHint={t("dashboard.trend.emptyHint")}
          />
        </div>
        {/* ⚠️ NO `withPeriod` here, deliberately. The queue is a LIVE snapshot
            of what sits in EDITING right now — `lib/editor/dashboard.ts` scopes
            it by creative phase with no `since` at all — so a "(30d)" suffix
            would be the very lie `withPeriod` exists to prevent, just pointing
            the other way. Same for the activity feed below. */}
        <WorkspaceQueueBars
          title={t("dashboard.queue.title")}
          bars={relabel(dashboard?.queue ?? [], QUEUE_LABEL_KEYS, t)}
          loading={loading}
          emptyMessage={t("dashboard.empty.noDataForPeriod")}
          emptyHint={t("dashboard.queue.emptyHint")}
        />
      </div>

      <SectionHeading
        eyebrow={t("dashboard.section.quality.eyebrow")}
        title={t("dashboard.section.quality.title")}
      />

      {/* ═══ ALL THREE CELLS ALWAYS RENDER ════════════════════════════════
          The two distribution cards used to be omitted entirely when the
          payload carried no distribution, which left `By client` ALONE in a
          three-column grid with two thirds of the row dead — the owner's
          "By client (30d) leaves a hole". A card that vanishes also never
          tells the reader the panel exists.

          The creator analytics page already rules on this: its View
          distribution card renders its empty state rather than disappearing
          ("It still renders: the creator needs to know the panel exists and
          why it has nothing" — chart-kit.tsx). `WorkspaceDistributionChart`
          already accepts `null | undefined` and draws its own empty strip, so
          this is a deleted condition, not new code. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        <WorkspaceDistributionChart
          title={t("dashboard.editTime.title", { period })}
          distribution={dashboard?.editTimeDistribution}
          loading={loading}
          emptyHint={t("dashboard.editTime.emptyHint")}
        />
        <WorkspaceDistributionChart
          title={t("dashboard.revisions.title", { period })}
          distribution={
            dashboard?.revisionDistribution
              ? {
                  ...dashboard.revisionDistribution,
                  buckets: relabel(
                    dashboard.revisionDistribution.buckets,
                    REVISION_LABEL_KEYS,
                    t,
                  ),
                }
              : dashboard?.revisionDistribution
          }
          loading={loading}
          emptyHint={t("dashboard.revisions.emptyHint")}
        />
        <WorkspacePersonBreakdown
          title={t("dashboard.byClient.title", { period })}
          rows={dashboard?.byStudent ?? []}
          loading={loading}
          emptyMessage={t("dashboard.byClient.empty")}
          emptyHint={t("dashboard.byClient.emptyHint")}
        />
      </div>

      <SectionHeading
        eyebrow={t("dashboard.section.record.eyebrow")}
        title={t("dashboard.section.record.title")}
      />

      {/* ═══ THE HAND-BACK CARD RIDES IN A COLUMN, NOT A FULL-WIDTH ROW ═══
          It is `sm:max-w-md`, so alone in a full-bleed row it painted a third
          of the width and left two thirds of bare page beside it (the owner's
          third screenshot). One third of a three-column row is the width it
          already wanted, and `items-start` lets it end at its own content
          instead of stretching to the feed's height. */}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
        {/* ⚠️ ITS OWN CARD, DELIBERATELY NOT A NINTH TILE. The tile band is
            typed and laid out for a fixed FOUR, and every tile on it follows
            the 7d/30d/90d selector. This figure does neither: its window is
            FIXED at the server's release window, because that is the window
            the owner's alert fires on. A tile would inherit the band's period
            label and quietly misstate it. */}
        {dashboard?.releaseStats && <ReleaseStatCard stats={dashboard.releaseStats} />}
        {/* SCROLLS IN PLACE. The 5-per-page pager it replaces made the reader
            operate a control to see a list they could have flicked — and only
            ever showed five of a feed that is the page's most detailed
            record. It spans the remaining columns, and the whole row when
            there is no hand-back card to sit beside. */}
        <div
          className={dashboard?.releaseStats ? "lg:col-span-2" : "lg:col-span-3"}
        >
          <WorkspaceActivityFeed
            items={activity}
            loading={loading}
            onSelect={onSelectActivity}
            maxVisibleRows={8}
            emptyHint={t("dashboard.activity.emptyHint")}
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
        <div className="space-y-4">
          {/* The count the deleted "Assigned clients" tile used to carry, said
              here instead — on the thing it counts. */}
          <SectionHeading
            eyebrow={t("dashboard.section.clients.eyebrow")}
            title={t("dashboard.section.clients.title", {
              count: people.length,
            })}
          />
          {people.length === 0 ? (
            // ═══ NOT THE DISPLAY SURFACE ═══════════════════════════════════
            // `AssignedPersonGrid` renders the shared `EmptyState` — the
            // near-black instrument panel with the graticule and the signal
            // trace — whenever its list is empty. That is the spec's ONE
            // poster moment (§ Components → Empty states; § "The ruling on
            // brave everywhere": decoration is legal only on display
            // surfaces), and it is spent on a WHOLE-PAGE empty state. Stacked
            // underneath six quiet light data cards it is the wrong
            // instrument, and it is what made this page read as two different
            // products.
            //
            // The shared component is NOT edited — this simply does not mount
            // it when it would render that surface, which keeps every other
            // caller's poster moment intact. The card matches the empty
            // treatment every other card on this page now uses.
            // No card title: the band heading immediately above already names
            // this and carries the count, and repeating it put the same words
            // twice within 40px.
            <section className="surface-card p-5">
              <div className="min-w-0 py-1 text-left" data-chart-empty="true">
                <p className="text-body-sm text-themed-muted">
                  {t("dashboard.clients.empty")}
                </p>
                <p className="text-label mt-1 max-w-[56ch] leading-relaxed text-themed-dim">
                  {t("dashboard.clients.emptyHint")}
                </p>
              </div>
            </section>
          ) : (
            <AssignedPersonGrid
              people={people}
              emptyIcon={<Users className="h-8 w-8 text-[var(--glass-text-dim)]" />}
              emptyTitle={t("dashboard.clients.empty")}
              emptyDescription={t("dashboard.clients.emptyHint")}
            />
          )}
        </div>
      )}
    </div>
  );
}
