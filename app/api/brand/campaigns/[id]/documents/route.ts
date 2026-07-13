/**
 * GET  /api/brand/campaigns/[id]/documents — list documents for a brand campaign
 * POST /api/brand/campaigns/[id]/documents — upload a document to a brand campaign
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedDownloadUrl, uploadBuffer } from "@/lib/storage";
import { createId } from "@paralleldrive/cuid2";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

const MAX_FILE_SIZE = 524288000; // 500MB

const VALID_CATEGORIES = new Set([
  "GENERAL",
  "BRAND_GUIDELINES",
  "VIDEO_GUIDELINES",
  "WARMUP",
  "CONTACT",
]);

type Params = { params: Promise<{ id: string }> };

async function verifyBrandOwnsCampaign(userId: string, campaignId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, brandId: userId },
    select: { id: true },
  });
  return campaign;
}

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyBrandOwnsCampaign(userId!, id);
  if (!campaign) {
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

async function postHandler(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;

  const campaign = await verifyBrandOwnsCampaign(userId!, id);
  if (!campaign) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const formData = await req.formData();
  const file = formData.get("file");
  const category = formData.get("category") as string | null;

  if (!file || !(file instanceof Blob)) {
    return NextResponse.json({ error: "File is required" }, { status: 400 });
  }

  if (file.size > MAX_FILE_SIZE) {
    return NextResponse.json(
      { error: "File exceeds 500MB limit" },
      { status: 400 }
    );
  }

  const mimeType = file.type;
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return NextResponse.json(
      { error: `File type "${mimeType}" is not allowed` },
      { status: 400 }
    );
  }

  const docCategory = category && VALID_CATEGORIES.has(category)
    ? category
    : "GENERAL";

  const filename = file instanceof File ? file.name : "upload";
  const documentId = createId();
  const storagePath = `campaign-documents/${id}/${documentId}/${filename}`;

  const buffer = Buffer.from(await file.arrayBuffer());
  await uploadBuffer(storagePath, buffer, mimeType);

  const document = await prisma.campaignDocument.create({
    data: {
      id: documentId,
      campaignId: id,
      uploadedBy: userId!,
      filename,
      storagePath,
      mimeType,
      sizeBytes: BigInt(file.size),
      category: docCategory,
    },
  });

  const downloadUrl = await createSignedDownloadUrl(storagePath);

  return NextResponse.json(
    {
      id: document.id,
      filename: document.filename,
      mimeType: document.mimeType,
      sizeBytes: Number(document.sizeBytes),
      category: document.category,
      createdAt: document.createdAt,
      downloadUrl,
    },
    { status: 201 }
  );
}

export const POST = withJsonErrorBoundary("brand/campaigns/[id]/documents POST", postHandler);
