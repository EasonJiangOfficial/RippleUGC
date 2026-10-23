/**
 * GET /api/admin/payout-treasury — read-only status for Ripple's OWN
 * (platform) Wise/PayPal payout credentials.
 *
 * Env-backed only (see lib/payout/platform-credentials.ts) — this route
 * reports PRESENCE, never any part of the configured value. There is no
 * PUT/PATCH/DELETE here: credentials are set via env var + redeploy, not
 * through this API.
 *
 * M19: `requestedMode`/`effectiveMode`/`gated` disclose the REAL environment
 * a call would actually hit (the app-wide PAYMENT_MODE gate can silently
 * downgrade a configured "live" credential to sandbox — see
 * lib/payout/platform-credentials.ts's EffectiveModeInfo doc comment).
 *
 * Admin-only.
 */
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  isPlatformWiseConfigured,
  isPlatformPayPalConfigured,
  getPlatformWiseEffectiveMode,
  getPlatformPayPalEffectiveMode,
  type EffectiveModeInfo,
} from "@/lib/payout/platform-credentials";

export interface PayoutTreasuryStatusResponse {
  wise: { configured: boolean } & EffectiveModeInfo;
  paypal: { configured: boolean } & EffectiveModeInfo;
}

export async function GET() {
  const { error } = await requireAdmin("settings.payouts");
  if (error) return error;

  const body: PayoutTreasuryStatusResponse = {
    wise: {
      configured: isPlatformWiseConfigured(),
      ...getPlatformWiseEffectiveMode(),
    },
    paypal: {
      configured: isPlatformPayPalConfigured(),
      ...getPlatformPayPalEffectiveMode(),
    },
  };

  return NextResponse.json(body);
}
