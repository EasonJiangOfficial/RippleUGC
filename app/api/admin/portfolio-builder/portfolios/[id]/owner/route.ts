/**
 * Admin portfolio ↔ account linkage.
 *
 *  PUT    /api/admin/portfolio-builder/portfolios/[id]/owner   — link to a user
 *         body: { email }   (any existing Ripple account; admin override)
 *  DELETE /api/admin/portfolio-builder/portfolios/[id]/owner   — unlink owner
 *
 * Unlike the self-serve claim flow (POST /api/portfolio/[id]/claim), which
 * requires the logged-in user's account email to match the portfolio's email,
 * this admin path links to ANY existing account by email — the whole point is
 * to fix up ownership when the portfolio was created under a different address.
 *
 * Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";

const linkSchema = z.object({
  email: z.string().trim().min(1, "Email is required").email("Enter a valid email"),
});

type OwnerPayload = { id: string; email: string; name: string | null };

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;

  const body = await req.json().catch(() => null);
  const parsed = linkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.errors[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }
  const email = parsed.data.email;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Portfolio not found" }, { status: 404 });
  }

  // Case-insensitive lookup so an admin can paste an email in any casing.
  const user = await prisma.user.findFirst({
    where: { email: { equals: email, mode: "insensitive" } },
    select: { id: true, email: true, name: true },
  });
  if (!user) {
    return NextResponse.json(
      { error: "No Ripple account found with that email." },
      { status: 404 },
    );
  }

  try {
    await prisma.portfolio.update({
      where: { id },
      data: { userId: user.id },
    });
  } catch (err) {
    // Partial unique index Portfolio_userId_listed_unique: a user may own at
    // most one *listed* marketplace portfolio. Linking an already-listed
    // portfolio to an owner who already has one trips P2002 — surface a clean
    // 409 instead of a raw 500.
    if (
      typeof err === "object" &&
      err !== null &&
      (err as { code?: unknown }).code === "P2002"
    ) {
      return NextResponse.json(
        {
          error:
            "That account already has a listed marketplace portfolio. Unlist one first.",
        },
        { status: 409 },
      );
    }
    throw err;
  }

  const owner: OwnerPayload = {
    id: user.id,
    email: user.email,
    name: user.name,
  };
  return NextResponse.json({ owner });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { error } = await requireAdmin("page:portfolio-builder");
  if (error) return error;

  const { id } = await params;

  const portfolio = await prisma.portfolio.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!portfolio || portfolio.status === "DELETED") {
    return NextResponse.json({ error: "Portfolio not found" }, { status: 404 });
  }

  await prisma.portfolio.update({
    where: { id },
    data: { userId: null },
  });

  return NextResponse.json({ owner: null });
}
