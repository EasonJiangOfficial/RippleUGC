/**
 * POST /api/campaigns/connect — Creator connects to a brand campaign via invite code
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { autoAddBrandCreatorsAsInspirationSources } from "@/lib/brand-inspiration";
import { toNumOrNull } from "@/lib/money";

const schema = z.object({
  inviteCode: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid invite code" },
      { status: 400 }
    );
  }

  const { inviteCode } = parsed.data;

  // Find the brand campaign by invite code
  const campaign = await prisma.campaign.findUnique({
    where: { inviteCode },
    include: {
      brand: {
        select: { id: true, brandName: true },
      },
    },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json(
      { error: "Invalid or expired invite code" },
      { status: 404 }
    );
  }

  // Check if creator already has a campaign with this name
  const existing = await prisma.campaign.findUnique({
    where: { userId_name: { userId: userId!, name: campaign.name } },
  });

  if (existing) {
    // Link existing campaign to the brand
    const updated = await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        brandId: campaign.brandId,
        paymentPerVideo: campaign.paymentPerVideo,
        viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
      },
    });

    // Fire-and-forget: add brand creators as inspiration + create membership
    void autoAddBrandCreatorsAsInspirationSources(existing.id, userId!);
    void prisma.brandMembership.upsert({
      where: { brandId_creatorId: { brandId: campaign.brandId, creatorId: userId! } },
      create: { brandId: campaign.brandId, creatorId: userId! },
      update: {},
    });

    return NextResponse.json({
      message: `Campaign "${campaign.name}" linked to ${campaign.brand?.brandName ?? "brand"}`,
      // Serialize the Decimal paymentPerVideo to a plain number (audit P1-8).
      campaign: { ...updated, paymentPerVideo: toNumOrNull(updated.paymentPerVideo) },
    });
  }

  // Create a new campaign for the creator linked to the brand
  const newCampaign = await prisma.campaign.create({
    data: {
      userId: userId!,
      name: campaign.name,
      description: campaign.description,
      color: campaign.color,
      brandId: campaign.brandId,
      paymentPerVideo: campaign.paymentPerVideo,
      viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
    },
  });

  // Fire-and-forget: add brand creators as inspiration + create membership
  void autoAddBrandCreatorsAsInspirationSources(newCampaign.id, userId!);
  void prisma.brandMembership.upsert({
    where: { brandId_creatorId: { brandId: campaign.brandId, creatorId: userId! } },
    create: { brandId: campaign.brandId, creatorId: userId! },
    update: {},
  });

  return NextResponse.json({
    message: `Joined "${campaign.name}" by ${campaign.brand?.brandName ?? "brand"}`,
    // Serialize the Decimal paymentPerVideo to a plain number (audit P1-8).
    campaign: { ...newCampaign, paymentPerVideo: toNumOrNull(newCampaign.paymentPerVideo) },
  }, { status: 201 });
}
