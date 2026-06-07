/**
 * POST /api/admin/brands — create a new brand account (admin only)
 * DELETE /api/admin/brands — delete a brand by id (admin only)
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import bcrypt from "bcryptjs";

export async function POST(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const { email, password, brandName, brandWebsite, brandLogo, brandColors, orgType } = body as {
    email?: string;
    password?: string;
    brandName?: string;
    brandWebsite?: string;
    brandLogo?: string;
    brandColors?: { primary: string; secondary: string };
    orgType?: string;
  };

  if (!email || !password || !brandName) {
    return NextResponse.json(
      { error: "Email, password, and brand name are required." },
      { status: 400 },
    );
  }

  if (password.length < 8) {
    return NextResponse.json(
      { error: "Password must be at least 8 characters." },
      { status: 400 },
    );
  }

  // Org sub-type. A COMMUNITY is still role=BRAND but flagged metrics-only via
  // orgType; anything else (including omitted) is a normal BRAND. Reject any
  // value we don't recognise so a typo can't silently create the wrong type.
  if (orgType !== undefined && orgType !== "BRAND" && orgType !== COMMUNITY_ORG_TYPE) {
    return NextResponse.json(
      { error: `orgType must be "BRAND" or "${COMMUNITY_ORG_TYPE}".` },
      { status: 400 },
    );
  }
  const resolvedOrgType = orgType === COMMUNITY_ORG_TYPE ? COMMUNITY_ORG_TYPE : "BRAND";

  // Check if email already exists
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return NextResponse.json(
      { error: "A user with this email already exists." },
      { status: 409 },
    );
  }

  const passwordHash = await bcrypt.hash(password, 12);

  const brand = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name: brandName,
      role: "BRAND",
      orgType: resolvedOrgType,
      brandName,
      brandWebsite: brandWebsite ?? null,
      brandLogo: brandLogo ?? null,
      brandColors: brandColors ?? { primary: "#3B82F6", secondary: "#06B6D4" },
      emailVerified: true, // Admin-created accounts are pre-verified
    },
    select: {
      id: true,
      email: true,
      brandName: true,
      brandWebsite: true,
      brandLogo: true,
      brandColors: true,
      orgType: true,
      createdAt: true,
    },
  });

  return NextResponse.json(brand, { status: 201 });
}

export async function DELETE(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");

  if (!id) {
    return NextResponse.json({ error: "Brand id is required." }, { status: 400 });
  }

  const brand = await prisma.user.findUnique({ where: { id } });
  if (!brand || brand.role !== "BRAND") {
    return NextResponse.json({ error: "Brand not found." }, { status: 404 });
  }

  await prisma.user.delete({ where: { id } });

  return NextResponse.json({ ok: true });
}
