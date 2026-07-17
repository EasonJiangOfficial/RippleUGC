/**
 * POST   /api/brand/integrations/wise — save + test Wise API token
 * DELETE /api/brand/integrations/wise — soft-disconnect (retains history)
 *
 * Only OWNER role can modify. Tokens are AES-256-GCM encrypted before
 * being persisted, and decrypted values are never logged or returned.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { wiseTestConnection } from "@/lib/payout/wise-client";
import { blockIfCommunityOrg } from "@/lib/community";

const wiseSaveSchema = z.object({
  apiToken: z.string().trim().min(1, "API token is required"),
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

  const parsed = wiseSaveSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request" },
      { status: 400 },
    );
  }

  const { apiToken, live } = parsed.data;

  const testResult = await wiseTestConnection(apiToken, live);
  if (!testResult.ok) {
    await prisma.paymentIntegration.upsert({
      where: {
        brandId_provider: { brandId: brandId!, provider: "WISE" },
      },
      update: {
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: testResult.error.slice(0, 500),
      },
      create: {
        brandId: brandId!,
        provider: "WISE",
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: testResult.error.slice(0, 500),
        wiseLive: live,
      },
    });
    return NextResponse.json({ error: testResult.error }, { status: 400 });
  }

  const encryptedToken = encrypt(apiToken);
  const now = new Date();

  await prisma.paymentIntegration.upsert({
    where: {
      brandId_provider: { brandId: brandId!, provider: "WISE" },
    },
    update: {
      status: "CONNECTED",
      wiseApiToken: encryptedToken,
      wiseProfileId: testResult.profileId,
      wiseLive: live,
      connectedAt: now,
      lastTestedAt: now,
      lastError: null,
    },
    create: {
      brandId: brandId!,
      provider: "WISE",
      status: "CONNECTED",
      wiseApiToken: encryptedToken,
      wiseProfileId: testResult.profileId,
      wiseLive: live,
      connectedAt: now,
      lastTestedAt: now,
    },
  });

  return NextResponse.json({
    ok: true,
    profileId: testResult.profileId,
    profileName: testResult.profileName,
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
  // API token. Wise webhook signatures are actually verified against Wise's
  // public key (not the brand's token), so strictly speaking Wise doesn't
  // need this — but we keep the same retention policy as PayPal for
  // consistency, and so that any future Wise API calls that need to
  // reconcile a late webhook (e.g. fetch transfer status) can still auth.
  //
  // TODO(admin-job): add a scheduled job that purges these credentials after
  // ~90 days of continuous DISCONNECTED status.
  await prisma.paymentIntegration.updateMany({
    where: { brandId: brandId!, provider: "WISE" },
    data: {
      status: "DISCONNECTED",
      // wiseApiToken / wiseProfileId intentionally preserved.
      // Codex G7(F13): PRESERVE wiseLive — a transfer created while CONNECTED must
      // be polled against the SAME environment (live vs sandbox) during read-only
      // reconciliation after a soft-disconnect. Reconnect (POST) sets wiseLive
      // explicitly from the re-test, so it is never left stale on reconnect.
      connectedAt: null,
      lastError: null,
    },
  });

  return NextResponse.json({ ok: true });
}
