/**
 * POST /api/brand/campaign/regenerate-code
 * Generates a new invite code for the brand's single UGC-program campaign.
 * Old code becomes invalid immediately.
 */
import { NextRequest, NextResponse } from "next/server";
import { createId } from "@paralleldrive/cuid2";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

export async function POST(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!user || user.role !== "BRAND") {
    return NextResponse.json(
      { error: "Access denied. Brand account required." },
      { status: 403 },
    );
  }

  const campaign = await getOrCreateBrandCampaign(userId!);
  const inviteCode = createId().slice(0, 8).toUpperCase();

  const updated = await prisma.campaign.update({
    where: { id: campaign.id },
    data: { inviteCode },
    select: { id: true, inviteCode: true },
  });

  return NextResponse.json(updated);
}
