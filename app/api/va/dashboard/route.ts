import { NextResponse } from "next/server";
import { requireVa } from "@/lib/va/auth";
import { getVaDashboard, type VaDashboard } from "@/lib/va/dashboard";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import type {
  VaDashboardResponse,
  WorkspaceQueueBar,
} from "@/components/workspace/dashboard/types";
import { formatHandle } from "@/lib/platform-display";

function toResponse(dashboard: VaDashboard): VaDashboardResponse {
  const done = Math.max(
    0,
    dashboard.todayQueue.total -
      dashboard.todayQueue.pending -
      dashboard.todayQueue.claimed,
  );
  const todayQueue: WorkspaceQueueBar[] = [
    {
      label: "Pending",
      count: dashboard.todayQueue.pending,
      colorClass: "bg-amber-500",
    },
    {
      label: "Claimed",
      count: dashboard.todayQueue.claimed,
      colorClass: "bg-indigo-500",
    },
    { label: "Done", count: done, colorClass: "bg-emerald-500" },
  ].filter((bar) => bar.count > 0);

  return {
    period: dashboard.period,
    overview: {
      ...dashboard.overview,
      upcomingPosts: dashboard.upcomingPosts,
      completionRate:
        dashboard.overview.warmupTodayTotal > 0
          ? dashboard.overview.warmupTodayDone /
            dashboard.overview.warmupTodayTotal
          : null,
    },
    trend: dashboard.trend,
    byCreator: dashboard.byCreator.map((creator) => ({
      id: creator.userId,
      name: creator.name,
      email: creator.email,
      count: creator.warmupsDone,
      href: `/va/${creator.userId}`,
      metrics: [{ label: "pending today", value: creator.todayPending }],
    })),
    todayQueue,
    activity: dashboard.recentActivity.map((activity) => ({
      id: activity.id,
      message: `${activity.creatorName ?? "Creator"} completed ${
        activity.platform
      } warmup for ${formatHandle(activity.username)}`,
      timestamp: activity.completedAt.toISOString(),
    })),
  };
}

export async function GET(req: Request) {
  const { vaUserId, creatorIds, error } = await requireVa();
  if (error) return error;

  const { period, since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  const dashboard = await getVaDashboard(vaUserId, creatorIds, {
    since,
    period,
  });

  return NextResponse.json(toResponse(dashboard));
}
