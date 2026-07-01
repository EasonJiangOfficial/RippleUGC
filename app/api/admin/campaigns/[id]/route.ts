/**
 * PATCH  /api/admin/campaigns/[id] — edit a campaign (admin)
 *   Accepts branding (name/description/color/nicheId/isJoinable) + the pay
 *   lane (base pay, view bonuses, CPM), mirroring the brand-side
 *   PATCH /api/brand/campaign validation (same zod bounds + the bonus-type
 *   exclusivity rule). When the target is a MASTER row (userId == brandId),
 *   brand-controlled fields propagate to every creator replica — the same
 *   BRAND_CONTROLLED_KEYS contract as the brand route.
 * DELETE /api/admin/campaigns/[id] — soft-archive (reversible; archivedAt +
 *   reason "MANUAL"), never a hard delete: posts/accounts/payments survive.
 *
 * Admin-only. Plan: docs/plans/admin-campaigns-and-join.md.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  MAX_PAY_RATE,
  MAX_PAY_VIEWS,
  DUPLICATE_VIEWS_MESSAGE,
  BONUS_EXCLUSIVITY_MESSAGE,
  hasUniqueViewThresholds,
  violatesBonusExclusivity,
} from "@/lib/pay-validation";

const viewBonusSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  bonus: z.number().min(0).finite().max(MAX_PAY_RATE),
});
const cpmTierSchema = z.object({
  views: z.number().int().positive().max(MAX_PAY_VIEWS),
  ratePerUnit: z.number().min(0).finite().max(MAX_PAY_RATE),
});

// Same bounds as the brand-side patchSchema (app/api/brand/campaign/route.ts)
// minus brand-only knobs (approval, pay-cycle anchors) plus the admin-only
// fields (nicheId, isJoinable).
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(2000).nullable().optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "Must be a valid hex color")
      .optional(),
    nicheId: z.string().min(1).nullable().optional(),
    isJoinable: z.boolean().optional(),
    paymentPerVideo: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
    basePayMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).optional(),
    viewBonuses: z
      .array(viewBonusSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .optional(),
    viewBonusMode: z.enum(["REPLACE", "ADD"]).optional(),
    cpmRate: z.number().min(0).finite().max(MAX_PAY_RATE).nullable().optional(),
    cpmViewUnit: z.number().int().positive().max(MAX_PAY_VIEWS).optional(),
    cpmCapViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    cpmTiers: z
      .array(cpmTierSchema)
      .refine(hasUniqueViewThresholds, DUPLICATE_VIEWS_MESSAGE)
      .optional(),
    cpmMode: z.enum(["ADD", "REPLACE"]).optional(),
    cpmMinViews: z.number().int().min(0).max(MAX_PAY_VIEWS).nullable().optional(),
    defaultHashtags: z.string().max(1000).nullable().optional(),
    dailyVideos: z.number().int().min(0).max(50).optional(),
  })
  .strict();

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }
  const data = parsed.data;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      brandId: true,
      name: true,
      viewBonuses: true,
      cpmRate: true,
      cpmTiers: true,
    },
  });
  if (!campaign) {
    return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
  }

  if (data.nicheId) {
    const niche = await prisma.niche.findUnique({
      where: { id: data.nicheId },
      select: { id: true },
    });
    if (!niche) return NextResponse.json({ error: "Niche not found" }, { status: 404 });
  }

  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.description !== undefined) updateData.description = data.description;
  if (data.color !== undefined) updateData.color = data.color;
  if (data.nicheId !== undefined) updateData.nicheId = data.nicheId;
  if (data.isJoinable !== undefined) updateData.isJoinable = data.isJoinable;
  if (data.paymentPerVideo !== undefined) updateData.paymentPerVideo = data.paymentPerVideo;
  if (data.basePayMinViews !== undefined) updateData.basePayMinViews = data.basePayMinViews;
  if (data.viewBonuses !== undefined)
    updateData.viewBonuses = [...data.viewBonuses].sort((a, b) => a.views - b.views);
  if (data.viewBonusMode !== undefined) updateData.viewBonusMode = data.viewBonusMode;
  if (data.cpmRate !== undefined) updateData.cpmRate = data.cpmRate;
  if (data.cpmViewUnit !== undefined) updateData.cpmViewUnit = data.cpmViewUnit;
  if (data.cpmCapViews !== undefined) updateData.cpmCapViews = data.cpmCapViews;
  if (data.cpmTiers !== undefined)
    updateData.cpmTiers = [...data.cpmTiers].sort((a, b) => a.views - b.views);
  if (data.cpmMode !== undefined) updateData.cpmMode = data.cpmMode;
  if (data.cpmMinViews !== undefined) updateData.cpmMinViews = data.cpmMinViews;
  if (data.dailyVideos !== undefined) updateData.dailyVideos = data.dailyVideos;
  if (data.defaultHashtags !== undefined) {
    if (data.defaultHashtags === null) {
      updateData.defaultHashtags = null;
    } else {
      // Max 5 tags server-side, each #-prefixed (same rule as the brand route).
      const tags = data.defaultHashtags
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
        .slice(0, 5)
        .map((t) => (t.startsWith("#") ? t : `#${t}`));
      updateData.defaultHashtags = tags.length > 0 ? tags.join(" ") : null;
    }
  }

  // Bonus-type exclusivity (view bonuses XOR CPM) on the RESULTING structure —
  // same edit-boundary rule as the brand route.
  if (
    data.viewBonuses !== undefined ||
    data.cpmRate !== undefined ||
    data.cpmTiers !== undefined
  ) {
    const resulting = {
      viewBonuses:
        data.viewBonuses !== undefined
          ? data.viewBonuses
          : ((campaign.viewBonuses as ReadonlyArray<unknown> | null) ?? null),
      cpmRate: data.cpmRate !== undefined ? data.cpmRate : campaign.cpmRate,
      cpmTiers:
        data.cpmTiers !== undefined
          ? data.cpmTiers
          : ((campaign.cpmTiers as ReadonlyArray<unknown> | null) ?? null),
    };
    if (violatesBonusExclusivity(resulting)) {
      return NextResponse.json({ error: BONUS_EXCLUSIVITY_MESSAGE }, { status: 400 });
    }
  }

  // Active-name uniqueness for the owner.
  if (updateData.name && updateData.name !== campaign.name) {
    const dup = await prisma.campaign.findFirst({
      where: {
        userId: campaign.userId,
        name: updateData.name as string,
        archivedAt: null,
        NOT: { id: campaign.id },
      },
      select: { id: true },
    });
    if (dup) {
      return NextResponse.json(
        { error: "A campaign with that name already exists" },
        { status: 409 },
      );
    }
  }

  await prisma.campaign.update({ where: { id: campaign.id }, data: updateData });

  // Master row → propagate brand-controlled fields to creator replicas (same
  // contract + key set as PATCH /api/brand/campaign). nicheId/isJoinable are
  // master-only concepts and deliberately NOT propagated.
  const isMaster = campaign.brandId !== null && campaign.userId === campaign.brandId;
  if (isMaster) {
    const BRAND_CONTROLLED_KEYS = new Set([
      "name",
      "paymentPerVideo",
      "basePayMinViews",
      "viewBonuses",
      "viewBonusMode",
      "cpmRate",
      "cpmViewUnit",
      "cpmCapViews",
      "cpmTiers",
      "cpmMode",
      "cpmMinViews",
      "defaultHashtags",
      "dailyVideos",
      "color",
      "description",
    ]);
    const propagateData = Object.fromEntries(
      Object.entries(updateData).filter(([k]) => BRAND_CONTROLLED_KEYS.has(k)),
    );
    if (Object.keys(propagateData).length > 0) {
      if ("name" in propagateData) {
        // Per-row updates so one (userId, name) collision doesn't block the rest.
        const rows = await prisma.campaign.findMany({
          where: { brandId: campaign.brandId, NOT: { userId: campaign.brandId! } },
          select: { id: true },
        });
        await Promise.all(
          rows.map((r) =>
            prisma.campaign
              .update({ where: { id: r.id }, data: propagateData })
              .catch(() => null),
          ),
        );
      } else {
        await prisma.campaign.updateMany({
          where: { brandId: campaign.brandId, NOT: { userId: campaign.brandId! } },
          data: propagateData,
        });
      }
    }
  }

  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin();
  if (auth.error) return auth.error;
  const { id } = await params;

  // Soft archive — reversible, keeps every post/account/payment intact.
  const result = await prisma.campaign.updateMany({
    where: { id, archivedAt: null },
    data: { archivedAt: new Date(), archiveReason: "MANUAL" },
  });
  if (result.count === 0) {
    return NextResponse.json(
      { error: "Campaign not found (or already archived)" },
      { status: 404 },
    );
  }
  return NextResponse.json({ ok: true });
}
