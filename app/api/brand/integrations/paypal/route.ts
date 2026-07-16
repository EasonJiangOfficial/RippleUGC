/**
 * POST   /api/brand/integrations/paypal — save + test PayPal credentials
 * DELETE /api/brand/integrations/paypal — soft-disconnect (retains history)
 *
 * Only OWNER role can modify. Credentials are AES-256-GCM encrypted before
 * being persisted, and decrypted values are never logged or returned.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { paypalTestConnection } from "@/lib/payout/paypal-client";
import { blockIfCommunityOrg } from "@/lib/community";

const paypalSaveSchema = z.object({
  clientId: z.string().trim().min(1, "Client ID is required"),
  clientSecret: z.string().trim().min(1, "Client Secret is required"),
  live: z.boolean().optional().default(false),
});

export async function POST(req: NextRequest) {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can manage payment integrations" },
      { status: 403 },
    );
  }

  // Codex G13(d): saving/removing payout credentials is a money-config mutation —
  // an admin acting-AS a brand must not change it (mirrors payout-method).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payment integrations.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = paypalSaveSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  const { clientId, clientSecret, live } = parsed.data;

  // Verify credentials before persisting anything.
  const testResult = await paypalTestConnection(clientId, clientSecret, live);
  if (!testResult.ok) {
    // Record the failure so the UI can surface it.
    await prisma.paymentIntegration.upsert({
      where: {
        brandId_provider: { brandId: brandId!, provider: "PAYPAL" },
      },
      update: {
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: testResult.error.slice(0, 500),
      },
      create: {
        brandId: brandId!,
        provider: "PAYPAL",
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: testResult.error.slice(0, 500),
        paypalLive: live,
      },
    });
    return NextResponse.json({ error: testResult.error }, { status: 400 });
  }

  const encryptedClientId = encrypt(clientId);
  const encryptedSecret = encrypt(clientSecret);
  const now = new Date();

  await prisma.paymentIntegration.upsert({
    where: {
      brandId_provider: { brandId: brandId!, provider: "PAYPAL" },
    },
    update: {
      status: "CONNECTED",
      paypalClientId: encryptedClientId,
      paypalClientSecret: encryptedSecret,
      paypalLive: live,
      connectedAt: now,
      lastTestedAt: now,
      lastError: null,
    },
    create: {
      brandId: brandId!,
      provider: "PAYPAL",
      status: "CONNECTED",
      paypalClientId: encryptedClientId,
      paypalClientSecret: encryptedSecret,
      paypalLive: live,
      connectedAt: now,
      lastTestedAt: now,
    },
  });

  return NextResponse.json({
    ok: true,
    accountEmail: testResult.accountEmail,
  });
}

export async function DELETE() {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can manage payment integrations" },
      { status: 403 },
    );
  }

  // Codex G13(d): saving/removing payout credentials is a money-config mutation —
  // an admin acting-AS a brand must not change it (mirrors payout-method).
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payment integrations.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  // Soft-disconnect: flip status to DISCONNECTED but RETAIN the encrypted
  // credentials so we can still verify delayed PayPal webhook signatures for
  // payouts sent before the disconnect. PayPal may deliver events hours or
  // days after the payout fires (especially for UNCLAIMED → CLAIMED/REFUNDED
  // transitions), and signature verification hits PayPal's
  // /v1/notifications/verify-webhook-signature endpoint which requires an
  // access token minted from a valid client_id/client_secret pair. If we
  // nulled these out eagerly, a legitimate webhook would be rejected and
  // the payment would stay stuck on SENT forever.
  //
  // TODO(admin-job): add a scheduled job that purges these credentials after
  // ~90 days of continuous DISCONNECTED status (well beyond any reasonable
  // webhook-retry window) to minimise the credential-retention surface area.
  // Also reset connectedAt so the UI reflects the disconnect.
  await prisma.paymentIntegration.updateMany({
    where: { brandId: brandId!, provider: "PAYPAL" },
    data: {
      status: "DISCONNECTED",
      // paypalClientId / paypalClientSecret intentionally preserved.
      paypalLive: false,
      connectedAt: null,
      lastError: null,
    },
  });

  return NextResponse.json({ ok: true });
}
