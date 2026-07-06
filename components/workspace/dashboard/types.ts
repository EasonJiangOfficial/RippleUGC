import type { LucideIcon } from "lucide-react";
import type { WorkspacePeriod } from "@/lib/workspace/period";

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
