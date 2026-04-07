/**
 * POST   /api/user/avatar — get S3 presigned upload URL + save path to DB
 * GET    /api/user/avatar — serve avatar (redirect to signed S3 URL or external URL)
 * DELETE /api/user/avatar — remove avatar
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedUploadUrl, createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

const schema = z.object({
  contentType: z.string().transform((t) => {
    const lower = (t || "").toLowerCase();
    if (lower === "image/jpg" || !lower || lower === "application/octet-stream") return "image/jpeg";
    if (lower.includes("heic") || lower.includes("heif")) return "image/jpeg";
    return lower;
  }).refine((t) => ["image/jpeg", "image/png", "image/webp"].includes(t), {
    message: "Only JPEG, PNG, and WebP images are allowed",
  }),
});

export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Invalid JSON" }, { status: 400 }); }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const ext = parsed.data.contentType === "image/jpeg" ? "jpg" : parsed.data.contentType.split("/")[1];
  const storagePath = `avatars/${userId!}/profile.${ext}`;

  const uploadUrl = await createSignedUploadUrl(storagePath, parsed.data.contentType);
  const imageUrl = `/api/user/avatar?v=${Date.now()}`;

  // Save path to DB now — if upload fails, the old avatar still shows via GET
  await prisma.user.update({
    where: { id: userId! },
    data: { image: storagePath },
  });

  return NextResponse.json({ uploadUrl, imageUrl });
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
