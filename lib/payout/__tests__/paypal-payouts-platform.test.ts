/**
 * Escrow epic (U4) — tests for `sendPayPalPayoutWithCredentials`, the
 * repointed PayPal send that uses RIPPLE'S OWN (platform) credentials
 * instead of a brand's connected `PaymentIntegration`.
 *
 * Proves: (1) the happy path works identically to the brand-scoped manual
 * flow (same OAuth + payouts request shape), and (2) it NEVER touches
 * `prisma.paymentIntegration` — the platform path has no brand DB coupling.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: { findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: vi.fn((v: string) => v), encrypt: vi.fn((v: string) => v) }));

function jsonResponse(status: number, body: Record<string, unknown>): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const PLATFORM_CREDS = { clientId: "platform-client", clientSecret: "platform-secret", live: true };
const baseInput = {
  paymentId: "payment-escrow-1",
  recipientEmail: "creator@example.com",
  amount: 42.5,
  currency: "USD" as const,
};
const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe("sendPayPalPayoutWithCredentials", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;
  let sendPayPalPayoutWithCredentials: typeof import("@/lib/payout/paypal-payouts").sendPayPalPayoutWithCredentials;

  beforeEach(async () => {
    vi.clearAllMocks();
    // The module keeps an in-memory access-token cache keyed by
    // (cacheKey, base) — reset the module graph per test so one test's
    // cached platform token can never leak into the next (matches the
    // existing lib/payout/__tests__/paypal-payouts.test.ts convention).
    vi.resetModules();
    process.env.PAYMENT_MODE = "live";
    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    ({ sendPayPalPayoutWithCredentials } = await import("@/lib/payout/paypal-payouts"));
  });
  afterEach(() => {
    process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("happy path: obtains a token and posts a payout using the SUPPLIED credentials, no prisma lookup", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-abc" }))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          batch_header: { payout_batch_id: "batch-1", batch_status: "PENDING" },
        }),
      );

    const result = await sendPayPalPayoutWithCredentials(PLATFORM_CREDS, baseInput);

    expect(result.ok).toBe(true);
    expect(result.payoutBatchId).toBe("batch-1");
    expect(mockPrisma.paymentIntegration.findUnique).not.toHaveBeenCalled();

    // First call is the OAuth token exchange, using the SUPPLIED client id/secret.
    const tokenCallInit = fetchSpy.mock.calls[0][1] as { headers: Record<string, string> };
    const basicAuth = Buffer.from(`${PLATFORM_CREDS.clientId}:${PLATFORM_CREDS.clientSecret}`).toString(
      "base64",
    );
    expect(tokenCallInit.headers.Authorization).toBe(`Basic ${basicAuth}`);
  });

  it("returns ok:false with a sanitized error when the OAuth exchange fails — never throws", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, { error: "invalid_client", error_description: "bad credentials" }),
    );
    const result = await sendPayPalPayoutWithCredentials(PLATFORM_CREDS, baseInput);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/bad credentials/);
  });

  it("redacts the recipient email in the returned requestPayload on failure", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-abc" }))
      // 400 (non-retriable) so postPayoutWithRetry doesn't consume a second slot.
      .mockResolvedValueOnce(jsonResponse(400, { message: "Bad request" }));
    const result = await sendPayPalPayoutWithCredentials(PLATFORM_CREDS, baseInput);
    expect(result.ok).toBe(false);
    const items = (result.requestPayload as { items: Array<{ receiver: string }> }).items;
    expect(items[0].receiver).toBe("***redacted***");
  });
});
