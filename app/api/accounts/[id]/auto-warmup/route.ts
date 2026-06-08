/**
 * PATCH /api/accounts/[id]/auto-warmup — toggle autoWarmup on a connected account
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";
import {
  PLAN_LIMITS,
  canCreateWarmupSession,
  countWarmupSessionsCreatedToday,
  type Plan,
} from "@/lib/plan";
import { WARMUP_FEATURE_ENABLED } from "@/lib/feature-flags";
import { isBrandSponsoredCampaign } from "@/lib/posts/warmup-gate";

const schema = z.object({
  autoWarmup: z.boolean(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const { id } = await params;
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // Feature shelved: refuse to ENABLE warmup (disabling stays allowed so any
    // account that previously turned it on can be cleared).
    if (parsed.data.autoWarmup && !WARMUP_FEATURE_ENABLED) {
      return NextResponse.json(
        { error: "Auto warmup is temporarily unavailable." },
        { status: 403 },
      );
    }

    // Verify account belongs to user. Include the account's campaign + brand
    // orgType so we can enforce the brand-only rule below.
    const account = await prisma.connectedAccount.findFirst({
      where: { id, userId: userId! },
      select: {
        id: true,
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
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    // Brand-only: auto warmup may only be ENABLED for accounts on a
    // brand-sponsored campaign (brandId != null AND the brand isn't a
    // metrics-only COMMUNITY org). Own/creator-only campaigns and community
    // orgs are rejected. Disabling stays allowed for everyone (see above), so a
    // stale autoWarmup=true on a now-own campaign can always be cleared.
    if (parsed.data.autoWarmup && !isBrandSponsoredCampaign(account.campaign)) {
      return NextResponse.json(
        {
          error:
            "Auto warmup is available only for accounts on a brand-sponsored campaign.",
        },
        { status: 409 },
      );
    }

    // Can only enable autoWarmup if cookies are linked
    if (parsed.data.autoWarmup && !account.browserCookies) {
      return NextResponse.json(
        { error: "Link browser session cookies before enabling auto warmup" },
        { status: 400 }
      );
    }

    if (parsed.data.autoWarmup) {
      const user = await prisma.user.findUnique({
        where: { id: userId! },
        select: { plan: true, trialEndsAt: true },
      });
      if (!user) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }

      const trialActive =
        user.trialEndsAt !== null && user.trialEndsAt.getTime() > Date.now();
      const plan = trialActive ? "MAX" : (user.plan as Plan);
      const limit = PLAN_LIMITS[plan].warmupsPerDay;
      if (limit <= 0) {
        return NextResponse.json(
          { error: "Auto warmup is available on Pro and Max plans." },
          { status: 403 },
        );
      }

      const warmupsToday = await countWarmupSessionsCreatedToday(userId!);
      if (warmupsToday >= limit) {
        return NextResponse.json(
          { error: `Daily auto warmup limit reached (${warmupsToday}/${limit}).` },
          { status: 429 },
        );
      }

      const sessionCheck = await canCreateWarmupSession(userId!);
      if (!sessionCheck.allowed) {
        return NextResponse.json({ error: sessionCheck.reason }, { status: 429 });
      }
    }

    await prisma.connectedAccount.update({
      where: { id },
      data: { autoWarmup: parsed.data.autoWarmup },
    });

    return NextResponse.json({ success: true, autoWarmup: parsed.data.autoWarmup });
  } catch (err) {
    console.error("[auto-warmup] PATCH error:", err);
    return NextResponse.json({ error: "Failed to update" }, { status: 500 });
  }
}
