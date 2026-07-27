/**
 * Escrow epic (U4) — tests for `sendWisePayoutWithCredentials`, the
 * repointed Wise send that uses RIPPLE'S OWN (platform) credentials
 * instead of a brand's connected integration.
 *
 * Proves: (1) the happy path works identically to the brand-scoped
 * `sendWisePayout` flow (same 4-step create/quote/transfer/fund sequence),
 * and (2) it NEVER touches `prisma.paymentIntegration` — the platform path
 * has no brand DB coupling at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockPrisma = vi.hoisted(() => ({
  paymentIntegration: { findFirst: vi.fn() },
}));
const mockDecrypt = vi.hoisted(() => vi.fn((v: string) => v));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/lib/encrypt", () => ({ decrypt: mockDecrypt, encrypt: vi.fn((v: string) => v) }));

import { sendWisePayoutWithCredentials } from "@/lib/payout/wise-payouts";

interface FetchCallOutcome {
  ok: boolean;
  status: number;
  body: unknown;
}
function jsonResponse(outcome: FetchCallOutcome): Response {
  return { ok: outcome.ok, status: outcome.status, json: async () => outcome.body } as unknown as Response;
}
function queueFetchResponses(outcomes: FetchCallOutcome[]): void {
  const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
  for (const outcome of outcomes) fetchMock.mockResolvedValueOnce(jsonResponse(outcome));
}
function okOutcome(body: unknown): FetchCallOutcome {
  return { ok: true, status: 200, body };
}

const PLATFORM_CREDS = { token: "platform-token", profileId: 555, live: true };
const baseInput = {
  paymentId: "payment-escrow-1",
  recipientEmail: "creator@example.com",
  recipientName: "Creator Person",
  amount: 100,
  currency: "USD" as const,
};

describe("sendWisePayoutWithCredentials", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = vi.fn();
    process.env.PAYMENT_MODE = "live";
  });
  afterEach(() => {
    delete process.env.PAYMENT_MODE;
  });

  it("happy path: sends the same 4-step flow using the SUPPLIED credentials, no prisma lookup", async () => {
    queueFetchResponses([
      okOutcome({ id: 111 }), // recipient
      okOutcome({ id: "quote-9" }), // quote
      okOutcome({ id: 4242 }), // transfer
      okOutcome({}), // fund
    ]);

    const result = await sendWisePayoutWithCredentials(PLATFORM_CREDS, baseInput);

    expect(result.ok).toBe(true);
    expect(result.transferId).toBe(4242);
    expect(result.providerEnvironment).toBe("LIVE");
    expect(mockPrisma.paymentIntegration.findFirst).not.toHaveBeenCalled();

    const fetchMock = global.fetch as unknown as ReturnType<typeof vi.fn>;
    expect(fetchMock).toHaveBeenCalledTimes(4);
    // Every call carries the SUPPLIED platform token, not a brand's.
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as { headers: Record<string, string> };
      expect(init.headers.Authorization).toBe(`Bearer ${PLATFORM_CREDS.token}`);
    }
  });

  it("rejects a non-USD currency before any provider call, same as the brand-scoped path", async () => {
    const result = await sendWisePayoutWithCredentials(PLATFORM_CREDS, {
      ...baseInput,
      currency: "EUR" as unknown as "USD",
    });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/USD/);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("propagates a definitive REJECTED funding outcome (money did not move)", async () => {
    queueFetchResponses([
      okOutcome({ id: 111 }),
      okOutcome({ id: "quote-9" }),
      okOutcome({ id: 4242 }),
      okOutcome({ type: "BALANCE", status: "REJECTED", errorCode: "transfer.insufficient_funds" }),
    ]);
    const result = await sendWisePayoutWithCredentials(PLATFORM_CREDS, baseInput);
    expect(result.ok).toBe(false);
    expect(result.fundingOutcome).toBe("REJECTED");
    expect(result.errorCode).toBe("transfer.insufficient_funds");
  });
});
