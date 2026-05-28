/**
 * GET  /api/admin/settings — return current site settings
 * PATCH /api/admin/settings — update site settings
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getSiteSettings, invalidateSettingsCache } from "@/lib/site-settings";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toNum } from "@/lib/money";

const patchSchema = z.object({
  prePostScrollMin: z.number().int().min(1).max(60).optional(),
  postPostScrollMin: z.number().int().min(1).max(60).optional(),
  maxFreeRefreshes: z.number().int().min(0).max(100).optional(),
  maxProRefreshes: z.number().int().min(0).max(100).optional(),
  maxMaxRefreshes: z.number().int().min(0).max(100).optional(),
  viewFreezeDays: z.number().int().min(1).max(365).optional(),
  maintenanceMode: z.boolean().optional(),
  // Inspiration settings
  inspirationAutoRefresh: z.boolean().optional(),
  inspirationRefreshHour: z.number().int().min(0).max(23).optional(),
  inspirationMaxScrapePerRun: z.number().int().min(1).max(500).optional(),
  // Auto view-refresh settings
  autoRefreshEnabled: z.boolean().optional(),
  autoRefreshHour: z.number().int().min(0).max(23).optional(),
  // Brand billing settings
  brandSeatPriceUsd: z.number().min(0).optional(),
  brandCalendlyUrl: z.string().url().max(2048).nullish(),
});

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(_req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const settings = await getSiteSettings();
  // brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
  return NextResponse.json({
    ...settings,
    brandSeatPriceUsd: toNum(settings.brandSeatPriceUsd),
  });
}

// ─── PATCH ───────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }

  const updated = await prisma.siteSettings.upsert({
    where: { id: "default" },
    update: parsed.data,
    create: { id: "default", ...parsed.data },
  });

  invalidateSettingsCache();

  // brandSeatPriceUsd is a Decimal money column — serialize (audit P1-8).
  return NextResponse.json({
    ...updated,
    brandSeatPriceUsd: toNum(updated.brandSeatPriceUsd),
  });
}
