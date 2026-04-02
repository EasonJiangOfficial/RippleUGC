/**
 * DELETE /api/campaigns/[id]/accounts/[accountId]
 * Removes an account from a campaign (sets campaignId to null).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

type Params = { params: Promise<{ id: string; accountId: string }> };

export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: campaignId, accountId } = await params;

  const account = await prisma.connectedAccount.findFirst({
    where: { id: accountId, userId: userId!, campaignId },
  });
  if (!account) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  await prisma.connectedAccount.update({
    where: { id: accountId },
    data: { campaignId: null },
  });

  return NextResponse.json({ success: true });
}
