/**
 * POST   /api/brand/logo — upload brand logo (server-side S3 upload)
 * GET    /api/brand/logo — serve brand logo (redirect to signed S3 URL)
 * DELETE /api/brand/logo — remove brand logo
 *
 * Restricted to users with role === "BRAND".
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { uploadBuffer, createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIZE = 10 * 1024 * 1024; // 10 MB

function normalizeContentType(raw: string): string {
  const lower = (raw || "").toLowerCase();
  if (!lower || lower === "image/jpg" || lower === "application/octet-stream") return "image/jpeg";
  if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
  return lower;
}

async function requireBrand(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true, brandLogo: true },
  });
  if (!user) {
    return {
      user: null,
      error: NextResponse.json({ error: "User not found" }, { status: 404 }),
    };
  }
  if (user.role !== "BRAND") {
    return {
      user: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }
  return { user, error: null };
}

export async function POST(req: NextRequest) {
  const { userId, error: authError } = await requireSession();
  if (authError) return authError;

  const { error: roleError } = await requireBrand(userId!);
  if (roleError) return roleError;

  // Step 1: Parse FormData
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    console.error("[BrandLogo] FormData parse failed:", err);
    return NextResponse.json(
      { error: "Could not read upload. The image may be too large (max 10 MB)." },
      { status: 400 },
    );
  }

  // Step 2: Extract file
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

  // Step 3: Upload to S3
  const storagePath = `brand-logos/${userId!}/logo.jpg`;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    console.log(`[BrandLogo] Uploading ${buffer.length} bytes as ${contentType} to ${storagePath}`);
    await uploadBuffer(storagePath, buffer, contentType);
    console.log("[BrandLogo] S3 upload succeeded");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[BrandLogo] S3 upload failed:", msg, err);
    return NextResponse.json({ error: `Storage upload failed: ${msg}` }, { status: 500 });
  }

  // Step 4: Save to DB
  const imageUrl = `/api/brand/logo?v=${Date.now()}`;
  await prisma.user.update({
    where: { id: userId! },
    data: { brandLogo: storagePath },
  });

  return NextResponse.json({ imageUrl });
}

export async function GET(_req: NextRequest) {
  const { userId, error: authError } = await requireSession();
  if (authError) return authError;

  const { user, error: roleError } = await requireBrand(userId!);
  if (roleError) return roleError;

  if (!user?.brandLogo) {
    return NextResponse.json({ error: "No brand logo" }, { status: 404 });
  }

  // If brandLogo is an external URL, redirect directly
  if (user.brandLogo.startsWith("http://") || user.brandLogo.startsWith("https://")) {
    return NextResponse.redirect(user.brandLogo);
  }

  // S3 storage path — generate signed download URL
  const signedUrl = await createSignedDownloadUrl(user.brandLogo);
  const response = NextResponse.redirect(signedUrl);
  response.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
  return response;
}

export async function DELETE(_req: NextRequest) {
  const { userId, error: authError } = await requireSession();
  if (authError) return authError;

  const { user, error: roleError } = await requireBrand(userId!);
  if (roleError) return roleError;

  if (user?.brandLogo && !user.brandLogo.startsWith("http")) {
    try {
      await deleteStorageObject(user.brandLogo);
    } catch {
      // Storage delete may fail if object doesn't exist
    }
  }

  await prisma.user.update({
    where: { id: userId! },
    data: { brandLogo: null },
  });

  return NextResponse.json({ success: true });
}
