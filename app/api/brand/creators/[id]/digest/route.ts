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
import { requireBrandSession } from "@/lib/brand-auth";
import {
  getCreatorDigestStatus,
  isOrgMember,
  setCreatorDigest,
} from "@/lib/alerts/digest-admin";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isOrgMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  return NextResponse.json(await getCreatorDigestStatus(brandId!, id));
}

const patchSchema = z.object({ discordDigestEnabled: z.boolean() });

async function patchHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isOrgMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  await setCreatorDigest(brandId!, id, parsed.data.discordDigestEnabled);

  return NextResponse.json({ ok: true });
}

export const PATCH = withJsonErrorBoundary("brand/creators/[id]/digest PATCH", patchHandler);
