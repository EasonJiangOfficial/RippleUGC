import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

async function getBrandId(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });

  if (user?.role === "BRAND") return userId;

  const membership = await prisma.brandTeamMember.findFirst({
    where: { userId },
    select: { brandId: true },
  });

  return membership?.brandId ?? null;
}

async function isOwner(brandId: string, userId: string): Promise<boolean> {
  const brand = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true },
  });

  if (brand?.id === userId) return true;

  const member = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId, userId } },
    select: { role: true },
  });

  return member?.role === "OWNER";
}

const patchSchema = z.object({
  role: z.enum(["OWNER", "MANAGER"]),
});

/**
 * PATCH /api/brand/team/[id] — change a member's role
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: memberId } = await params;

  const brandId = await getBrandId(userId!);
  if (!brandId) {
    return NextResponse.json(
      { error: "Not a brand account" },
      { status: 403 },
    );
  }

  const ownerCheck = await isOwner(brandId, userId!);
  if (!ownerCheck) {
    return NextResponse.json(
      { error: "Only the owner can change roles" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const member = await prisma.brandTeamMember.findUnique({
    where: { id: memberId },
    select: { brandId: true, userId: true },
  });

  if (!member || member.brandId !== brandId) {
    return NextResponse.json(
      { error: "Team member not found" },
      { status: 404 },
    );
  }

  const { role } = parsed.data;

  if (role === "OWNER") {
    // Transfer ownership: demote current owner (if they have a BrandTeamMember record)
    const currentOwnerMember = await prisma.brandTeamMember.findFirst({
      where: { brandId, role: "OWNER" },
    });

    if (currentOwnerMember) {
      await prisma.brandTeamMember.update({
        where: { id: currentOwnerMember.id },
        data: { role: "MANAGER" },
      });
    }
  }

  const updated = await prisma.brandTeamMember.update({
    where: { id: memberId },
    data: { role },
    include: {
      user: { select: { id: true, name: true, email: true, image: true } },
    },
  });

  return NextResponse.json({
    id: updated.id,
    userId: updated.userId,
    name: updated.user.name,
    email: updated.user.email,
    image: updated.user.image,
    role: updated.role,
  });
}

/**
 * DELETE /api/brand/team/[id] — remove a team member
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id: memberId } = await params;

  const brandId = await getBrandId(userId!);
  if (!brandId) {
    return NextResponse.json(
      { error: "Not a brand account" },
      { status: 403 },
    );
  }

  const ownerCheck = await isOwner(brandId, userId!);
  if (!ownerCheck) {
    return NextResponse.json(
      { error: "Only the owner can remove team members" },
      { status: 403 },
    );
  }

  const member = await prisma.brandTeamMember.findUnique({
    where: { id: memberId },
    select: { brandId: true, userId: true },
  });

  if (!member || member.brandId !== brandId) {
    return NextResponse.json(
      { error: "Team member not found" },
      { status: 404 },
    );
  }

  if (member.userId === userId) {
    return NextResponse.json(
      { error: "You cannot remove yourself" },
      { status: 400 },
    );
  }

  await prisma.brandTeamMember.delete({ where: { id: memberId } });

  return NextResponse.json({ success: true });
}
