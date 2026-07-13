/**
 * Brand leader — send a ONE-OFF test digest to a creator's Discord channel now,
 * to verify delivery without waiting for the 08:00 sweep. IDOR-safe
 * (requireBrandSession + membership check). Never stamps the daily idempotency
 * marker or snapshot — it's out of band from the sweep.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { sendCreatorDigestNow } from "@/lib/community/discord-digest";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

async function postHandler(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  const result = await sendCreatorDigestNow({ brandId: brandId!, creatorId: id });
  if (!result.ok) {
    return NextResponse.json({ ok: false, reason: result.reason }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}

export const POST = withJsonErrorBoundary("brand/creators/[id]/digest/test POST", postHandler);
