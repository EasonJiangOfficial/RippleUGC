/**
 * POST   /api/admin/campaigns/[id]/logo — upload a campaign logo (admin)
 * GET    /api/admin/campaigns/[id]/logo — serve it (signed-URL redirect)
 * DELETE /api/admin/campaigns/[id]/logo — remove it
 *
 * Clone of the brand-logo route (app/api/brand/logo) with admin auth and a
 * campaign-scoped storage path. `Campaign.logo` stores the STORAGE PATH (like
 * User.brandLogo); consumers load it through this GET so signed URLs never
 * persist. Plan: docs/plans/admin-campaigns-and-join.md Phase 1.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import {
  uploadBuffer,
  createSignedDownloadUrl,
  deleteStorageObject,
} from "@/lib/storage";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

function normalizeContentType(raw: string): string {
  const lower = (raw || "").toLowerCase();
  if (!lower || lower === "image/jpg" || lower === "application/octet-stream")
    return "image/jpeg";
  if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
  return lower;
}

type Params = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;
  const { id } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    console.error("[CampaignLogo] FormData parse failed:", err);
    return NextResponse.json(
      { error: "Could not read upload. The image may be too large (max 10 MB)." },
      { status: 400 },
    );
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }
  const blob = file as Blob;
  if (blob.size > MAX_SIZE) {
    return NextResponse.json({ error: "Image must be under 10 MB" }, { status: 413 });
  }
  const contentType = normalizeContentType((file as File).type ?? "");
  if (!ALLOWED_TYPES.includes(contentType)) {
    return NextResponse.json(
      { error: "Only JPEG, PNG, and WebP images are allowed" },
      { status: 400 },
    );
  }

  const storagePath = `campaign-logos/${id}/logo.jpg`;
  try {
    const buffer = Buffer.from(await blob.arrayBuffer());
    await uploadBuffer(storagePath, buffer, contentType);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[CampaignLogo] upload failed:", msg, err);
    return NextResponse.json({ error: `Storage upload failed: ${msg}` }, { status: 500 });
  }

  await prisma.campaign.update({
    where: { id },
    data: { logo: storagePath },
  });

  // Propagate the logo to this master's creator replicas — the brand mark is
  // the ONE thing shared with existing members when a master's logo is set
  // (owner 2026-07-02). Replicas store the master's storage path, resolved by
  // the owner-scoped GET /api/campaigns/[id]/logo.
  const master = await prisma.campaign.findUnique({
    where: { id },
    select: { isMaster: true, brandId: true, userId: true, name: true },
  });
  if (
    master &&
    (master.isMaster || (master.brandId !== null && master.userId === master.brandId))
  ) {
    await prisma.campaign.updateMany({
      where: master.brandId
        ? {
            brandId: master.brandId,
            NOT: { userId: master.brandId },
            OR: [
              { masterCampaignId: id },
              { masterCampaignId: null, name: master.name },
            ],
          }
        : { masterCampaignId: id },
      data: { logo: storagePath },
    });
  }

  // Cache-busting display URL for the admin UI.
  return NextResponse.json({
    imageUrl: `/api/admin/campaigns/${id}/logo?v=${Date.now()}`,
  });
}

export async function GET(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;
  const { id } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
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
    console.error("[CampaignLogo] sign failed:", err);
    return NextResponse.json({ error: "Could not load logo" }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const auth = await requireAdmin("page:campaigns");
  if (auth.error) return auth.error;
  const { id } = await params;

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    select: { logo: true },
  });
  if (!campaign) {
    return NextResponse.json({ error: "UGC Deal not found" }, { status: 404 });
  }
  if (campaign.logo && !campaign.logo.startsWith("http")) {
    await deleteStorageObject(campaign.logo).catch(() => {
      /* best-effort — the DB pointer is the source of truth */
    });
  }
  await prisma.campaign.update({ where: { id }, data: { logo: null } });
  return NextResponse.json({ ok: true });
}
