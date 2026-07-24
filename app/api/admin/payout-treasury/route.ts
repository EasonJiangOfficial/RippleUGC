/**
 * GET /api/admin/payout-treasury — read-only status for Ripple's OWN
 * (platform) Wise/PayPal payout credentials.
 *
 * Env-backed only (see lib/payout/platform-credentials.ts) — this route
 * reports PRESENCE, never any part of the configured value. There is no
 * PUT/PATCH/DELETE here: credentials are set via env var + redeploy, not
 * through this API.
 *
 * Admin-only.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  isPlatformWiseConfigured,
  isPlatformPayPalConfigured,
  getPlatformPayPalMode,
  type PlatformPayPalMode,
} from "@/lib/payout/platform-credentials";

export interface PayoutTreasuryStatusResponse {
  wise: { configured: boolean };
  paypal: { configured: boolean; mode: PlatformPayPalMode };
}

export async function GET() {
  const { error } = await requireAdmin();
  if (error) return error;

  const body: PayoutTreasuryStatusResponse = {
    wise: { configured: isPlatformWiseConfigured() },
    paypal: {
      configured: isPlatformPayPalConfigured(),
      mode: getPlatformPayPalMode(),
    },
  };

  return NextResponse.json(body);
}
