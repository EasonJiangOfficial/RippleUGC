/**
 * Unit tests for sendPayPalPayout in lib/payout/paypal-payouts.ts.
 * Validates success / error / retry / sandbox-gate / token-cache /
 * PII-redaction behavior. Uses vi.hoisted + vi.mock against
 * @/lib/prisma, @/lib/encrypt, and the global `fetch`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mock Prisma ────────────────────────────────────────────────────────────
const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: {
    findUnique: vi.fn(),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: mockPrisma,
}));

// ── Mock encrypt ───────────────────────────────────────────────────────────
const mockDecrypt = vi.hoisted(() => vi.fn());

vi.mock("@/lib/encrypt", () => ({
  decrypt: (...args: unknown[]) => mockDecrypt(...args),
  encrypt: vi.fn(),
}));

// ── Imports (after mocks) ──────────────────────────────────────────────────
import { sendPayPalPayout, getPayPalBase } from "@/lib/payout/paypal-payouts";

// ── Helpers ────────────────────────────────────────────────────────────────
function jsonResponse(
  status: number,
  body: Record<string, unknown>,
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const CONNECTED_INTEGRATION = {
  paypalClientId: "enc-client-id",
  paypalClientSecret: "enc-client-secret",
  paypalLive: false,
  status: "CONNECTED",
};

const basePayoutInput = {
  paymentId: "pay-1",
  recipientEmail: "creator@example.com",
  amount: 25.5,
  currency: "USD" as const,
  note: "Payout for campaign",
};

// Restore env after each test and reset global fetch + module state.
const ORIGINAL_PAYMENT_MODE = process.env.PAYMENT_MODE;

describe("sendPayPalPayout", () => {
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();

    // Reset env to sandbox mode unless a specific test overrides it.
    process.env.PAYMENT_MODE = "sandbox";

    mockDecrypt.mockImplementation((value: string) => {
      if (value === "enc-client-id") return "test-client-id";
      if (value === "enc-client-secret") return "test-client-secret";
      return value;
    });

    mockPrisma.paymentIntegration.findUnique.mockResolvedValue(
      CONNECTED_INTEGRATION,
    );

    fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
  });

  afterEach(() => {
    process.env.PAYMENT_MODE = ORIGINAL_PAYMENT_MODE;
  });

  it("successful payout: returns ok:true + payoutBatchId", async () => {
    fetchSpy
      // 1) OAuth token
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-abc" }))
      // 2) Payouts API
      .mockResolvedValueOnce(
        jsonResponse(201, {
          batch_header: {
            payout_batch_id: "BATCH-XYZ",
            batch_status: "PENDING",
          },
        }),
      );

    const result = await sendPayPalPayout("brand-success-1", basePayoutInput);

    expect(result.ok).toBe(true);
    expect(result.payoutBatchId).toBe("BATCH-XYZ");
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    const [oauthUrl, oauthInit] = fetchSpy.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(oauthUrl).toContain("sandbox.paypal.com/v1/oauth2/token");
    expect(oauthInit.method).toBe("POST");

    const [payoutUrl, payoutInit] = fetchSpy.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(payoutUrl).toContain("sandbox.paypal.com/v1/payments/payouts");
    expect(payoutInit.headers).toMatchObject({
      Authorization: "Bearer tok-abc",
    });
  });

  it("returns ok:false with /connected/i error when no PaymentIntegration exists", async () => {
    mockPrisma.paymentIntegration.findUnique.mockResolvedValueOnce(null);

    const result = await sendPayPalPayout("brand-no-int", basePayoutInput);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/connected/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns ok:false when integration status is not CONNECTED", async () => {
    mockPrisma.paymentIntegration.findUnique.mockResolvedValueOnce({
      ...CONNECTED_INTEGRATION,
      status: "DISCONNECTED",
    });

    const result = await sendPayPalPayout("brand-disc", basePayoutInput);

    expect(result.ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns ok:false when OAuth token request fails with 401 (never throws)", async () => {
    fetchSpy.mockResolvedValueOnce(
      jsonResponse(401, {
        error: "invalid_client",
        error_description: "Client Authentication failed",
      }),
    );

    const result = await sendPayPalPayout("brand-401", basePayoutInput);

    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe("string");
    expect(result.error).toMatch(/client authentication failed|invalid_client/i);
    // Payout endpoint never called
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("surfaces PayPal `details[0].description` when payout API returns 400", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-1" }))
      .mockResolvedValueOnce(
        jsonResponse(400, {
          name: "VALIDATION_ERROR",
          message: "Invalid request",
          details: [
            {
              issue: "RECEIVER_UNREGISTERED",
              description: "Receiver is not a registered PayPal account",
            },
          ],
        }),
      );

    const result = await sendPayPalPayout("brand-400", basePayoutInput);

    expect(result.ok).toBe(false);
    expect(result.error).toBe(
      "Receiver is not a registered PayPal account",
    );
  });

  it("retries once on 429 then fails on second 429", async () => {
    fetchSpy
      // OAuth
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-429" }))
      // First payout attempt (429)
      .mockResolvedValueOnce(jsonResponse(429, { message: "Too Many Requests" }))
      // Second payout attempt (429)
      .mockResolvedValueOnce(jsonResponse(429, { message: "Too Many Requests" }));

    const result = await sendPayPalPayout("brand-429", basePayoutInput);

    expect(result.ok).toBe(false);
    // 1 oauth + 2 payout attempts = 3 fetches
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(result.error).toMatch(/rate limit/i);
  });

  it("masks recipient email to ***redacted*** in returned requestPayload (success path)", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-redact" }))
      .mockResolvedValueOnce(
        jsonResponse(201, {
          batch_header: { payout_batch_id: "BATCH-R" },
        }),
      );

    const result = await sendPayPalPayout("brand-redact", {
      ...basePayoutInput,
      recipientEmail: "sensitive@email.com",
    });

    expect(result.ok).toBe(true);
    expect(result.requestPayload).toBeDefined();
    const items = (
      result.requestPayload as { items: Array<{ receiver: string }> }
    ).items;
    expect(items[0].receiver).toBe("***redacted***");
    // Verify the original email does NOT appear anywhere in the stringified payload.
    expect(JSON.stringify(result.requestPayload)).not.toContain(
      "sensitive@email.com",
    );
  });

  it("masks recipient email to ***redacted*** in requestPayload on failure path too", async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-fail" }))
      .mockResolvedValueOnce(
        jsonResponse(400, {
          details: [{ description: "Bad request" }],
        }),
      );

    const result = await sendPayPalPayout("brand-fail-redact", {
      ...basePayoutInput,
      recipientEmail: "pii@creator.com",
    });

    expect(result.ok).toBe(false);
    const items = (
      result.requestPayload as { items: Array<{ receiver: string }> }
    ).items;
    expect(items[0].receiver).toBe("***redacted***");
  });

  it("sandbox gate: even if integration.live=true, PAYMENT_MODE!=live forces sandbox base", async () => {
    process.env.PAYMENT_MODE = "sandbox";
    mockPrisma.paymentIntegration.findUnique.mockResolvedValueOnce({
      ...CONNECTED_INTEGRATION,
      paypalLive: true,
    });

    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-sb" }))
      .mockResolvedValueOnce(
        jsonResponse(201, { batch_header: { payout_batch_id: "B1" } }),
      );

    // Helper also returns sandbox in this env
    expect(getPayPalBase(true)).toContain("sandbox.paypal.com");

    await sendPayPalPayout("brand-sandbox-gate", basePayoutInput);

    // Both requests must go to sandbox host
    for (const call of fetchSpy.mock.calls) {
      expect(call[0] as string).toContain("sandbox.paypal.com");
      expect(call[0] as string).not.toContain("api-m.paypal.com/v1"); // live host
    }
  });

  it("token cache: two consecutive payouts for same brand only hit OAuth once", async () => {
    // 1st payout: OAuth + payout. 2nd payout: just payout (cache hit).
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(200, { access_token: "tok-cache" }))
      .mockResolvedValueOnce(
        jsonResponse(201, { batch_header: { payout_batch_id: "B-1" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(201, { batch_header: { payout_batch_id: "B-2" } }),
      );

    const brandId = `brand-cache-${Date.now()}`;
    const r1 = await sendPayPalPayout(brandId, {
      ...basePayoutInput,
      paymentId: "pay-A",
    });
    const r2 = await sendPayPalPayout(brandId, {
      ...basePayoutInput,
      paymentId: "pay-B",
    });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);

    // Count OAuth calls (URL contains /v1/oauth2/token)
    const oauthCalls = fetchSpy.mock.calls.filter((c) =>
      (c[0] as string).includes("/v1/oauth2/token"),
    );
    expect(oauthCalls).toHaveLength(1);

    const payoutCalls = fetchSpy.mock.calls.filter((c) =>
      (c[0] as string).includes("/v1/payments/payouts"),
    );
    expect(payoutCalls).toHaveLength(2);
  });
});
