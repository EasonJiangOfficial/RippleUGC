/**
 * GET  /api/admin/referrals/settings — return referral program settings
 * PATCH /api/admin/referrals/settings — update referral program settings
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import {
  getReferralProgramSettings,
  invalidateReferralSettingsCache,
} from "@/lib/referral/settings";
import type { ReferralProgramSettingsDto } from "@/lib/referral/types";
import { routeHandler } from "@/lib/api/json-boundary";

const stripeIdSchema = z.string().max(255).nullish();
const rewardCentsSchema = z.number().int().min(0).max(100_000);

const patchSchema = z.object({
  enabled: z.boolean().optional(),
  referrerRewardCents: rewardCentsSchema.optional(),
  referrerRewardLiteCents: rewardCentsSchema.optional(),
  referrerRewardProCents: rewardCentsSchema.optional(),
  referrerRewardMaxCents: rewardCentsSchema.optional(),
  attributionWindowDays: z.number().int().min(1).max(90).optional(),
  minWithdrawalCents: z.number().int().min(500).max(100_000).optional(),
  // Legacy/history fields. Kept API-compatible; checkout never spends them.
  stripeCouponId: stripeIdSchema,
  stripePromotionCodeId: stripeIdSchema,
});

function toDto(row: Awaited<ReturnType<typeof getReferralProgramSettings>>): ReferralProgramSettingsDto {
  return {
    id: row.id,
    enabled: row.enabled,
    referrerRewardCents: row.referrerRewardCents,
    referrerRewardLiteCents: row.referrerRewardLiteCents,
    referrerRewardProCents: row.referrerRewardProCents,
    referrerRewardMaxCents: row.referrerRewardMaxCents,
    attributionWindowDays: row.attributionWindowDays,
    minWithdrawalCents: row.minWithdrawalCents,
    stripeCouponId: row.stripeCouponId,
    stripePromotionCodeId: row.stripePromotionCodeId,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin("page:referrals");
  if (error) return error;

  const settings = await getReferralProgramSettings();
  return NextResponse.json(toDto(settings));
}

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:referrals");
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const updated = await prisma.referralProgramSettings.upsert({
    where: { id: "default" },
    update: parsed.data,
    create: { id: "default", ...parsed.data },
  });

  invalidateReferralSettingsCache();

  return NextResponse.json(toDto(updated));
}

export const PATCH = routeHandler("admin/referrals/settings PATCH", patchHandler);
