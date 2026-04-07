/**
 * POST   /api/user/avatar — upload avatar (server-side S3 upload, no CORS issues)
 * GET    /api/user/avatar — serve avatar (redirect to signed S3 URL or external URL)
 * DELETE /api/user/avatar — remove avatar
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

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Step 1: Parse FormData
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (err) {
    console.error("[Avatar] FormData parse failed:", err);
    return NextResponse.json(
      { error: "Could not read upload. The image may be too large (max 4 MB)." },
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
  const storagePath = `avatars/${userId!}/profile.jpg`;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);
    console.log(`[Avatar] Uploading ${buffer.length} bytes as ${contentType} to ${storagePath}`);
    await uploadBuffer(storagePath, buffer, contentType);
    console.log("[Avatar] S3 upload succeeded");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Avatar] S3 upload failed:", msg, err);
    return NextResponse.json({ error: `Storage upload failed: ${msg}` }, { status: 500 });
  }

  // Step 4: Save to DB
  const imageUrl = `/api/user/avatar?v=${Date.now()}`;
  await prisma.user.update({
    where: { id: userId! },
    data: { image: storagePath },
  });

  return NextResponse.json({ imageUrl });
}

export async function GET(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { image: true },
  });

  if (!user?.image) {
    return NextResponse.json({ error: "No avatar" }, { status: 404 });
  }

  // If image is an external URL (e.g., Google profile pic), redirect directly
  if (user.image.startsWith("http://") || user.image.startsWith("https://")) {
    return NextResponse.redirect(user.image);
  }

  // S3 storage path — generate signed download URL
  const signedUrl = await createSignedDownloadUrl(user.image);
  const response = NextResponse.redirect(signedUrl);
  response.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
  return response;
}

export async function DELETE(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { image: true },
  });

  if (user?.image && !user.image.startsWith("http")) {
    try {
      await deleteStorageObject(user.image);
    } catch {
      // Storage delete may fail if object doesn't exist
    }
  }

  await prisma.user.update({
    where: { id: userId! },
    data: { image: null },
  });

  return NextResponse.json({ success: true });
}
