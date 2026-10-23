/**
 * POST /api/admin/payout-treasury/verify — live-checks one of Ripple's
 * platform payout credentials against the real provider (Wise: list
 * profiles + read the configured profile's balance. PayPal: OAuth2
 * client-credentials token fetch). Backs the admin "Verify" button.
 *
 * Body: `{ provider: "WISE" | "PAYPAL" }`.
 *
 * Hardening (campaign findings M19/L1 against the original GET version):
 *  - POST, not GET — a `SameSite=Lax` session cookie still rides along on a
 *    cross-site top-level GET navigation/link, but a cross-site POST does
 *    NOT carry it under Lax, closing that CSRF vector outright.
 *  - A required custom header (`X-Requested-With: XMLHttpRequest`) as
 *    defense-in-depth — only same-origin `fetch`/XHR can set it (a plain
 *    cross-site form submission cannot), and its absence/mismatch is
 *    rejected BEFORE the rate limiter or any provider call runs.
 *  - Basic per-admin rate limiting (`lib/rate-limit.ts`, the existing
 *    Redis-backed sliding-window helper used elsewhere in this repo) so a
 *    compromised/malicious admin session can't hammer the live provider or
 *    burn through its own API rate limits via this endpoint.
 *  - M19: the response ALWAYS includes `requestedMode`/`effectiveMode`/
 *    `gated` — the REAL environment this call hit, not the raw env var (see
 *    lib/payout/platform-credentials.ts's EffectiveModeInfo doc comment).
 *
 * The response body NEVER contains any part of the underlying credential
 * value — only configured/status/balance/mode/sanitized-error. Admin-only.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  verifyPlatformWiseCredentials,
  verifyPlatformPayPalCredentials,
  getPlatformWiseEffectiveMode,
  getPlatformPayPalEffectiveMode,
  type EffectiveModeInfo,
} from "@/lib/payout/platform-credentials";

const PROVIDERS = ["WISE", "PAYPAL"] as const;
type Provider = (typeof PROVIDERS)[number];

function isProvider(value: string | null): value is Provider {
  return value != null && (PROVIDERS as readonly string[]).includes(value);
}

/** Required on every request — a plain cross-site form POST cannot set a
 * custom header, only same-origin `fetch`/XHR JS can. */
const CSRF_HEADER = "x-requested-with";
const CSRF_HEADER_VALUE = "xmlhttprequest";

const RATE_LIMIT = { maxRequests: 10, windowSec: 60 };

export interface PayoutTreasuryVerifyResponse {
  provider: Provider;
  configured: boolean;
  status?: "VERIFIED" | "FAILED";
  error?: string;
  balance?: { currency: string; availableUsd: number };
}

export async function POST(req: NextRequest) {
  const { userId, error } = await requireAdmin("settings.payouts");
  if (error) return error;

  // CSRF header check — cheap, rejected before rate limiting consumes quota.
  if (req.headers.get(CSRF_HEADER)?.toLowerCase() !== CSRF_HEADER_VALUE) {
    return NextResponse.json(
      { error: "Missing or invalid X-Requested-With header" },
      { status: 403 },
    );
  }

  const rl = await checkRateLimit(`payout-treasury-verify:${userId}`, RATE_LIMIT);
  if (!rl.allowed) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  let requestBody: unknown;
  try {
    requestBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const providerRaw =
    requestBody != null &&
    typeof requestBody === "object" &&
    "provider" in requestBody &&
    typeof (requestBody as { provider: unknown }).provider === "string"
      ? (requestBody as { provider: string }).provider.toUpperCase()
      : null;

  if (!isProvider(providerRaw)) {
    return NextResponse.json(
      { error: "provider must be WISE or PAYPAL" },
      { status: 400 },
    );
  }
  const provider = providerRaw;

  const modeInfo: EffectiveModeInfo =
    provider === "WISE" ? getPlatformWiseEffectiveMode() : getPlatformPayPalEffectiveMode();

  const result =
    provider === "WISE"
      ? await verifyPlatformWiseCredentials()
      : await verifyPlatformPayPalCredentials();

  if (!result.configured) {
    const body: PayoutTreasuryVerifyResponse & EffectiveModeInfo = {
      provider,
      configured: false,
      ...modeInfo,
    };
    return NextResponse.json(body);
  }

  const body: PayoutTreasuryVerifyResponse & EffectiveModeInfo =
    result.status === "VERIFIED"
      ? { provider, configured: true, status: "VERIFIED", balance: result.balance, ...modeInfo }
      : { provider, configured: true, status: "FAILED", error: result.error, ...modeInfo };

  return NextResponse.json(body);
}
