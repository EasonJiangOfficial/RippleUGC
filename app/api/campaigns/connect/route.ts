/**
 * POST /api/campaigns/connect — Creator connects to a brand campaign via invite code
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { canCreateCampaign } from "@/lib/plan";
import { autoAddBrandCreatorsAsInspirationSources } from "@/lib/brand-inspiration";
import { toNumOrNull } from "@/lib/money";

const schema = z.object({
  inviteCode: z.string().min(1),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid invite code" },
      { status: 400 }
    );
  }

  // Only creator accounts can join a brand campaign (brands manage their own).
  const me = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true },
  });
  if (!me || me.role !== "CREATOR") {
    return NextResponse.json(
      { error: "Only creator accounts can join a brand campaign." },
      { status: 403 }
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

  // Check if creator already has an ACTIVE campaign with this name. A
  // soft-archived campaign with the same name must NOT be auto-relinked — it's
  // hidden and excluded from the cap, so we fall through and create a fresh
  // active campaign instead (matches the partial unique on active rows).
  const existing = await prisma.campaign.findFirst({
    where: { userId: userId!, name: campaign.name, archivedAt: null },
    select: { id: true, brandId: true },
  });

  if (existing) {
    // Don't silently re-point a campaign that's already linked to a different
    // brand — that would orphan the prior brand relationship.
    if (existing.brandId && existing.brandId !== campaign.brandId) {
      return NextResponse.json(
        {
          error:
            "You already have a campaign with this name linked to another brand. Rename it first, then join.",
        },
        { status: 409 }
      );
    }
    // Link existing campaign to the brand. Copy the FULL payment field set —
    // base pay + min-views gate + bonus tiers/mode + every CPM field. The
    // creator copy is what lib/sync/campaign-pay-snapshot.ts snapshots from,
    // so a missing field here makes new joiners snapshot creator-copy
    // defaults instead of the brand's actual deal (Codex HIGH, PR #280).
    const updated = await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        brandId: campaign.brandId,
        paymentPerVideo: campaign.paymentPerVideo,
        basePayMinViews: campaign.basePayMinViews,
        viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
        viewBonusMode: campaign.viewBonusMode,
        cpmRate: campaign.cpmRate,
        cpmViewUnit: campaign.cpmViewUnit,
        cpmCapViews: campaign.cpmCapViews,
        cpmTiers: campaign.cpmTiers ?? Prisma.JsonNull,
        cpmMode: campaign.cpmMode,
        cpmMinViews: campaign.cpmMinViews,
      },
    });

    // The brand membership is the load-bearing record the brand's creators
    // list reads — it MUST be awaited. A fire-and-forget upsert is dropped when
    // the serverless function freezes right after responding, so the creator
    // joined (campaign linked above) but silently never appeared on the brand
    // side. The inspiration auto-add is non-critical but had the same
    // freeze-loss issue, so await it too (errors swallowed, never block join).
    await autoAddBrandCreatorsAsInspirationSources(existing.id, userId!).catch(
      (e) =>
        console.error("[campaigns/connect] inspiration auto-add failed:", e),
    );
    await prisma.brandMembership.upsert({
      where: { brandId_creatorId: { brandId: campaign.brandId, creatorId: userId! } },
      create: { brandId: campaign.brandId, creatorId: userId! },
      update: {},
    });

    return NextResponse.json({
      message: `Campaign "${campaign.name}" linked to ${campaign.brand?.brandName ?? "brand"}`,
      // Serialize the Decimal money columns to plain numbers (audit P1-8).
      campaign: {
        ...updated,
        paymentPerVideo: toNumOrNull(updated.paymentPerVideo),
        cpmRate: toNumOrNull(updated.cpmRate),
      },
    });
  }

  // Creating a brand-linked campaign adds a NEW active campaign that counts
  // toward the creator's plan cap exactly like POST /api/campaigns. Without this
  // gate, a creator with a SOFT-ARCHIVED same-name campaign falls through the
  // active-only name lookup above and creates an UNGATED active campaign,
  // exceeding the cap. Enforce the same cap POST /api/campaigns uses.
  const planCheck = await canCreateCampaign(userId!);
  if (!planCheck.allowed) {
    return NextResponse.json(
      { error: planCheck.reason, upgradeRequired: true },
      { status: 403 }
    );
  }

  // Create a new campaign for the creator linked to the brand. Same full
  // payment field set as the update branch above — see comment there.
  const newCampaign = await prisma.campaign.create({
    data: {
      userId: userId!,
      name: campaign.name,
      description: campaign.description,
      color: campaign.color,
      brandId: campaign.brandId,
      paymentPerVideo: campaign.paymentPerVideo,
      basePayMinViews: campaign.basePayMinViews,
      viewBonuses: campaign.viewBonuses ?? Prisma.JsonNull,
      viewBonusMode: campaign.viewBonusMode,
      cpmRate: campaign.cpmRate,
      cpmViewUnit: campaign.cpmViewUnit,
      cpmCapViews: campaign.cpmCapViews,
      cpmTiers: campaign.cpmTiers ?? Prisma.JsonNull,
      cpmMode: campaign.cpmMode,
      cpmMinViews: campaign.cpmMinViews,
    },
  });

  // Await the membership (load-bearing — the brand creators list reads it) and
  // the inspiration auto-add (non-critical, errors swallowed). See the
  // existing-campaign branch above: fire-and-forget here was dropped on
  // serverless freeze, so the creator never showed on the brand side.
  await autoAddBrandCreatorsAsInspirationSources(newCampaign.id, userId!).catch(
    (e) => console.error("[campaigns/connect] inspiration auto-add failed:", e),
  );
  await prisma.brandMembership.upsert({
    where: { brandId_creatorId: { brandId: campaign.brandId, creatorId: userId! } },
    create: { brandId: campaign.brandId, creatorId: userId! },
    update: {},
  });

  return NextResponse.json({
    message: `Joined "${campaign.name}" by ${campaign.brand?.brandName ?? "brand"}`,
    // Serialize the Decimal money columns to plain numbers (audit P1-8).
    campaign: {
      ...newCampaign,
      paymentPerVideo: toNumOrNull(newCampaign.paymentPerVideo),
      cpmRate: toNumOrNull(newCampaign.cpmRate),
    },
  }, { status: 201 });
}
