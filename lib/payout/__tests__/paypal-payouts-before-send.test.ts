/**
 * `sendPayPalPayout` — the `beforeSend` emergency-stop hook.
 *
 * The hook is the SECOND enforcement point of the PayPal kill switch (the
 * first is the route's pre-dispatch 403). It closes the window a route's claim
 * + recipient-fingerprint round-trips open between "may we send?" and the
 * actual send.
 *
 * Two things are load-bearing and neither is obvious from the call site:
 *
 *   1. It covers BOTH provider paths. `sendPayPalPayout` branches into the
 *      Partner/OAuth flow (`sendPartnerPayout`) or the legacy manual-credential
 *      flow (`sendPayPalPayoutCore`), and only the latter goes through the core.
 *      A gate placed in the core alone would leave the Partner flow — the one
 *      live brands actually onboard onto — completely unstopped. Both branches
 *      are asserted here.
 *   2. It FAILS CLOSED on a throwing hook. An unreadable kill switch is never
 *      permission to send.
 *
 * Absent hook ⇒ byte-identical to every pre-existing caller, also asserted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({
  prisma: { paymentIntegration: { findUnique: (...a: unknown[]) => mockFindUnique(...a) } },
}));
vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s }));

const mockSendPartnerPayout = vi.hoisted(() => vi.fn());
vi.mock("@/lib/payout/paypal-partner", () => ({
  sendPartnerPayout: (...a: unknown[]) => mockSendPartnerPayout(...a),
}));

import {
  sendPayPalPayout,
  PAYPAL_SEND_HALTED_ERROR,
} from "@/lib/payout/paypal-payouts";

const input = {
  paymentId: "pay-1",
  recipientEmail: "jane@example.com",
  amount: 250,
  currency: "USD" as const,
};

let fetchStub: ReturnType<typeof vi.fn>;

/** The manual (legacy client-id/secret) flow — goes through the shared core. */
function manualIntegration() {
  mockFindUnique.mockResolvedValue({
    paypalClientId: "cid",
    paypalClientSecret: "sec",
    paypalLive: false,
    status: "CONNECTED",
    paypalFlow: "MANUAL",
    paypalMerchantId: null,
    paypalOnboardingComplete: null,
  });
}

/** The Partner/OAuth flow — bypasses the core entirely. */
function partnerIntegration() {
  mockFindUnique.mockResolvedValue({
    paypalClientId: null,
    paypalClientSecret: null,
    paypalLive: false,
    status: "CONNECTED",
    paypalFlow: "OAUTH",
    paypalMerchantId: "merchant-1",
    paypalOnboardingComplete: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchStub = vi.fn(async (url: string) => {
    if (url.endsWith("/v1/oauth2/token")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: `tok-${Math.random()}` }),
      } as unknown as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ batch_header: { payout_batch_id: "batch-1" } }),
    } as unknown as Response;
  });
  vi.stubGlobal("fetch", fetchStub);
  mockSendPartnerPayout.mockResolvedValue({ ok: true, payoutBatchId: "partner-batch-1" });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("no hook — every pre-existing caller is unchanged", () => {
  it("the manual flow sends exactly as before when no options are passed", async () => {
    manualIntegration();

    const result = await sendPayPalPayout("brand-1", input);

    expect(result).toMatchObject({ ok: true, payoutBatchId: "batch-1" });
    expect(result.haltedBeforeSend).toBeUndefined();
    expect(fetchStub.mock.calls.some(([u]) => String(u).endsWith("/v1/payments/payouts"))).toBe(
      true,
    );
  });

  it("the Partner flow sends exactly as before when no options are passed", async () => {
    partnerIntegration();

    const result = await sendPayPalPayout("brand-1", input);

    expect(result).toMatchObject({ ok: true, payoutBatchId: "partner-batch-1" });
    expect(mockSendPartnerPayout).toHaveBeenCalledTimes(1);
  });
});

