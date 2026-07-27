/**
 * GET /api/campaigns/[id]/documents — creator-side read-only access to campaign documents
 */
import { NextRequest, NextResponse } from "next/server";
import { resolveActingUserId } from "@/lib/community";
import { sessionControlsCampaign } from "@/lib/community/session-scope";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const {
    actingUserId: userId,
    scopeOrgId,
    impersonating,
    error,
  } = await resolveActingUserId();
  if (error) return error;

  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    // userId/masterCampaignId feed the impersonation tenant guard below
    // (SessionScopeCampaign shape); dropped before the response is built.
    select: { id: true, brandId: true, userId: true, masterCampaignId: true },
  });

  if (!campaign || !campaign.brandId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Impersonation scope (TENANT-BOUND): a leader "viewing as" member M must not
  // read the signed document URLs of a campaign owned by ANOTHER brand M happens
  // to belong to. Admit iff the campaign's owning org === the bound org
  // (`scopeOrgId`). 404 (this route's not-owned style) — never reveal a foreign
  // id exists. No-op when not impersonating → self-access is byte-identical.
  if (impersonating && !(await sessionControlsCampaign(scopeOrgId!, campaign))) {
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
