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
import { wiseResolveProfileSelection } from "@/lib/payout/wise-client";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { blockIfCommunityOrg } from "@/lib/community";

const wiseSaveSchema = z.object({
  apiToken: z.string().trim().min(1, "API token is required"),
  live: z.boolean().optional().default(false),
  // Explicit profile selection (G13). Optional on the first POST — when the
  // token exposes multiple business profiles the route replies 409 with the
  // candidate list and the client re-POSTs with the chosen id.
  wiseProfileId: z.number().int().optional(),
});

/**
 * Maps a thrown launch-gate block to a 403 with the machine-readable reason.
 * Re-throws anything else. The gate is fail-closed: WISE is allowed only for an
 * allowlisted brand, so a gated-off brand returns here BEFORE any decrypt or
 * Wise provider call (zero provider work on a blocked call).
 */
function launchBlockedResponse(err: unknown): NextResponse | null {
  if (err instanceof PayoutLaunchBlockedError) {
    return NextResponse.json(
      { error: err.message, reason: err.reason },
      { status: 403 },
    );
  }
  return null;
}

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

  // Server-side rollout gate (spec 3.1). Fail-closed BEFORE any credential
  // decrypt or Wise provider call — a gated-off brand does zero provider work.
  try {
    await assertPayoutLaunchAllowed(brandId!, "WISE");
  } catch (err) {
    const blocked = launchBlockedResponse(err);
    if (blocked) return blocked;
    throw err;
  }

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

  const { apiToken, live, wiseProfileId } = parsed.data;

  // Environment isolation (spec 6.4, config surface): a LIVE deployment must not
  // store sandbox payout credentials — reject `live:false` here before any
  // provider call so real obligations can never be wired to a sandbox account.
  if (process.env.PAYMENT_MODE === "live" && !live) {
    return NextResponse.json(
      {
        error:
          "This is a live deployment — connect live Wise credentials (sandbox mode is not allowed here).",
      },
      { status: 400 },
    );
  }

  const resolution = await wiseResolveProfileSelection(
    apiToken,
    live,
    wiseProfileId,
  );

  if (!resolution.ok) {
    // Multiple business profiles (or an unmatched id): NOT an error — the client
    // must present the candidate list and re-POST with an explicit wiseProfileId.
    // Persist nothing (no ERROR row) so a pending selection never flips status.
    if (resolution.needsSelection) {
      return NextResponse.json(
        {
          error: resolution.error,
          needsProfileSelection: true,
          profiles: resolution.profiles,
        },
        { status: 409 },
      );
    }

    // Genuine failure: bad/unreachable token, no profiles, or PERSONAL-only.
    await prisma.paymentIntegration.upsert({
      where: {
        brandId_provider: { brandId: brandId!, provider: "WISE" },
      },
      update: {
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: resolution.error.slice(0, 500),
      },
      create: {
        brandId: brandId!,
        provider: "WISE",
        status: "ERROR",
        lastTestedAt: new Date(),
        lastError: resolution.error.slice(0, 500),
        wiseLive: live,
      },
    });
    return NextResponse.json({ error: resolution.error }, { status: 400 });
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
      // Persist the EXPLICITLY selected profile (id + display name + type) so
      // every subsequent balance/quote/transfer call binds to the same account.
      wiseProfileId: resolution.profileId,
      wiseProfileName: resolution.profileName,
      wiseProfileType: resolution.profileType,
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
      wiseProfileId: resolution.profileId,
      wiseProfileName: resolution.profileName,
      wiseProfileType: resolution.profileType,
      wiseLive: live,
      connectedAt: now,
      lastTestedAt: now,
    },
  });

  return NextResponse.json({
    ok: true,
    profileId: resolution.profileId,
    profileName: resolution.profileName,
    profileType: resolution.profileType,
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

  // Server-side rollout gate (spec 3.1) — connect AND disconnect are gated so a
  // gated-off brand cannot mutate Wise config at all. Fail-closed, zero writes.
  try {
    await assertPayoutLaunchAllowed(brandId!, "WISE");
  } catch (err) {
    const blocked = launchBlockedResponse(err);
    if (blocked) return blocked;
    throw err;
  }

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