describe("hook ALLOWS — sends proceed", () => {
  it("manual flow: a hook returning true sends", async () => {
    manualIntegration();
    const beforeSend = vi.fn(async () => true);

    const result = await sendPayPalPayout("brand-1", input, { beforeSend });

    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
  });

  it("Partner flow: a hook returning true sends", async () => {
    partnerIntegration();
    const beforeSend = vi.fn(async () => true);

    const result = await sendPayPalPayout("brand-1", input, { beforeSend });

    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(mockSendPartnerPayout).toHaveBeenCalledTimes(1);
  });
});

describe("hook REFUSES — no PayPal request is made on EITHER flow", () => {
  it("manual flow: nothing is posted and the result is flagged haltedBeforeSend", async () => {
    manualIntegration();

    const result = await sendPayPalPayout("brand-1", input, {
      beforeSend: async () => false,
    });

    expect(result).toEqual({
      ok: false,
      error: PAYPAL_SEND_HALTED_ERROR,
      haltedBeforeSend: true,
      // REJECTED, asserted rather than merely tolerated: a halt is the STRONGEST
      // form of "money did not move" — no request was issued at all — so this is
      // exactly the case that must stay cleanly revertible and retryable. If it
      // ever drifted to INDETERMINATE, a refused send would strand the row in
      // manual reconciliation forever.
      sendOutcome: "REJECTED",
    });
    // Not even the OAuth token round-trip, let alone the payout POST.
    expect(fetchStub).not.toHaveBeenCalled();
    expect(result.payoutBatchId).toBeUndefined();
  });

  it("Partner flow: the partner payout is never invoked", async () => {
    partnerIntegration();

    const result = await sendPayPalPayout("brand-1", input, {
      beforeSend: async () => false,
    });

    expect(result).toMatchObject({ ok: false, haltedBeforeSend: true });
    expect(mockSendPartnerPayout).not.toHaveBeenCalled();
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe("hook THROWS — FAILS CLOSED", () => {
  it("manual flow: an unreadable kill switch refuses rather than sending", async () => {
    manualIntegration();

    const result = await sendPayPalPayout("brand-1", input, {
      beforeSend: async () => {
        throw new Error("pool timeout reading the kill switch");
      },
    });

    expect(result).toEqual({
      ok: false,
      error: PAYPAL_SEND_HALTED_ERROR,
      haltedBeforeSend: true,
      // REJECTED, asserted rather than merely tolerated: a halt is the STRONGEST
      // form of "money did not move" — no request was issued at all — so this is
      // exactly the case that must stay cleanly revertible and retryable. If it
      // ever drifted to INDETERMINATE, a refused send would strand the row in
      // manual reconciliation forever.
      sendOutcome: "REJECTED",
    });
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("Partner flow: an unreadable kill switch refuses rather than sending", async () => {
    partnerIntegration();

    const result = await sendPayPalPayout("brand-1", input, {
      beforeSend: async () => {
        throw new Error("pool timeout reading the kill switch");
      },
    });

    expect(result).toMatchObject({ ok: false, haltedBeforeSend: true });
    expect(mockSendPartnerPayout).not.toHaveBeenCalled();
  });

  it("a SYNCHRONOUSLY throwing hook also fails closed", async () => {
    manualIntegration();

    const result = await sendPayPalPayout("brand-1", input, {
      beforeSend: (() => {
        throw new Error("boom");
      }) as unknown as () => Promise<boolean>,
    });

    expect(result).toMatchObject({ ok: false, haltedBeforeSend: true });
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe("the hook never runs when there is nothing to stop", () => {
  it("a disconnected integration returns its own error and never consults the stop", async () => {
    mockFindUnique.mockResolvedValue({
      paypalClientId: "cid",
      paypalClientSecret: "sec",
      paypalLive: false,
      status: "DISCONNECTED",
      paypalFlow: "MANUAL",
    });
    const beforeSend = vi.fn(async () => true);

    const result = await sendPayPalPayout("brand-1", input, { beforeSend });

    expect(result).toMatchObject({ ok: false, error: "Brand hasn't connected PayPal" });
    expect(beforeSend).not.toHaveBeenCalled();
  });
});
