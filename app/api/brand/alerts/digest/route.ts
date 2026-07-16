/**
 * Brand/community-wide DAILY DISCORD DIGEST bulk control — lives on the
 * Alerts page's Discord section (AlertsDiscordCard) for BOTH the brand and
 * community variants (they share AlertsPageClient + this same endpoint).
 *
 *  - GET   /api/brand/alerts/digest → { enabledCount, totalCount }
 *  - PATCH /api/brand/alerts/digest → { discordDigestEnabled } bulk-sets
 *          discordDigestEnabled on EVERY BrandMembership row owned by the
 *          caller's org.
 *
 * Org-kind-agnostic BY DESIGN: the daily-discord-digest worker already DMs
 * both brand and community creators (see the per-creator route's docblock at
 * app/api/brand/creators/[id]/digest/route.ts and the community-variant copy
 * in components/alerts/AlertsDiscordCard.tsx), and `blockIfCommunityOrg` is
 * scoped to posting/payout/payment features only (lib/community/gating.ts) —
 * digest is not one of them. Do NOT add community gating here.
 *
 * Cross-tenant safety: requireBrandSession resolves the acting org's own id
 * (brandId) from the session/DB — never from client input — and every query
 * below is scoped `where: { brandId }`. No client-supplied org id exists on
 * this route, so there is no id to spoof.
 *
 * The per-creator override now lives in the Alerts page's "Manage per
 * creator" list (components/alerts/AlertsDigestCreatorList.tsx), which
 * reuses the per-[id] digest route below unchanged (owner decision
 * 2026-07-16: the old creator-detail-page controls — CreatorDigestToggleCard
 * / CreatorInfoCard's checkbox — are gone). This bulk control just mass-sets
 * the same column.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const [totalCount, enabledCount] = await Promise.all([
    prisma.brandMembership.count({ where: { brandId: brandId! } }),
    prisma.brandMembership.count({
      where: { brandId: brandId!, discordDigestEnabled: true },
    }),
  ]);

  return NextResponse.json({ enabledCount, totalCount });
}

const patchSchema = z.object({ discordDigestEnabled: z.boolean() });

async function patchHandler(req: NextRequest) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const result = await prisma.brandMembership.updateMany({
    where: { brandId: brandId! },
    data: { discordDigestEnabled: parsed.data.discordDigestEnabled },
  });

  return NextResponse.json({ ok: true, updatedCount: result.count });
}

export const PATCH = withJsonErrorBoundary("brand/alerts/digest PATCH", patchHandler);
