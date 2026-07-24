/**
 * GET /api/admin/payout-treasury/verify?provider=WISE|PAYPAL — live-checks
 * one of Ripple's platform payout credentials against the real provider
 * (Wise: list profiles + read the configured profile's balance. PayPal:
 * OAuth2 client-credentials token fetch). Backs the admin "Verify" button.
 *
 * A GET, not a POST/PATCH — it performs no write against this app's own
 * state (no DB row to flip): it's a live read-through check against the
 * provider, safe to re-run on demand.
 *
 * The response NEVER contains any part of the underlying credential value —
 * only configured/status/balance/sanitized-error. Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import {
  verifyPlatformWiseCredentials,
  verifyPlatformPayPalCredentials,
} from "@/lib/payout/platform-credentials";

const PROVIDERS = ["WISE", "PAYPAL"] as const;
type Provider = (typeof PROVIDERS)[number];

function isProvider(value: string | null): value is Provider {
  return value != null && (PROVIDERS as readonly string[]).includes(value);
}

export interface PayoutTreasuryVerifyResponse {
  provider: Provider;
  configured: boolean;
  status?: "VERIFIED" | "FAILED";
  error?: string;
  balance?: { currency: string; availableUsd: number };
}

export async function GET(req: NextRequest) {
  const { error } = await requireAdmin();
  if (error) return error;

  const providerParam = req.nextUrl.searchParams.get("provider")?.toUpperCase() ?? null;
  if (!isProvider(providerParam)) {
    return NextResponse.json(
      { error: "provider query param must be WISE or PAYPAL" },
      { status: 400 },
    );
  }
  const provider = providerParam;

  const result =
    provider === "WISE"
      ? await verifyPlatformWiseCredentials()
      : await verifyPlatformPayPalCredentials();

  if (!result.configured) {
    const body: PayoutTreasuryVerifyResponse = { provider, configured: false };
    return NextResponse.json(body);
  }

  const body: PayoutTreasuryVerifyResponse =
    result.status === "VERIFIED"
      ? { provider, configured: true, status: "VERIFIED", balance: result.balance }
      : { provider, configured: true, status: "FAILED", error: result.error };

  return NextResponse.json(body);
}
