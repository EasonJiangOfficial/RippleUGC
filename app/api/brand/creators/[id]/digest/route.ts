/**
 * Brand leader — per-creator DAILY DISCORD DIGEST toggle.
 *  - GET   /api/brand/creators/[id]/digest → { discordDigestEnabled, discord: {connected, channelMapped} }
 *  - PATCH /api/brand/creators/[id]/digest → { discordDigestEnabled }
 *
 * IDOR-safe: requireBrandSession resolves the acting brand org, and we verify
 * [id] is a current member (BrandMembership) before reading/writing (404
 * otherwise). Mirrors the community info route's guard; the digest worker is
 * shared across both org kinds. Brands already have the Discord connect +
 * channel-mapping UI in brand settings, so this route only owns the toggle.
 *
 * PATCH is REUSED (unchanged) by the Alerts page's per-creator digest list
 * (components/alerts/AlertsDigestCreatorList.tsx) — the old caller,
 * CreatorDigestToggleCard on the creator-detail page, was removed (owner
 * decision 2026-07-16). That list's GET (listing every creator at once) is a
 * separate sibling route, app/api/brand/alerts/digest/creators/route.ts,
 * which batches Discord-status resolution instead of calling THIS GET once
 * per creator.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { resolveDigestDiscordStatus } from "@/lib/community/discord-digest";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  const [membership, discord] = await Promise.all([
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: brandId!, creatorId: id } },
      select: { discordDigestEnabled: true },
    }),
    resolveDigestDiscordStatus(brandId!, id),
  ]);

  return NextResponse.json({
    discordDigestEnabled: membership?.discordDigestEnabled ?? false,
    discord,
  });
}

const patchSchema = z.object({ discordDigestEnabled: z.boolean() });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  await prisma.brandMembership.update({
    where: { brandId_creatorId: { brandId: brandId!, creatorId: id } },
    data: { discordDigestEnabled: parsed.data.discordDigestEnabled },
  });

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("brand/creators/[id]/digest PATCH", patchHandler);
