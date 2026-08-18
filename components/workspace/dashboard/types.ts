import type { LucideIcon } from "lucide-react";
import type { WorkspacePeriod } from "@/lib/workspace/period";
import type { ViewerPlannerPost } from "@/lib/planner/viewer-post";

export interface WorkspaceOverviewTile {
  label: string;
  value: string | number;
  icon: LucideIcon;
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
   * community org. Optional so pre-existing fixtures still type-check.
   */
  hasOrgRelationship?: boolean;
  /** Spread of per-edit durations behind `overview.avgEditMs` (net of breaks). */
  editTimeDistribution?: WorkspaceDistribution;
  /** Spread of revision rounds behind `overview.avgRevisionsPerVideo`. */
  revisionDistribution?: WorkspaceDistribution;
}

export interface VaDashboardOverview {
  warmupCompleted: number;
  warmupTodayDone: number;
  warmupTodayTotal: number;
  assignedCreators: number;
  upcomingPosts: number;
  completionRate: number | null;
}

export interface VaDashboardResponse {
  period: WorkspacePeriod;
  overview: VaDashboardOverview;
  trend: WorkspaceTrendPoint[];
  byCreator: WorkspacePersonRow[];
  todayQueue: WorkspaceQueueBar[];
  activity: WorkspaceActivityItem[];
}
