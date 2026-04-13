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

interface ProviderStatus {
  connected: boolean;
  live: boolean;
  accountEmail?: string;
  profileName?: string;
  lastTestedAt: string | null;
  lastError: string | null;
  // PayPal-specific OAuth fields (undefined on Wise / manual flow)
  flow?: "MANUAL" | "OAUTH";
  merchantId?: string;
  permissionsGranted?: boolean;
  onboardingComplete?: boolean;
}

interface IntegrationsResponse {
  paypal: ProviderStatus | null;
  wise: ProviderStatus | null;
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

  const rows = await prisma.paymentIntegration.findMany({
    where: { brandId: brandId! },
  });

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
          profileName:
            wiseRow.wiseProfileId != null
              ? `Profile #${wiseRow.wiseProfileId}`
              : undefined,
          lastTestedAt: wiseRow.lastTestedAt
            ? wiseRow.lastTestedAt.toISOString()
            : null,
          lastError: wiseRow.status === "ERROR" ? wiseRow.lastError : null,
        }
      : null,
  };

  return NextResponse.json(response);
}
