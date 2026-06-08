/**
 * GET  /api/accounts/[id]/engagement — list engagement sessions for an account
 * POST /api/accounts/[id]/engagement — start a new engagement session
 * DELETE /api/accounts/[id]/engagement — cancel all pending/running sessions (kill switch)
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { engagementQueue } from "@/lib/queue";
import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";
import { z } from "zod";

const engagementBodySchema = z.object({
  sessionType: z.enum(["manual", "pre-post", "post-post"]).default("manual"),
  scheduledPostId: z.string().cuid().optional(),
});

type RouteParams = { params: Promise<{ id: string }> };

// ─── GET: list sessions ──────────────────────────────────────────────────────

export async function GET(
  req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  // Verify ownership
  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const sessions = await prisma.engagementSession.findMany({
    where: { connectedAccountId: id },
    include: {
      _count: { select: { actions: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 20,
  });

  return NextResponse.json({ sessions });
}

// ─── POST: start a session ───────────────────────────────────────────────────

export async function POST(
  req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Warm-up / engagement bot is shelved (ban-risk). This legacy route started
  // a session WITHOUT consulting the kill switch — a direct bypass of the
  // feature flag that gates the bot everywhere else. Refuse while disabled.
  if (!WARMUP_FEATURE_ENABLED) {
    return NextResponse.json(
      { error: "Engagement / warm-up is temporarily unavailable." },
      { status: 403 },
    );
  }

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
    include: {
      campaign: {
        select: {
          brandId: true,
          brand: { select: { orgType: true } },
        },
      },
    },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Brand-only: engagement / warm-up sessions may only run for accounts on a
  // brand-sponsored campaign (not own / community campaigns).
  if (!isBrandSponsoredCampaign(account.campaign)) {
    return NextResponse.json(
      {
        error:
          "Auto warmup is available only for accounts on a brand-sponsored campaign.",
      },
      { status: 409 },
    );
  }

  const raw = await req.json().catch(() => ({}));
  const parsed = engagementBodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }
  const { sessionType, scheduledPostId } = parsed.data;

  // Check for already-running sessions on this account
  const running = await prisma.engagementSession.count({
    where: {
      connectedAccountId: id,
      status: { in: ["PENDING", "RUNNING"] },
    },
  });
  if (running > 0) {
    return NextResponse.json(
      { error: "An engagement session is already running for this account" },
      { status: 409 }
    );
  }

  // Create session record
  const session = await prisma.engagementSession.create({
    data: {
      connectedAccountId: id,
      platform: account.platform,
      sessionType,
      scheduledPostId: scheduledPostId ?? null,
      status: "PENDING",
    },
  });

  // Enqueue the engagement job
  await engagementQueue.add(
    "engagement-session",
    {
      sessionId: session.id,
      connectedAccountId: id,
      platform: account.platform,
      username: account.username,
    },
    {
      jobId: `engagement-${session.id}`,
    }
  );

  console.log(
    `[engagement-api] Enqueued engagement session ${session.id} for ${account.platform} @${account.username}`
  );

  return NextResponse.json({ session }, { status: 201 });
}

// ─── DELETE: kill switch — cancel all pending/running sessions ───────────────

export async function DELETE(
  _req: NextRequest,
  { params }: RouteParams
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id, userId: userId! },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const { count } = await prisma.engagementSession.updateMany({
    where: {
      connectedAccountId: id,
      status: { in: ["PENDING", "RUNNING"] },
    },
    data: { status: "CANCELLED", endedAt: new Date() },
  });

  console.log(
    `[engagement-api] Kill switch: cancelled ${count} sessions for account ${id}`
  );

  return NextResponse.json({ cancelled: count });
}
