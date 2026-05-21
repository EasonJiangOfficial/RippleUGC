/**
 * GET /api/engagement/sessions — Engagement session history for the web dashboard.
 *
 * Returns sessions with actions, stats, and connected account info.
 * Authenticated via NextAuth session (not extension auth).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { startOfWeek } from "date-fns";

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const sessions = await prisma.engagementSession.findMany({
    where: {
      connectedAccount: {
        userId: userId!,
      },
    },
    include: {
      actions: true,
      connectedAccount: {
        select: {
          platform: true,
          username: true,
        },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  // Compute stats
  const totalSessions = sessions.length;

  const totalWatched = sessions.reduce((sum, s) => {
    const scrollAction = s.actions.find((a) => a.action === "SCROLL");
    const match = scrollAction?.detail?.match(/\d+/);
    return sum + (match ? parseInt(match[0], 10) : 0);
  }, 0);

  const totalDuration = sessions.reduce((sum, s) => {
    if (s.startedAt && s.endedAt) {
      return sum + (new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime());
    }
    return sum;
  }, 0);

  const sessionsWithDuration = sessions.filter((s) => s.startedAt && s.endedAt).length;
  const avgDurationMs = sessionsWithDuration > 0 ? totalDuration / sessionsWithDuration : 0;

  const weekStart = startOfWeek(new Date());
  const thisWeekSessions = sessions.filter(
    (s) => new Date(s.createdAt) >= weekStart
  ).length;

  return NextResponse.json({
    stats: {
      totalSessions,
      totalWatched,
      avgDurationMs,
      thisWeekSessions,
    },
    sessions: sessions.map((s) => {
      const actionCounts = {
        watched: 0,
        liked: 0,
        commented: 0,
        followed: 0,
        reshared: 0,
        copied: 0,
      };

      for (const a of s.actions) {
        const match = a.detail?.match(/\d+/);
        const count = match ? parseInt(match[0], 10) : 1;
        switch (a.action) {
          case "SCROLL":
            actionCounts.watched += count;
            break;
          case "LIKE":
            actionCounts.liked += count;
            break;
          case "COMMENT":
            actionCounts.commented += count;
            break;
          case "FOLLOW":
            actionCounts.followed += count;
            break;
          case "RESHARE":
            actionCounts.reshared += count;
            break;
          case "COPY_LINK":
            actionCounts.copied += count;
            break;
        }
      }

      const durationMs =
        s.startedAt && s.endedAt
          ? new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()
          : 0;

      return {
        id: s.id,
        platform: s.connectedAccount.platform,
        username: s.connectedAccount.username,
        sessionType: s.sessionType,
        status: s.status,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        durationMs,
        actionCounts,
        recordingUrl: s.recordingUrl ?? null,
        createdAt: s.createdAt,
      };
    }),
  });
}
