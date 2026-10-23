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
import { routeHandler } from "@/lib/api/json-boundary";
import {
  assertUserDeletable,
  deleteUserPreservingFinancials,
  InFlightPayoutError,
  UserNotFoundError,
} from "@/lib/user-delete";

// Shared 409 message for a brand delete refused because money is still moving.
const IN_FLIGHT_PAYOUT_MESSAGE =
  "This brand has in-flight payouts: money is still moving to creators or being collected/held. Settle or cancel those pay cycles before deleting the brand.";

async function postHandler(req: NextRequest) {
  const { error } = await requireAdmin("manage.destructive");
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

export const POST = routeHandler("admin/brands POST", postHandler);

async function deleteHandler(req: NextRequest) {
  const { error } = await requireAdmin("manage.destructive");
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
  // pay-cycle hard-delete inside the helper cascades away the PayoutTransfer /
  // PayCycleFunding rows, so doing it mid-transfer would erase the audit trail
  // of money still moving. assertUserDeletable blocks on an actively-PROCESSING
  // creator payout, or brand funds being collected (PAYMENT_PROCESSING) or
  // held-but-not-yet-disbursed (FUNDS_AVAILABLE); the admin must settle/cancel
  // those first. Run it BEFORE cancelling Stripe so a refusal has no side
  // effects. (The RESTRICT FKs used to block the whole delete accidentally —
  // this is the explicit refusal for the genuinely unsafe case.)
  try {
    await assertUserDeletable(id);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: IN_FLIGHT_PAYOUT_MESSAGE }, { status: 409 });
    }
    throw err;
  }

  // Cancel any active Stripe subscription before deleting (mirrors
  // /api/admin/users) so a removed brand never keeps getting billed.
  await cancelStripeSubscription(id);

  // Delete the brand while PRESERVING its Payment (financial-audit) rows. The
  // previous code hard-DELETED Payment.brandId rows to dodge the RESTRICT FK,
  // which also wiped the payout history of every creator this brand had paid (a
  // Payment carries BOTH brandId and creatorId). deleteUserPreservingFinancials
  // instead snapshots + detaches those payments (every paid creator's payout
  // history survives), hard-deletes only the brand's OWN pay cycles (cascading
  // their entries / funding / payout-transfers / view-snapshots and nulling
  // payCycleId on surviving payments), then deletes the account — all in one
  // transaction. Everything else the brand owns (campaigns via userId,
  // memberships, team seats, funding, integrations, trend alerts, …) cascades.
  try {
    await deleteUserPreservingFinancials(id);
  } catch (err) {
    if (err instanceof InFlightPayoutError) {
      return NextResponse.json({ error: IN_FLIGHT_PAYOUT_MESSAGE }, { status: 409 });
    }
    if (err instanceof UserNotFoundError) {
      return NextResponse.json({ error: "Brand not found." }, { status: 404 });
    }
    throw err;
  }

  return NextResponse.json({ ok: true });
}

export const DELETE = routeHandler("admin/brands DELETE", deleteHandler);
