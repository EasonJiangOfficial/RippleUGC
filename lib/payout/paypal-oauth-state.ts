/**
 * CSRF state token for the PayPal Partner onboarding OAuth flow. Extracted out
 * of `app/api/brand/integrations/paypal/oauth/start/route.ts` — a `route.ts`
 * may only export HTTP verb handlers + segment config (Next's generated
 * `.next/dev/types` type-guard enforces this; see
 * `app/__tests__/page-module-export-surface.test.ts`) — so these live here and
 * are imported back into the start route, the callback route (which verifies
 * the token the start route signs), and
 * `app/api/brand/integrations/paypal/oauth/callback/__tests__/route.test.ts`.
 */
import crypto from "crypto";

/**
 * Sign a CSRF state token binding brandId + timestamp with HMAC-SHA256.
 * Callback verifies the returning brand matches who started the flow,
 * closing the session-pivot attack where brand A starts OAuth then brand
 * B finishes it in the same browser.
 */
export function signOAuthState(brandId: string): string {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("NEXTAUTH_SECRET is not set — cannot sign OAuth state");
  }
  const payload = `${brandId}.${Date.now()}`;
  const sig = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyOAuthState(
  state: string,
  expectedBrandId: string,
  maxAgeMs = 60 * 60 * 1000, // 1 hour — enough for slow PayPal flow, short enough to limit replay
): boolean {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) return false;
  const [brandId, tsStr, sig] = state.split(".");
  if (!brandId || !tsStr || !sig) return false;
  if (brandId !== expectedBrandId) return false;
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Date.now() - ts > maxAgeMs) return false;
  const expectedSig = crypto
    .createHmac("sha256", secret)
    .update(`${brandId}.${ts}`)
    .digest("base64url");
  // Constant-time comparison
  try {
    return crypto.timingSafeEqual(
      Buffer.from(sig, "base64url"),
      Buffer.from(expectedSig, "base64url"),
    );
  } catch {
    return false;
  }
}
