/**
 * PATCH /api/user/profile
 * Update the current user's name.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const updateSchema = z.object({
  name: z.string().min(1).max(100),
});

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  const user = await prisma.user.update({
    where: { id: userId! },
    data: { name: parsed.data.name },
    select: { id: true, name: true, email: true, plan: true },
  });

  return NextResponse.json(user);
}

/**
 * GET /api/user/profile
 * Return current user's profile info.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      plan: true,
      role: true,
      onboardingCompleted: true,
      createdAt: true,
      _count: {
        select: {
          connectedAccounts: true,
          scheduledPosts: true,
          campaigns: true,
        },
      },
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // For external URLs (Google profile pic), use directly
  // For S3 paths, use the avatar API endpoint which generates signed URLs
  const result = {
    ...user,
    image: user.image
      ? user.image.startsWith("http") ? user.image : `/api/user/avatar?v=${Date.now()}`
      : null,
  };

  return NextResponse.json(result);
}
