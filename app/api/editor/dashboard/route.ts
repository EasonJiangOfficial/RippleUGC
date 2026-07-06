import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import {
  getEditorDashboard,
  type CreativePhaseKey,
  type EditorDashboard,
} from "@/lib/editor/dashboard";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import type {
  EditorDashboardResponse,
  WorkspaceQueueBar,
} from "@/components/workspace/dashboard/types";

const QUEUE_META: Record<
  CreativePhaseKey,
  { label: string; colorClass: string }
> = {
  NOT_STARTED: { label: "Not started", colorClass: "bg-slate-400" },
  FILMING: { label: "Filming", colorClass: "bg-sky-500" },
  EDITING: { label: "Editing", colorClass: "bg-indigo-500" },
  FEEDBACK: { label: "Feedback", colorClass: "bg-amber-500" },
  POSTED: { label: "Posted", colorClass: "bg-emerald-500" },
};

function truncateTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "Untitled post";
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function toResponse(dashboard: EditorDashboard): EditorDashboardResponse {
  const queue: WorkspaceQueueBar[] = (
    Object.entries(dashboard.queueSnapshot) as [CreativePhaseKey, number][]
  )
    .map(([phase, count]) => ({
      label: QUEUE_META[phase].label,
      count,
      colorClass: QUEUE_META[phase].colorClass,
    }))
    .filter((bar) => bar.count > 0);

  const queueTotal = queue.reduce((total, bar) => total + bar.count, 0);
  const completedThisWeek = dashboard.trend
    .slice(-7)
    .reduce((total, point) => total + point.count, 0);

  return {
    period: dashboard.period,
    overview: {
      ...dashboard.overview,
      queueTotal,
      completedThisWeek,
    },
    trend: dashboard.trend,
    byStudent: dashboard.byStudent.map((student) => ({
      id: student.userId,
      name: student.name,
      email: student.email,
      count: student.videosEdited,
      href: `/editor/${student.userId}`,
      metrics: [
        { label: "avg edit", value: student.avgEditMs ?? "" },
        { label: "in editing", value: student.inEditing },
      ],
    })),
    queue,
    activity: dashboard.recentActivity.map((activity) => ({
      id: activity.postId,
      message: `${activity.studentName ?? "Student"} finished ${truncateTitle(
        activity.title,
      )}`,
      timestamp: activity.editDoneAt.toISOString(),
    })),
  };
}

export async function GET(req: Request) {
  const { userId, creatorUserIds, error } = await requireEditor();
  if (error) return error;

  const { period, since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  const dashboard = await getEditorDashboard(userId, creatorUserIds, {
    since,
    period,
  });

  return NextResponse.json(toResponse(dashboard));
}
