/**
 * GET /api/campaigns/[id]/documents — creator-side read-only access to campaign documents
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { actingUserId: userId, error } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { id: true, brandId: true },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const documents = await prisma.campaignDocument.findMany({
    where: { campaignId: id },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      filename: true,
      mimeType: true,
      sizeBytes: true,
      category: true,
      createdAt: true,
      storagePath: true,
    },
  });

  const docsWithUrls = await Promise.all(
    documents.map(async (doc) => {
      const downloadUrl = await createSignedDownloadUrl(doc.storagePath);
      return {
        id: doc.id,
        filename: doc.filename,
        mimeType: doc.mimeType,
        sizeBytes: Number(doc.sizeBytes),
        category: doc.category,
        createdAt: doc.createdAt,
        downloadUrl,
      };
    })
  );

  return NextResponse.json(docsWithUrls);
}
