/**
 * GET   /api/admin/portfolio-builder/settings — current Portfolio Maker config
 * PATCH /api/admin/portfolio-builder/settings — update it
 *
 * Admin-only. Backs the Settings panel of the Portfolio Builder dashboard.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { toNum } from "@/lib/money";
import {
  getPortfolioSettings,
  invalidatePortfolioSettingsCache,
} from "@/lib/portfolio/settings";
import { routeHandler } from "@/lib/api/json-boundary";

/** Serialize the Decimal money column for JSON transport. */
function serialize(s: Awaited<ReturnType<typeof getPortfolioSettings>>) {
  return {
    priceUsd: toNum(s.priceUsd),
    trialPreviewDays: s.trialPreviewDays,
    generationEnabled: s.generationEnabled,
    apiFallbackEnabled: s.apiFallbackEnabled,
    maxGenerationsPerDay: s.maxGenerationsPerDay,
    defaultRegenLimit: s.defaultRegenLimit,
    updatedAt: s.updatedAt.toISOString(),
  };
}

const patchSchema = z.object({
  priceUsd: z.number().min(0).max(100000).optional(),
  trialPreviewDays: z.number().int().min(1).max(90).optional(),
  generationEnabled: z.boolean().optional(),
  apiFallbackEnabled: z.boolean().optional(),
  maxGenerationsPerDay: z.number().int().min(1).max(1000).optional(),
  defaultRegenLimit: z.number().int().min(0).max(100).optional(),
});

export async function GET() {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const settings = await getPortfolioSettings();
  return NextResponse.json(serialize(settings));
}

async function patchHandler(req: NextRequest) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten().fieldErrors },
      { status: 400 },
    );
  }

  const updated = await prisma.portfolioSettings.upsert({
    where: { id: "default" },
    update: parsed.data,
    create: { id: "default", ...parsed.data },
  });
  invalidatePortfolioSettingsCache();

  return NextResponse.json(serialize(updated));
}

export const PATCH = routeHandler("admin/portfolio-builder/settings PATCH", patchHandler);
