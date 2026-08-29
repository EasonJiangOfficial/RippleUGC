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
  sampleCount: number;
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
  /**
   * Duration/breaks label, e.g. "took 42m · 2 breaks", composed by whoever
   * built the row. ⚠️ THE SERVER HAS NO READER LOCALE, so an API-built label
   * is always ENGLISH. `editNetMs`/`editBreakCount` below are the same figures
   * unformatted; when they are present the feed re-composes the label in the
   * reader's language and this field is only the fallback.
   */
  durationLabel?: string | null;
  /** Net editing time in ms, for a locale-correct `durationLabel`. */
  editNetMs?: number | null;
  /** Closed-break count, for the same reason. */
  editBreakCount?: number | null;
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
   * community org. Optional so pre-existing fixtures still type-check.
   */
  hasOrgRelationship?: boolean;
  /** Spread of per-edit durations behind `overview.avgEditMs` (net of breaks). */
  editTimeDistribution?: WorkspaceDistribution;
  /** Spread of revision rounds behind `overview.avgRevisionsPerVideo`. */
  revisionDistribution?: WorkspaceDistribution;
}

/*
 * TOMBSTONE (2026-08-26): `VaDashboardOverview` + `VaDashboardResponse` — the
 * wire shape of `GET /api/va/dashboard` — stood here.
 *
 * ⚠️ A PREVIOUS TOMBSTONE HERE WAS OVERWRITTEN with "Auto-warmup is live — do
 * not tombstone these again". That note conflated TWO different things that
 * share the word. Auto-warmup IS live: the partner's phone farm warms boosted
 * accounts off-platform. These TYPES were not that — `warmupCompleted` /
 * `warmupTodayDone` / `warmupTodayTotal` / `completionRate` were counted off
 * `prisma.warmupTask`, the IN-APP warmup product's table, which the owner
 * ordered deleted. The route and the model are both gone now.
 * See lib/posts/warmup-gate.ts.
 */
