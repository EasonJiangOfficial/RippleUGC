/**
 * GET /api/refresh/tags/assignments?campaignId= — tag labels per inspiration target
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { listCampaignTagAssignments } from "@/lib/refresh/tag-queries";

const querySchema = z.object({
  campaignId: z.string().min(1, "campaignId is required"),
});

export async function GET(req: NextRequest) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const parsed = querySchema.safeParse({
    campaignId: req.nextUrl.searchParams.get("campaignId") ?? "",
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const campaign = await prisma.campaign.findFirst({
    where: { id: parsed.data.campaignId, userId: userId! },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  const assignments = await listCampaignTagAssignments(userId!, parsed.data.campaignId);
  return NextResponse.json({ assignments });
}
