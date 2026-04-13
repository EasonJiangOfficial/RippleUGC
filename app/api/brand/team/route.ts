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

/**
 * GET /api/brand/team — list team members for the brand
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const brandId = await getBrandId(userId!);
  if (!brandId) {
    return NextResponse.json(
      { error: "Not a brand account or team member" },
      { status: 403 },
    );
  }

  const brandOwner = await prisma.user.findUnique({
    where: { id: brandId },
    select: { id: true, name: true, email: true, image: true },
  });

  const members = await prisma.brandTeamMember.findMany({
    where: { brandId },
    include: {
      user: { select: { id: true, name: true, email: true, image: true } },
    },
    orderBy: { invitedAt: "asc" },
  });

  const team = [
    ...(brandOwner
      ? [
          {
            id: brandOwner.id,
            name: brandOwner.name,
            email: brandOwner.email,
            image: brandOwner.image,
            role: "OWNER" as const,
            isOwner: true,
          },
        ]
      : []),
    ...members.map((m) => ({
      id: m.id,
      userId: m.userId,
      name: m.user.name,
      email: m.user.email,
      image: m.user.image,
      role: m.role,
      isOwner: false,
    })),
  ];

  return NextResponse.json({ team, brandId });
}

const inviteSchema = z.object({
  email: z.string().email(),
  role: z.enum(["MANAGER"]).optional().default("MANAGER"),
});

/**
 * POST /api/brand/team — invite a team member
 */
export async function POST(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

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
      { error: "Only the owner can invite team members" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = inviteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  const { email, role } = parsed.data;

  const invitee = await prisma.user.findUnique({
    where: { email },
    select: { id: true },
  });

  if (!invitee) {
    return NextResponse.json(
      { error: "User not found — they must create an account first" },
      { status: 404 },
    );
  }

  if (invitee.id === userId) {
    return NextResponse.json(
      { error: "You cannot invite yourself" },
      { status: 400 },
    );
  }

  if (invitee.id === brandId) {
    return NextResponse.json(
      { error: "The brand owner is already on the team" },
      { status: 400 },
    );
  }

  const existing = await prisma.brandTeamMember.findUnique({
    where: { brandId_userId: { brandId, userId: invitee.id } },
  });

  if (existing) {
    return NextResponse.json(
      { error: "This user is already on the team" },
      { status: 409 },
    );
  }

  const member = await prisma.brandTeamMember.create({
    data: { brandId, userId: invitee.id, role },
    include: {
      user: { select: { id: true, name: true, email: true, image: true } },
    },
  });

  return NextResponse.json({
    id: member.id,
    userId: member.userId,
    name: member.user.name,
    email: member.user.email,
    image: member.user.image,
    role: member.role,
  });
}
