/**
 * POST /api/engagement/warmup — Start a warmup session for a connected account
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { warmupQueue, WarmupJobData } from "@/lib/queue";
import { checkRateLimit } from "@/lib/rate-limit";
import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";

const startWarmupSchema = z.object({
  accountId: z.string().min(1),
  record: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    // Feature shelved — no warmup sessions can be started.
    if (!WARMUP_FEATURE_ENABLED) {
      return NextResponse.json(
        { error: "Warmup is temporarily unavailable." },
        { status: 403 },
      );
    }

    const rl = await checkRateLimit(`warmup:${userId}`, { maxRequests: 10, windowSec: 3600 });
    if (!rl.allowed) {
      return NextResponse.json({ error: "Too many warmup requests. Try again later." }, { status: 429 });
    }

    const body = await req.json();
    const parsed = startWarmupSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 },
      );
    }

    const { accountId, record } = parsed.data;

    // Verify the connected account belongs to this user
    const account = await prisma.connectedAccount.findFirst({
      where: {
        id: accountId,
        userId: userId!,
      },
      select: {
        id: true,
        platform: true,
        username: true,
        autoWarmup: true,
        browserCookies: true,
        campaign: {
          select: {
            brandId: true,
            brand: { select: { orgType: true } },
          },
        },
      },
    });

    if (!account) {
      return NextResponse.json(
        { error: "Connected account not found" },
        { status: 404 },
      );
    }

    // Brand-only: warmup sessions may only run for accounts on a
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

    if (!account.autoWarmup) {
      return NextResponse.json(
        { error: "Auto warmup is not enabled for this account" },
        { status: 400 },
      );
    }

    if (!account.browserCookies) {
      return NextResponse.json(
        { error: "Browser cookies are not linked for this account" },
        { status: 400 },
      );
    }

    // Create a PENDING engagement session
    const session = await prisma.engagementSession.create({
      data: {
        connectedAccountId: account.id,
        platform: account.platform,
        sessionType: "pre-post",
        status: "PENDING",
      },
    });

    // Queue the warmup job
    const jobData: WarmupJobData = {
      connectedAccountId: account.id,
      platform: account.platform as "INSTAGRAM" | "TIKTOK",
      username: account.username,
      sessionType: "pre-post",
      recordVideo: record ?? false,
    };

    await warmupQueue.add(`warmup-${account.id}`, jobData, {
      jobId: `warmup-${session.id}`,
    });

    return NextResponse.json({ sessionId: session.id, success: true });
  } catch (err: unknown) {
    console.error("[engagement/warmup] POST error:", err);
    return NextResponse.json(
      { error: "Failed to start warmup session" },
      { status: 500 },
    );
  }
}
