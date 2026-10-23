/**
 * POST /api/admin/campaigns/[id]/link-creators — attach existing creators to
 * a MASTER campaign (Phase 1b). Body: { creatorIds: string[] }.
 *
 * Each creator goes through the shared joinBrandCampaign (same semantics as
 * the invite-code connect: link-or-create replica, full pay copy, membership,
 * inspiration sync, niche stamp). Plan caps are HONORED — a creator at their
 * campaign limit is reported as skipped, not silently forced over the cap.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { joinBrandCampaign } from "@/lib/campaign/join-campaign";

const schema = z
  .object({ creatorIds: z.array(z.string().min(1)).min(1).max(100) })
  .strict();

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;
  const { id } = await params;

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

  // STRICT master check (Codex #1): userId === brandId — linking creators to
  // a REPLICA id would write replica-to-replica master links.
  const master = await prisma.campaign.findFirst({
    where: { id, archivedAt: null, brandId: { not: null } },
    select: { id: true, userId: true, brandId: true },
  });
  if (!master || master.userId !== master.brandId) {
    return NextResponse.json(
      { error: "Master UGC deal not found (or archived)" },
      { status: 404 },
    );
  }

  const linked: string[] = [];
  const skipped: { creatorId: string; reason: string }[] = [];
  for (const creatorId of parsed.data.creatorIds) {
    const result = await joinBrandCampaign({
      creatorId,
      masterCampaignId: id,
    });
    if (result.ok) linked.push(creatorId);
    else skipped.push({ creatorId, reason: result.message });
  }

  return NextResponse.json({ linked, skipped });
}
