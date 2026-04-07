/**
 * POST   /api/user/avatar — get S3 presigned upload URL
 * PATCH  /api/user/avatar — confirm upload completed (saves path to DB)
 * GET    /api/user/avatar — serve avatar (redirect to signed S3 URL)
 * DELETE /api/user/avatar — remove avatar
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedUploadUrl, createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/jpg"];

const schema = z.object({
  contentType: z.string().transform((t) => {
    // Normalize common variants
    if (t === "image/jpg") return "image/jpeg";
    if (!t || t === "application/octet-stream") return "image/jpeg";
    return t;
  }).refine((t) => ALLOWED_TYPES.includes(t), {
    message: "Only JPEG, PNG, and WebP images are allowed",
  }),
});

// POST — generate presigned upload URL (does NOT save to DB yet)
export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const ext = parsed.data.contentType.split("/")[1] === "jpeg" ? "jpg" : parsed.data.contentType.split("/")[1];
  const storagePath = `avatars/${userId!}/profile.${ext}`;

  const uploadUrl = await createSignedUploadUrl(storagePath, parsed.data.contentType);
  const imageUrl = `/api/user/avatar?v=${Date.now()}`;

  return NextResponse.json({ uploadUrl, imageUrl, storagePath });
}

// PATCH — confirm upload completed, save path to DB
export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const body = await req.json();
  const storagePath = body?.storagePath;
  if (!storagePath || typeof storagePath !== "string" || !storagePath.startsWith("avatars/")) {
    return NextResponse.json({ error: "Invalid storage path" }, { status: 400 });
  }

  await prisma.user.update({
    where: { id: userId! },
    data: { image: storagePath },
  });

  return NextResponse.json({ success: true });
}

// GET — serve avatar via redirect to signed S3 URL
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

  const signedUrl = await createSignedDownloadUrl(user.image);
  const response = NextResponse.redirect(signedUrl);
  response.headers.set("Cache-Control", "no-cache, no-store, must-revalidate");
  return response;
}

// DELETE — remove avatar
export async function DELETE(_req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { image: true },
  });

  if (user?.image) {
    try {
      await deleteStorageObject(user.image);
    } catch {
      // Storage delete may fail if object doesn't exist — that's fine
    }
  }

  await prisma.user.update({
    where: { id: userId! },
    data: { image: null },
  });

  return NextResponse.json({ success: true });
}
