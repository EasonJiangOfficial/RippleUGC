/**
 * POST /api/admin/brands — create a new brand account (admin only)
 * DELETE /api/admin/brands — delete a brand by id (admin only)
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { cancelStripeSubscription } from "@/lib/plan";
import bcrypt from "bcryptjs";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function postHandler(req: NextRequest) {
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

export const POST = withJsonErrorBoundary("admin/brands POST", postHandler);

async function deleteHandler(req: NextRequest) {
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

  // MONEY-SAFETY: refuse to hard-delete a brand while money is IN FLIGHT. The
  // delete below cascades away the PayoutTransfer / PayCycleFunding rows, so
  // doing it mid-transfer would erase the audit trail of money still moving.
  // Block on an actively-PROCESSING creator payout, or brand funds that are
  // being collected (PAYMENT_PROCESSING) or held-but-not-yet-disbursed
  // (FUNDS_AVAILABLE); the admin must settle/cancel those first. (The RESTRICT
  // FKs used to block the whole delete accidentally — this replaces that with an
  // explicit, clear refusal only for the genuinely unsafe case, instead of a
  // P2003 crash or a silent audit-trail wipe.)
  const [inflightTransfers, inflightFunding] = await Promise.all([
    prisma.payoutTransfer.count({
      where: { payCycle: { brandId: id }, transferStatus: "PROCESSING" },
    }),
    prisma.payCycleFunding.count({
      where: {
        brandId: id,
        status: { in: ["PAYMENT_PROCESSING", "FUNDS_AVAILABLE"] },
      },
    }),
  ]);
  if (inflightTransfers > 0 || inflightFunding > 0) {
    return NextResponse.json(
      {
        error:
          "This brand has in-flight payouts — money is still moving to creators or being collected/held. Settle or cancel those pay cycles before deleting the brand.",
      },
      { status: 409 },
    );
  }

  // Cancel any active Stripe subscription before deleting (mirrors
  // /api/admin/users) so a removed brand never keeps getting billed.
  await cancelStripeSubscription(id);

  // A brand owns two kinds of rows whose foreign keys are NOT declared
  // onDelete: Cascade — Payment.brandId ("BrandPayments") and PayCycle.brandId
  // ("BrandPayCycles"). Postgres therefore RESTRICTs the parent delete, so a
  // plain prisma.user.delete() throws a foreign-key violation (P2003) for any
  // brand that has ever recorded a payment or run a pay cycle — which is why
  // the admin "Delete brand" button silently failed. Remove the brand-owned
  // pay ledger first, then delete the account, all inside one transaction so a
  // failure can never leave the brand half-deleted.
  //
  // Scope is strictly the brand's OWN rows (brandId = this org): deleting its
  // PayCycles cascades their entries / funding / payout-transfers / view-
  // snapshots and nulls payCycleId on any surviving payments; deleting its
  // Payments cascades their PaymentTransaction. Everything else the brand owns
  // (campaigns via userId, memberships, team seats, funding, integrations,
  // trend alerts, …) already cascades. Creators' OWN accounts and their pay
  // rows (creatorId) are never touched — only the ledger the brand owns.
  await prisma.$transaction(async (tx) => {
    await tx.payment.deleteMany({ where: { brandId: id } });
    await tx.payCycle.deleteMany({ where: { brandId: id } });
    await tx.user.delete({ where: { id } });
  });

  return NextResponse.json({ ok: true });
}

export const DELETE = withJsonErrorBoundary("admin/brands DELETE", deleteHandler);
