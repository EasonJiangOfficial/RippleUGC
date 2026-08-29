import { NextResponse } from "next/server";
import { requireEditor } from "@/lib/editor/auth";
import { getEditorDashboard, type EditorDashboard } from "@/lib/editor/dashboard";
import { getEditorEarningsSeriesSince } from "@/lib/editor/earnings";
import {
  EDITOR_QUEUE_META,
  EDITOR_QUEUE_STATES,
  editorQueueTotal,
} from "@/lib/editor/queue";
import { parseWorkspacePeriod } from "@/lib/workspace/period";
import { getEditorReleaseStats } from "@/lib/alerts/editor-releases";
import { formatEditTimeLabel } from "@/components/posts/viewerPostTiming";
import type {
  EditorDashboardResponse,
  WorkspaceQueueBar,
} from "@/components/workspace/dashboard/types";

function truncateTitle(title: string): string {
  const trimmed = title.trim();
  if (!trimmed) return "Untitled post";
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}...` : trimmed;
}

function toResponse(dashboard: EditorDashboard): EditorDashboardResponse {
  const queue: WorkspaceQueueBar[] = EDITOR_QUEUE_STATES.map((state) => ({
    label: EDITOR_QUEUE_META[state].label,
    count: dashboard.queueSnapshot[state],
    colorClass: EDITOR_QUEUE_META[state].colorClass,
  })).filter((bar) => bar.count > 0);

  const queueTotal = editorQueueTotal(dashboard.queueSnapshot);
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
    editTimeDistribution: dashboard.editTimeDistribution,
    revisionDistribution: dashboard.revisionDistribution,
    activity: dashboard.recentActivity.map((activity) => {
      const subtitle = [activity.campaignName, activity.studentName]
        .filter((part): part is string => Boolean(part))
        .join(" · ");
      return {
        id: activity.postId,
        message: `${activity.studentName ?? "Student"} finished ${truncateTitle(
          activity.title,
        )}`,
        timestamp: activity.editDoneAt.toISOString(),
        subtitle: subtitle || null,
        // English, because this route has no reader locale. The two raw
        // figures ride along so the FEED can re-compose the same label in the
        // editor's own language; this stays the fallback.
        durationLabel: formatEditTimeLabel({
          editNetMs: activity.editNetMs,
          editBreakCount: activity.editBreakCount,
        }),
        editNetMs: activity.editNetMs,
        editBreakCount: activity.editBreakCount,
        thumbnailVideoId: activity.thumbnailVideoId,
        thumbnailUrl: activity.thumbnailUrl,
        post: activity.post,
      };
    }),
  };
}

export async function GET(req: Request) {
  const { userId, creatorUserIds, hasOrgRelationship, error } =
    await requireEditor();
  if (error) return error;

  const { period, since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  // Deliberately NOT routed through `getEditorDashboard`/lib/editor/dashboard.ts
  // — that module is explicitly MONEY-FREE by contract (see its header). The
  // route composing the money-visible response is the right seam for a money
  // field, not the money-free data layer it calls.
  const [dashboard, earnings, releaseStats] = await Promise.all([
    getEditorDashboard(userId, creatorUserIds, { since, period }),
    getEditorEarningsSeriesSince(userId, since),
    // ⚠️ DELIBERATELY NOT ROUTED THROUGH `parseWorkspacePeriod`. Every other
    // figure on this page follows the 7d/30d/90d selector; this one is pinned to
    // EDITOR_RELEASE_WINDOW_DAYS because it is the SAME number the admin alert
    // fires on. An editor reading "you've handed back 40% (7d)" while the owner
    // is looking at a 30-day alert is two surfaces describing one editor with
    // two different facts. It renders in its own labelled card rather than in
    // the period-driven tile band, so the fixed window is stated, not implied.
    getEditorReleaseStats(userId),
  ]);

  return NextResponse.json({
    ...toResponse(dashboard),
    hasOrgRelationship,
    // ⚠️ THESE TWO WERE COMPUTED AND THEN DROPPED ON THE FLOOR. Both awaits
    // above existed, with docblocks explaining why the money is composed HERE
    // rather than in the money-free data layer — and neither value was ever put
    // in the response. The client reads `dash.earnedCentsForPeriod ?? 0`, so the
    // "Earned" tile rendered $0.00 for EVERY editor, ALWAYS, no matter what they
    // had accrued, and `dashboard.releaseStats` was permanently undefined so the
    // hand-back card never rendered at all.
    //
    // Found 2026-08-27 by an editor with a live $3.50 RECORDED accrual reading
    // $0.00 on this tile. The row was correct; the response was not. This file
    // already carries a warning about "the lie review already caught once on the
    // Earned tile" — this was the second one, and it survived because a fetch
    // that goes nowhere is invisible to tsc and to every test that asserts on
    // what the response DOES contain.
    earnedCentsForPeriod: earnings.totalCents,
    earningsSeries: earnings.points,
    releaseStats,
  });
}
