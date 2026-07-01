/**
 * POST /api/admin/campaigns/group — fuzzy-merge grouping (Phase 1b; plan:
 * docs/plans/admin-campaigns-and-join.md).
 *
 * Turns N creator-made MANUAL campaigns (same/similar names) into one brand
 * master group. RE-POINT, never copy: each creator's campaign row keeps its
 * id, name, posts, accounts, and metrics — only `brandId` +
 * `masterCampaignId` are written (plus an OPT-IN pay copy). Body:
 *
 *   {
 *     campaignIds: string[],      // manual campaigns to group (≥1)
 *     brandId: string,            // existing brand org to group under
 *     masterName?: string,        // master campaign name (default: first campaign's)
 *     nicheId?: string,           // set on the master (creators inherit via stamp)
 *     copyPay?: boolean           // default FALSE — a fresh master has blank pay
 *   }                             //   and copying would wipe creators' settings
 *
 * Per grouped creator (after the tx): BrandMembership upsert +
 * syncBrandInspirationForCreator (instant mutual inspiration — the daily
 * reconcile alone would lag 24h) + campaign-niche stamp. Guard: two selected
 * campaigns owned by the SAME creator are rejected.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { syncBrandInspirationForCreator } from "@/lib/brand-inspiration";
import { stampCreatorNicheFromCampaign } from "@/lib/campaign/niche-stamp";

const schema = z
  .object({
    campaignIds: z.array(z.string().min(1)).min(1).max(100),
    brandId: z.string().min(1),
    masterName: z.string().trim().min(1).max(120).optional(),
    nicheId: z.string().min(1).nullable().optional(),
    copyPay: z.boolean().optional(),
  })
  .strict();

export async function POST(req: NextRequest) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const { campaignIds, brandId, masterName, nicheId, copyPay } = parsed.data;

  const brand = await prisma.user.findFirst({
    where: { id: brandId, role: "BRAND" },
    select: { id: true, orgType: true },
  });
  if (!brand) {
    return NextResponse.json({ error: "Brand org not found" }, { status: 404 });
  }
  if (brand.orgType === "COMMUNITY") {
    return NextResponse.json(
      { error: "Community orgs can't own campaigns." },
      { status: 400 },
    );
  }

  // Only ACTIVE MANUAL campaigns are groupable — a brand-linked row already
  // belongs to another group and must be un-linked deliberately first.
  const campaigns = await prisma.campaign.findMany({
    where: { id: { in: campaignIds }, archivedAt: null },
    select: { id: true, name: true, userId: true, brandId: true },
  });
  if (campaigns.length !== campaignIds.length) {
    return NextResponse.json(
      { error: "One or more campaigns were not found (or are archived)." },
      { status: 404 },
    );
  }
  const alreadyLinked = campaigns.filter((c) => c.brandId !== null);
  if (alreadyLinked.length > 0) {
    return NextResponse.json(
      {
        error: `Already brand-linked: ${alreadyLinked.map((c) => c.name).join(", ")}. Only manual campaigns can be grouped.`,
      },
      { status: 409 },
    );
  }
  const owners = campaigns.map((c) => c.userId);
  if (new Set(owners).size !== owners.length) {
    return NextResponse.json(
      {
        error:
          "Two selected campaigns belong to the same creator — a creator can hold only one campaign in a group.",
      },
      { status: 409 },
    );
  }

  if (nicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: nicheId },
      select: { id: true },
    });
    if (!niche) return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  // Master: reuse the brand's active master with this name, else create it.
  const name = masterName ?? campaigns[0].name;
  let master = await prisma.campaign.findFirst({
    where: { brandId, userId: brandId, name, archivedAt: null },
    select: { id: true },
  });
  if (!master) {
    master = await prisma.campaign.create({
      data: {
        userId: brandId,
        brandId,
        name,
        nicheId: nicheId ?? null,
      },
      select: { id: true },
    });
  } else if (nicheId !== undefined) {
    await prisma.campaign.update({
      where: { id: master.id },
      data: { nicheId },
    });
  }

  // Optional pay copy — from the master onto the grouped rows. OPT-IN: a
  // freshly-created master has blank pay and copying would wipe each
  // creator's existing manual pay settings (audit-corrected assumption).
  const masterFull = copyPay
    ? await prisma.campaign.findUnique({ where: { id: master.id } })
    : null;

  // The re-point itself is atomic across all selected campaigns.
  await prisma.$transaction([
    ...campaigns.map((c) =>
      prisma.campaign.update({
        where: { id: c.id },
        data: {
          brandId,
          masterCampaignId: master!.id,
          // Full mirror of the master's pay lane (JsonNull CLEARS a bonus
          // lane the master doesn't use — `?? undefined` would wrongly keep
          // the creator's old values on a copy the admin opted into).
          ...(masterFull
            ? {
                paymentPerVideo: masterFull.paymentPerVideo,
                basePayMinViews: masterFull.basePayMinViews,
                viewBonuses: (masterFull.viewBonuses ??
                  Prisma.JsonNull) as Prisma.InputJsonValue,
                viewBonusMode: masterFull.viewBonusMode,
                cpmRate: masterFull.cpmRate,
                cpmViewUnit: masterFull.cpmViewUnit,
                cpmCapViews: masterFull.cpmCapViews,
                cpmTiers: (masterFull.cpmTiers ??
                  Prisma.JsonNull) as Prisma.InputJsonValue,
                cpmMode: masterFull.cpmMode,
                cpmMinViews: masterFull.cpmMinViews,
              }
            : {}),
        },
      }),
    ),
    ...campaigns.map((c) =>
      prisma.brandMembership.upsert({
        where: { brandId_creatorId: { brandId, creatorId: c.userId } },
        create: { brandId, creatorId: c.userId },
        update: {},
      }),
    ),
  ]);

  // Post-tx side effects, best-effort per creator: instant mutual inspiration
  // (no lifecycle hook fires on a brandId write; the daily reconcile alone
  // would lag ~24h) + niche inheritance.
  for (const c of campaigns) {
    await syncBrandInspirationForCreator(brandId, c.userId).catch((e) =>
      console.error("[campaigns/group] inspiration sync failed:", e),
    );
    await stampCreatorNicheFromCampaign(c.id, c.userId);
  }

  return NextResponse.json({
    masterId: master.id,
    grouped: campaigns.length,
  });
}
