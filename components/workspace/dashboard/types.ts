import type { LucideIcon } from "lucide-react";
import type { StatTone } from "@/components/ui/StatCard";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

export interface WorkspaceOverviewTile {
  label: string;
  value: string | number;
  icon: LucideIcon;
  /** Status tint for the icon — `components/ui/StatCard`'s tone scale. */
  tone?: StatTone;
  /**
   * @deprecated V2.1 — a raw Tailwind icon class (`text-emerald-500`) is how
   * a surface ends up off-brand next to a redesigned one. Pass `tone`.
   * Still honoured (mapped to a tone in `WorkspaceOverviewTiles`) so the two
   * remaining `components/team/*` callers keep their tint until unit 4.1
   * switches them; delete the map and this field together after that.
   */
  colorClass?: string;
}

export interface WorkspaceTrendPoint {
  date: string;
  count: number;
}

/** One bar of a distribution chart. Mirrors `lib/editor/edit-distribution`. */
export interface WorkspaceDistributionBucket {
  label: string;
  count: number;
}

export interface WorkspaceDistribution {
  buckets: WorkspaceDistributionBucket[];
  /**
   * Observations the buckets partition. The chart compares this against
   * `MIN_DISTRIBUTION_SAMPLES` to decide between a chart and an honest
   * "not enough data yet" — a four-bar histogram of three edits is noise
   * drawn as insight.
   */
  sampleCount: number;
}

/** One UTC day of accrued editor pay, in whole cents. */
export interface WorkspaceEarningsPoint {
  date: string;
  cents: number;
}

export interface WorkspacePersonMetric {
  label: string;
  value: string | number;
}

export interface WorkspacePersonRow {
  id: string;
  name: string | null;
  email: string;
  image?: string | null;
  count: number;
  href?: string;
  metrics?: WorkspacePersonMetric[];
}

export interface WorkspaceQueueBar {
  label: string;
  count: number;
  /**
   * @deprecated V2.1 — the wire still carries it (the editor/VA dashboard
   * routes), but `WorkspaceQueueBars` no longer paints it: segments are decorative
   * categories, so they take the themed Klein data-viz ramp (`--chart-N`)
   * instead of hardcoded Tailwind hues. Two of those hues (`bg-indigo-500`,
   * from `lib/editor/queue.ts`) were being purged anyway — Tailwind only
   * scans `app/**` and `components/**`, so they painted nothing at all.
   */
  colorClass?: string;
}

export interface WorkspaceActivityItem {
  id: string;
  message: string;
  timestamp: string;
  href?: string;
  // ─── Ultra Inc 8 editor activity depth (requirement H) ────────────────────
  // ALL optional so the VA dashboard, which also renders WorkspaceActivityItem,
  // is unaffected. The editor dashboard backend populates these to render a
  // richer, click-to-open row.
  /** Uploaded-video id → renders a VideoThumbnail on the left of the row. */
  thumbnailVideoId?: string | null;
  /** Preloaded JPEG thumbnail URL for the video (instant paint). */
  thumbnailUrl?: string | null;
  /** Secondary line, e.g. "Acme · Jane Doe". */
  subtitle?: string | null;
  /** Duration/breaks label, e.g. "took 42m · 2 breaks". */
  durationLabel?: string | null;
  /** Money-free post payload → clicking the row opens the read-only detail. */
  post?: ViewerPlannerPost | null;
}

export interface EditorDashboardOverview {
  videosEdited: number;
  avgEditMs: number | null;
  /** Mean revision rounds per finished edit in the selected period. */
  avgRevisionsPerVideo: number | null;
  inEditingNow: number;
  assignedStudents: number;
  queueTotal: number;
  completedThisWeek: number;
}

export interface EditorDashboardResponse {
  period: WorkspacePeriod;
  overview: EditorDashboardOverview;
  trend: WorkspaceTrendPoint[];
  byStudent: WorkspacePersonRow[];
  queue: WorkspaceQueueBar[];
  activity: WorkspaceActivityItem[];
  /**
   * True when the editor belongs to a real (non-platform-pool) brand or
   * community org — the shared gate for the "Assigned clients" card, the
   * sidebar nav block, and this same tile band's "Assigned clients" tile.
   * Optional so pre-existing fixtures that predate the field still type-check.
   */
  hasOrgRelationship?: boolean;
  /**
   * Editor's own earnings accrued in the SELECTED period (whatever `period`
   * above is — 7d/30d/90d), whole cents. Named for-period, not "30d": a
   * fixed name here is what let the tile label go stale independent of the
   * actual window in a prior version.
   *
   * ALWAYS equal to the sum of `earningsSeries` below — the route derives one
   * from the other (`getEditorEarningsSeriesSince`) rather than aggregating
   * the same money twice.
   */
  earnedCentsForPeriod?: number;
  /**
   * Daily accrued pay across the selected period. Optional so fixtures that
   * predate the field still type-check; absent renders the chart's empty state.
   */
  earningsSeries?: WorkspaceEarningsPoint[];
  /** Spread of per-edit durations behind `overview.avgEditMs` (net of breaks). */
  editTimeDistribution?: WorkspaceDistribution;
  /** Spread of revision rounds behind `overview.avgRevisionsPerVideo`. */
  revisionDistribution?: WorkspaceDistribution;
}

/*
 * TOMBSTONE (2026-08-08): `VaDashboardOverview` and `VaDashboardResponse` lived
 * here — the wire shape of `GET /api/va/dashboard`. Every field on the overview
 * (`warmupCompleted`, `warmupTodayDone`, `warmupTodayTotal`, `completionRate`)
 * plus the `trend`, `todayQueue` and `activity` arrays were `WarmupTask`-derived,
 * so the route, `lib/va/dashboard.ts` and this contract all went with the in-app
 * warmup product. `VaDashboardView` now reads `GET /api/va/creators` directly.
 * See lib/posts/warmup-gate.ts.
 */
