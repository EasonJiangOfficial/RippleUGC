/**
 * GET /api/brand/integrations
 *
 * Lists the PayPal + Wise payment-integration status for the authenticated
 * brand. Never returns decrypted credentials — only redacted status metadata
 * suitable for rendering in settings UI.
 *
 * Access: OWNER or MANAGER on the brand team can view.
 */
import { NextResponse } from "next/server";
import { requireBrandSession } from "@/lib/brand-auth";
import { prisma } from "@/lib/prisma";
import { resolveEffectivePayoutGate } from "@/lib/payout/launch-gate";

interface ProviderStatus {
  connected: boolean;
  live: boolean;
  accountEmail?: string;
  profileName?: string;
  // Wise profile type (BUSINESS | PERSONAL) once an explicit profile is selected.
  profileType?: string;
  lastTestedAt: string | null;
  lastError: string | null;
  // PayPal-specific OAuth fields (undefined on Wise / manual flow)
  flow?: "MANUAL" | "OAUTH";
  merchantId?: string;
  permissionsGranted?: boolean;
  onboardingComplete?: boolean;
}

/**
 * The server-resolved effective launch gate the UI must consume so the client
 * and server never disagree about which rails are enabled for this brand
 * (spec 3.1 — replaces the client-only disable constant). Mirrors the shape of
 * `resolveEffectivePayoutGate`.
 */
interface EffectivePayoutGate {
  brandId: string;
  allowlisted: boolean;
  wiseAllowed: boolean;
  manualWiseAllowed: boolean;
  connectAllowed: boolean;
  paypalAllowed: boolean;
}

interface IntegrationsResponse {
  paypal: ProviderStatus | null;
  wise: ProviderStatus | null;
  // Effective, server-resolved launch gate (same source the money/config routes
  // enforce). The card renders connected/disabled/"not enabled" from this.
  gate: EffectivePayoutGate;
}

/**
 * Masks a PayPal merchantId for display — PayPal merchant IDs are public-ish
 * but we still mask them in the settings UI to reduce shoulder-surf risk.
 * Shows the first 4 chars + stars: e.g. "ABCD*****".
 */
function maskMerchantId(id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  if (id.length <= 4) return `${id}***`;
  return `${id.slice(0, 4)}${"*".repeat(Math.max(id.length - 4, 4))}`;
}

export async function GET() {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;

  const [rows, gate] = await Promise.all([
    prisma.paymentIntegration.findMany({
      where: { brandId: brandId! },
    }),
    // Same effective gate the money/config routes enforce, so the UI never
    // renders a rail the server would reject (spec 3.1). Fresh read (default).
    resolveEffectivePayoutGate(brandId!),
  ]);

  const paypalRow = rows.find((r) => r.provider === "PAYPAL") ?? null;
  const wiseRow = rows.find((r) => r.provider === "WISE") ?? null;

  const paypalFlow: "MANUAL" | "OAUTH" =
    paypalRow?.paypalFlow === "OAUTH" ? "OAUTH" : "MANUAL";

  const response: IntegrationsResponse = {
    paypal: paypalRow
      ? {
          connected: paypalRow.status === "CONNECTED",
          live: paypalRow.paypalLive,
          accountEmail: undefined,
          lastTestedAt: paypalRow.lastTestedAt
            ? paypalRow.lastTestedAt.toISOString()
            : null,
          lastError: paypalRow.status === "ERROR" ? paypalRow.lastError : null,
          flow: paypalFlow,
          merchantId: maskMerchantId(paypalRow.paypalMerchantId),
          permissionsGranted: paypalRow.paypalPermissionsGranted === true,
          onboardingComplete: paypalRow.paypalOnboardingComplete === true,
        }
      : null,
    wise: wiseRow
      ? {
          connected: wiseRow.status === "CONNECTED",
          live: wiseRow.wiseLive,
          // Prefer the explicitly-selected profile's display name; fall back to
          // the id label for legacy rows connected before profile selection.
          profileName:
            wiseRow.wiseProfileName ??
            (wiseRow.wiseProfileId != null
              ? `Profile #${wiseRow.wiseProfileId}`
              : undefined),
          profileType: wiseRow.wiseProfileType ?? undefined,
          lastTestedAt: wiseRow.lastTestedAt
            ? wiseRow.lastTestedAt.toISOString()
            : null,
          lastError: wiseRow.status === "ERROR" ? wiseRow.lastError : null,
        }
      : null,
    gate,
  };

  return NextResponse.json(response);
}
