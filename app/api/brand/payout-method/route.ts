/**
 * PATCH /api/brand/payout-method
 *
 * Persist the brand's chosen creator-payout RAIL (`User.brandPayoutMethod`):
 *   STRIPE_CONNECT — brand's connected bank auto-debited at close (brand covers fees).
 *   WISE           — automatic batch payout at close from the brand's own Wise balance.
 *
 * Guards (money-config seam):
 *  - requireBrandSession — a brand session; the write targets the SESSION's brandId,
 *    so brand A can never set brand B (session-scoped, no id in the body).
 *  - guardAdminImpersonation — an admin acting-AS a brand must not change its payout
 *    rail (same posture as closing a cycle / previewing its debit).
 *  - blockIfCommunityOrg — community orgs are metrics-only, no payouts.
 *  - zod enum validation — only the two known rails are accepted (400 otherwise).
 *  - server-side prerequisite — WISE is rejected 400 unless a CONNECTED Wise
 *    integration exists (the UI greys the option; the server ENFORCES it, so a
 *    crafted request can't select a rail the brand can't actually use).
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireBrandSession } from "@/lib/brand-auth";
import { guardAdminImpersonation } from "@/lib/admin/impersonation";
import { blockIfCommunityOrg } from "@/lib/community";
import { brandHasUsableConnectFundingSource } from "@/lib/stripe/connect-funding";
import {
  getStripeConnectEnabled,
  getWisePayoutsEnabled,
} from "@/lib/site-settings";
import {
  assertPayoutLaunchAllowed,
  PayoutLaunchBlockedError,
} from "@/lib/payout/launch-gate";
import { prisma } from "@/lib/prisma";

// Per-creator rails: a PATCH may set the rail (`method`), the brand-level
// "Auto payout" default (`autoPayout` — false = calculate only, pay by hand),
// or both. At least one field is required.
const bodySchema = z
  .object({
    method: z.enum(["STRIPE_CONNECT", "WISE"]).optional(),
    autoPayout: z.boolean().optional(),
  })
  .refine((b) => b.method !== undefined || b.autoPayout !== undefined, {
    message: "method or autoPayout is required",
  });

/**
 * GET — the brand's current payout rail + the prerequisite flags the payments-page
 * "Payout method" card uses to grey each option (WISE needs a CONNECTED Wise
 * integration; STRIPE_CONNECT needs a usable ACTIVE funding source), PLUS the
 * admin kill-switch-resolved availability of each rail (Codex F1). The card warns
 * when the SELECTED method's prerequisite OR its kill switch is off, so the brand
 * knows a close will fall to manual payout instead of silently promising auto-pay.
 * Read-only display hint — the authoritative per-close decision is the fresh
 * `resolvePayoutRoute` behind the funding preview.
 */
export async function GET(): Promise<NextResponse> {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const [
    brand,
    wiseIntegration,
    hasActiveConnectFunding,
    stripeConnectEnabled,
    wisePayoutsEnabled,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: brandId! },
      select: { brandPayoutMethod: true, brandAutoPayoutEnabled: true },
    }),
    prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    }),
    brandHasUsableConnectFundingSource(brandId!),
    getStripeConnectEnabled({ fresh: true }),
    getWisePayoutsEnabled({ fresh: true }),
  ]);

  return NextResponse.json({
    method: brand?.brandPayoutMethod ?? "STRIPE_CONNECT",
    // Per-creator rails: the brand-level "Auto payout" default (true = existing
    // behaviour; false = calculate only, everything lands manual at close).
    autoPayoutEnabled: brand?.brandAutoPayoutEnabled ?? true,
    hasConnectedWise: wiseIntegration !== null,
    hasActiveConnectFunding,
    // Kill-switch-resolved rail availability (admin master switches).
    stripeConnectEnabled,
    wisePayoutsEnabled,
  });
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const { brandId, teamRole, error } = await requireBrandSession();
  if (error) return error;

  // OWNER-only (Codex F2): changing the creator-payout rail is a money-config
  // action, gated exactly like the sibling Wise credential route
  // (POST/DELETE /api/brand/integrations/wise). VA seats (teamRole=MANAGER) must
  // NOT be able to redirect where a cycle's money flows. GET stays open (read-only,
  // consistent with the act-as read model).
  if (teamRole !== "OWNER") {
    return NextResponse.json(
      { error: "Only owners can change the payout method" },
      { status: 403 },
    );
  }

  // Act-as must not change a brand's payout rail.
  const guarded = await guardAdminImpersonation();
  if (guarded) return guarded;

  // COMMUNITY orgs are metrics-only — no payout configuration.
  const communityBlocked = await blockIfCommunityOrg(brandId!);
  if (communityBlocked) return communityBlocked;

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "method must be STRIPE_CONNECT or WISE (or pass autoPayout)" },
      { status: 400 },
    );
  }
  const { method, autoPayout } = parsed.data;

  // Server-side rollout gate (spec 3.1): a brand cannot SELECT a rail it is not
  // launch-enabled for. WISE maps to the launch gate's WISE rail (allowlisted
  // only); STRIPE_CONNECT maps to CONNECT (a pre-existing rail, not launch-gated
  // here). Fail-closed BEFORE the prerequisite read or the user write. An
  // autoPayout-only PATCH is not a rail selection — no gate consult.
  if (method !== undefined) {
    try {
      await assertPayoutLaunchAllowed(
        brandId!,
        method === "WISE" ? "WISE" : "CONNECT",
      );
    } catch (err) {
      if (err instanceof PayoutLaunchBlockedError) {
        return NextResponse.json(
          { error: err.message, reason: err.reason },
          { status: 403 },
        );
      }
      throw err;
    }
  }

  // Server-side prerequisite: WISE requires a CONNECTED Wise integration. Status is
  // re-checked live (a soft-disconnect keeps creds but flips status → DISCONNECTED),
  // so a stale/greyed UI can't set a rail the brand can't use.
  if (method === "WISE") {
    const integration = await prisma.paymentIntegration.findFirst({
      where: { brandId: brandId!, provider: "WISE", status: "CONNECTED" },
      select: { id: true },
    });
    if (!integration) {
      return NextResponse.json(
        { error: "Connect Wise before choosing it as your payout method" },
        { status: 400 },
      );
    }
  }

  await prisma.user.update({
    where: { id: brandId! },
    data: {
      ...(method !== undefined ? { brandPayoutMethod: method } : {}),
      ...(autoPayout !== undefined
        ? { brandAutoPayoutEnabled: autoPayout }
        : {}),
    },
  });

  return NextResponse.json({ ok: true, method, autoPayout });
}
