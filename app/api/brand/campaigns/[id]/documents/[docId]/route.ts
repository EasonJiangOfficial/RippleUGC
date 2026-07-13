/**
 * DELETE /api/brand/campaigns/[id]/documents/[docId] — delete a campaign document
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { deleteStorageObject } from "@/lib/storage";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

type Params = { params: Promise<{ id: string; docId: string }> };

async function deleteHandler(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id, docId } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, brandId: userId! },
    select: { id: true },
  });

  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const document = await prisma.campaignDocument.findFirst({
    where: { id: docId, campaignId: id },
    select: { id: true, storagePath: true },
  });

  if (!document) {
    return NextResponse.json({ error: "Document not found" }, { status: 404 });
  }

  await deleteStorageObject(document.storagePath);
  await prisma.campaignDocument.delete({ where: { id: docId } });

  return NextResponse.json({ success: true });
}

export const DELETE = withJsonErrorBoundary("brand/campaigns/[id]/documents/[docId] DELETE", deleteHandler);
