/**
 * POST /api/engagement/session — Log an engagement session from the Chrome extension
 * GET  /api/engagement/session — Get recent engagement sessions (last 20)
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { checkRateLimit } from "@/lib/rate-limit";

const createSessionSchema = z.object({
  connectedAccountId: z.string().min(1),
  scheduledPostId: z.string().optional(),
  platform: z.enum(["INSTAGRAM", "TIKTOK"]),
  duration: z.number().int().min(0),
  actions: z.object({
    watched: z.number().int().min(0).default(0),
    liked: z.number().int().min(0).default(0),
    commented: z.number().int().min(0).default(0),
    followed: z.number().int().min(0).default(0),
    reshared: z.number().int().min(0).default(0),
  }),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
  type: z.enum(["pre-post", "post-post", "manual"]),
});

// ─── POST ────────────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const rl = await checkRateLimit(`eng-session:${userId}`, { maxRequests: 30, windowSec: 60 });
    if (!rl.allowed) return NextResponse.json({ error: "Too many requests" }, { status: 429 });

    const body = await req.json();
    const parsed = createSessionSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const data = parsed.data;

    // Verify the connected account belongs to this user
    const account = await prisma.connectedAccount.findFirst({
      where: {
        id: data.connectedAccountId,
        userId: userId!,
      },
    });

    if (!account) {
      return NextResponse.json(
        { error: "Connected account not found" },
        { status: 404 }
      );
    }

    // Build engagement actions from the summary counts
    const actionEntries: Array<{
      action: "LIKE" | "FOLLOW" | "COMMENT" | "SCROLL" | "RESHARE";
      detail: string;
    }> = [];

    if (data.actions.watched > 0) {
      actionEntries.push({
        action: "SCROLL",
        detail: `Watched ${data.actions.watched} posts`,
      });
    }
    if (data.actions.liked > 0) {
      actionEntries.push({
        action: "LIKE",
        detail: `Liked ${data.actions.liked} posts`,
      });
    }
    if (data.actions.commented > 0) {
      actionEntries.push({
        action: "COMMENT",
        detail: `Commented on ${data.actions.commented} posts`,
      });
    }
    if (data.actions.followed > 0) {
      actionEntries.push({
        action: "FOLLOW",
        detail: `Followed ${data.actions.followed} accounts`,
      });
    }
    if (data.actions.reshared > 0) {
      actionEntries.push({
        action: "RESHARE",
        detail: `Reshared ${data.actions.reshared} posts`,
      });
    }

    const session = await prisma.engagementSession.create({
      data: {
        connectedAccountId: data.connectedAccountId,
        scheduledPostId: data.scheduledPostId ?? null,
        platform: data.platform,
        sessionType: data.type,
        status: "COMPLETED",
        startedAt: new Date(data.startedAt),
        endedAt: new Date(data.endedAt),
        actions: {
          create: actionEntries,
        },
      },
      include: {
        actions: true,
      },
    });

    return NextResponse.json({ session }, { status: 201 });
  } catch (err: unknown) {
    console.error("[engagement/session] POST error:", err);
    return NextResponse.json(
      { error: "Failed to log engagement session" },
      { status: 500 }
    );
  }
}

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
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
      take: 20,
    });

    return NextResponse.json({ sessions });
  } catch (err: unknown) {
    console.error("[engagement/session] GET error:", err);
    return NextResponse.json(
      { error: "Failed to fetch sessions" },
      { status: 500 }
    );
  }
}
