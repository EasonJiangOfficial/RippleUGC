/**
 * GET    /api/campaigns/[id]/logo — serve a campaign's logo (owner-scoped).
 * POST   /api/campaigns/[id]/logo — upload a custom campaign image (self-serve only).
 * DELETE /api/campaigns/[id]/logo — remove it, falling back to the campaign color.
 *
 * Signs the stored storage path and redirects. Scoped to the requesting
 * creator's own campaigns. A grouped replica stores the MASTER's storage
 * path (logo propagation), so this resolves the shared master logo for
 * every member.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { createSignedDownloadUrl, uploadBuffer, deleteStorageObject } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const campaign = await prisma.campaign.findFirst({
    where: { id, userId: userId! },
    select: { logo: true },
  });
  if (!campaign?.logo) {
    return NextResponse.json({ error: "No UGC deal logo" }, { status: 404 });
  }
  if (campaign.logo.startsWith("http://") || campaign.logo.startsWith("https://")) {
    return NextResponse.redirect(campaign.logo);
  }
  try {
    const signed = await createSignedDownloadUrl(campaign.logo);
    return NextResponse.redirect(signed);
  } catch (err) {
    console.error("[CampaignLogo owner] sign failed:", err);
    return NextResponse.json({ error: "Could not load logo" }, { status: 500 });
  }
}

/**
 * Limits for the creator-set campaign image. Mirrors POST /api/brand/logo —
 * same server-side multipart upload, same three formats. 5 MB (vs the brand
 * logo's 10) because this mark renders at 36-40px: anything larger is bytes
 * nobody sees, and the buffer round-trips through the route handler.
 */
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIZE = 5 * 1024 * 1024; // 5 MB

function normalizeContentType(raw: string): string {
  const lower = (raw || "").toLowerCase();
  if (!lower || lower === "image/jpg" || lower === "application/octet-stream") return "image/jpeg";
  if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
  return lower;
}

/**
 * Load the campaign for a WRITE. Self-serve campaigns only: a replica (brand
 * campaign or community program) stores the MASTER's storage path, so letting a
 * joiner overwrite it would re-brand the program for every other member. Those
 * rows render the owning org's logo in the header and expose no upload control.
 */
async function requireSelfServeCampaign(id: string, userId: string) {
  const campaign = await prisma.campaign.findFirst({
    where: { id, userId },
    select: { id: true, logo: true, brandId: true, masterCampaignId: true },
  });
  if (!campaign) {
    return { campaign: null, error: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  if (campaign.brandId || campaign.masterCampaignId) {
    return {
      campaign: null,
      error: NextResponse.json(
        { error: "This UGC deal's image is set by the program that owns it." },
        { status: 403 },
      ),
    };
  }
  return { campaign, error: null };
}

/** POST /api/campaigns/[id]/logo — upload a custom campaign image. */
export async function POST(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const { campaign, error: gateError } = await requireSelfServeCampaign(id, userId!);
  if (gateError) return gateError;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    console.error("[CampaignLogo] FormData parse failed:", err);
    return NextResponse.json(
      { error: "Could not read upload. The image may be too large (max 5 MB)." },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  const blob = file as Blob;
  if (blob.size > MAX_SIZE) {
    return NextResponse.json({ error: "Image must be under 5 MB" }, { status: 413 });
  }
  const contentType = normalizeContentType((file as File).type ?? "");
  if (!ALLOWED_TYPES.includes(contentType)) {
    return NextResponse.json(
      { error: "Only JPEG, PNG, and WebP images are allowed" },
      { status: 415 },
    );
  }

  // Same fixed path per campaign as brand-logos/: a re-upload replaces the
  // object instead of orphaning the old one in the bucket.
  const storagePath = `campaign-logos/${campaign!.id}/logo.jpg`;
  try {
    const buffer = Buffer.from(await blob.arrayBuffer());
    await uploadBuffer(storagePath, buffer, contentType);
  } catch (err) {
    console.error("[CampaignLogo] storage upload failed:", err);
    return NextResponse.json(
      { error: "Storage upload failed. Please try again." },
      { status: 500 },
    );
  }

  await prisma.campaign.update({ where: { id: campaign!.id }, data: { logo: storagePath } });

  // Cache-busted route URL, not a signed URL: GET above re-signs on demand, so
  // the client never holds an expiring link it has to refresh.
  return NextResponse.json({ logoUrl: `/api/campaigns/${campaign!.id}/logo?v=${Date.now()}` });
}

/** DELETE /api/campaigns/[id]/logo — remove the custom image (falls back to the campaign color). */
export async function DELETE(_req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;
  const { id } = await params;

  const { campaign, error: gateError } = await requireSelfServeCampaign(id, userId!);
  if (gateError) return gateError;

  const path = campaign!.logo;
  // Clear the row FIRST: the fallback must happen even if the bucket delete
  // fails, and a stranded object is cheaper than a mark that will not go away.
  await prisma.campaign.update({ where: { id: campaign!.id }, data: { logo: null } });
  if (path && !path.startsWith("http")) {
    try {
      await deleteStorageObject(path);
    } catch (err) {
      console.error("[CampaignLogo] storage delete failed (row already cleared):", err);
    }
  }
  return NextResponse.json({ ok: true });
}
