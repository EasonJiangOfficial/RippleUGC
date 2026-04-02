/**
 * POST /api/user/avatar
 * Body: { contentType: "image/jpeg" | "image/png" | "image/webp" }
 * Returns a signed Supabase Storage upload URL and the final image URL.
 *
 * DELETE /api/user/avatar
 * Removes the user's profile picture.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { createSignedUploadUrl, createSignedDownloadUrl, deleteStorageObject } from "@/lib/storage";

const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp"];

const schema = z.object({
  contentType: z.string().refine((t) => ALLOWED_TYPES.includes(t), {
    message: "Only JPEG, PNG, and WebP images are allowed",
  }),
});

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

  const uploadUrl = await createSignedUploadUrl(storagePath);

  // Store the storage path as the image reference — served via GET /api/user/avatar
  const imageUrl = `/api/user/avatar?v=${Date.now()}`;

  // Save the storage path to the user record
  await prisma.user.update({
    where: { id: userId! },
    data: { image: storagePath },
  });

  return NextResponse.json({ uploadUrl, imageUrl });
}

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { image: true },
  });

  if (!user?.image) {
    return NextResponse.json({ error: "No avatar" }, { status: 404 });
  }

  // image field stores the storage path — generate a signed download URL and redirect
  const signedUrl = await createSignedDownloadUrl(user.image);
  return NextResponse.redirect(signedUrl);
}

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
