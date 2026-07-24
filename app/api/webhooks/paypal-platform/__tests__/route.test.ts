/**
 * Escrow epic (U4, round 2 — H7/H8) — POST /api/webhooks/paypal-platform tests.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetAccessToken = vi.hoisted(() => vi.fn());
const mockGetPayPalBase = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-payouts", () => ({
  getAccessToken: (...a: unknown[]) => mockGetAccessToken(...a),
  getPayPalBase: (...a: unknown[]) => mockGetPayPalBase(...a),
}));

const mockVerifySignature = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-webhook", () => ({
  verifyPayPalWebhookSignature: (...a: unknown[]) => mockVerifySignature(...a),
}));

const mockGetPlatformPayPalCredentials = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/platform-credentials", () => ({
  getPlatformPayPalCredentials: (...a: unknown[]) => mockGetPlatformPayPalCredentials(...a),
}));

const mockHandleEvent = vi.hoisted(() => vi.fn());
vi.mock("@/lib/escrow/paypal-webhook", () => ({
  handlePlatformPayPalWebhookEvent: (...a: unknown[]) => mockHandleEvent(...a),
}));

import { POST } from "@/app/api/webhooks/paypal-platform/route";

function makeRequest(body: object): Request {
  return new Request("https://example.com/api/webhooks/paypal-platform", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const ORIGINAL_WEBHOOK_ID = process.env.PLATFORM_PAYPAL_WEBHOOK_ID;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PLATFORM_PAYPAL_WEBHOOK_ID = "wh-123";
  mockGetPayPalBase.mockReturnValue("https://api-m.sandbox.paypal.com");
  mockGetPlatformPayPalCredentials.mockReturnValue({
    configured: true,
    value: { clientId: "cid", clientSecret: "sec", mode: "sandbox" },
  });
  mockGetAccessToken.mockResolvedValue("tok-abc");
  mockVerifySignature.mockResolvedValue(true);
  mockHandleEvent.mockResolvedValue(undefined);
});
afterAll(() => {
  if (ORIGINAL_WEBHOOK_ID === undefined) delete process.env.PLATFORM_PAYPAL_WEBHOOK_ID;
  else process.env.PLATFORM_PAYPAL_WEBHOOK_ID = ORIGINAL_WEBHOOK_ID;
});

describe("POST /api/webhooks/paypal-platform", () => {
  it("returns 400 on invalid JSON", async () => {
    const req = new Request("https://example.com/api/webhooks/paypal-platform", {
      method: "POST",
      body: "not json",
    });
    const res = await POST(req as never);
    expect(res.status).toBe(400);
  });

  it("acks 200 (ignored) when platform PayPal credentials are not configured — never a crash", async () => {
    mockGetPlatformPayPalCredentials.mockReturnValue({ configured: false });
    const res = await POST(makeRequest({ event_type: "X" }) as never);
    expect(res.status).toBe(200);
    expect(mockHandleEvent).not.toHaveBeenCalled();
  });

  it("returns 500 when PLATFORM_PAYPAL_WEBHOOK_ID is not set", async () => {
    delete process.env.PLATFORM_PAYPAL_WEBHOOK_ID;
    const res = await POST(makeRequest({ event_type: "X" }) as never);
    expect(res.status).toBe(500);
  });

  it("rejects an invalid signature with 400 and never dispatches the event", async () => {
    mockVerifySignature.mockResolvedValue(false);
    const res = await POST(makeRequest({ event_type: "PAYMENT.PAYOUTS-ITEM.DENIED" }) as never);
    expect(res.status).toBe(400);
    expect(mockHandleEvent).not.toHaveBeenCalled();
  });

  it("verifies with PLATFORM credentials (not a brand's) and dispatches on a valid signature", async () => {
    const res = await POST(
      makeRequest({ event_type: "PAYMENT.PAYOUTS-ITEM.DENIED", resource: { sender_item_id: "pay-1" } }) as never,
    );
    expect(res.status).toBe(200);
    expect(mockGetAccessToken).toHaveBeenCalledWith("__platform__", "cid", "sec", false);
    expect(mockHandleEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event_type: "PAYMENT.PAYOUTS-ITEM.DENIED" }),
    );
  });

  it("still acks 200 when the handler itself throws — never blocks PayPal's retry loop on our own bug", async () => {
    mockHandleEvent.mockRejectedValue(new Error("handler bug"));
    const res = await POST(makeRequest({ event_type: "PAYMENT.PAYOUTS-ITEM.DENIED" }) as never);
    expect(res.status).toBe(200);
  });
});
