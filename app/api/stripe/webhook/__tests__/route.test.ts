/**
 * Tests for POST /api/stripe/webhook
 *
 * Focus (audit P2-6 / scenarios P2-8): a handler error on an already-verified
 * event must NOT return 500 — that makes Stripe retry the same event forever.
 * The route logs the failure and acknowledges 200 instead.
 *
 * Also covers: missing/invalid signature still rejects with 400 (those are not
 * "handled events" — the event was never authenticated).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ── Mock stripe ────────────────────────────────────────────────────────────
const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubRetrieve(...args),
    },
  },
}));

// ── Mock prisma ────────────────────────────────────────────────────────────
const mockUserFindFirst = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: (...args: unknown[]) => mockUserFindFirst(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    portfolio: { findUnique: vi.fn() },
    portfolioJob: { create: vi.fn(), update: vi.fn() },
  },
}));

// ── Mock downstream side-effects ───────────────────────────────────────────
vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));

import { POST } from "../route";

function makeReq(body: string, sig: string | null): NextRequest {
  const headers = new Headers();
  if (sig !== null) headers.set("stripe-signature", sig);
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

describe("POST /api/stripe/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  });

  it("returns 400 when the stripe-signature header is missing", async () => {
    const res = await POST(makeReq("{}", null));
    expect(res.status).toBe(400);
  });

  it("returns 400 when signature verification fails", async () => {
    mockConstructEvent.mockImplementation(() => {
      throw new Error("bad sig");
    });
    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(400);
  });

  it("returns 200 when a verified-event handler throws (no infinite Stripe retry)", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_1",
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_1", status: "canceled" } },
    });
    // Handler path: deactivatePro → user.updateMany throws (transient DB error)
    mockUserUpdateMany.mockRejectedValue(new Error("db down"));

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.handlerError).toBe(true);
  });

  it("returns 200 on a successful handled event", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_2",
      type: "customer.subscription.deleted",
      data: { object: { customer: "cus_1", status: "canceled" } },
    });
    mockUserUpdateMany.mockResolvedValue({ count: 1 });

    const res = await POST(makeReq("{}", "sig"));

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.received).toBe(true);
    expect(json.handlerError).toBeUndefined();
  });

  it("returns 200 for an unhandled event type", async () => {
    mockConstructEvent.mockReturnValue({
      id: "evt_3",
      type: "charge.refunded",
      data: { object: {} },
    });
    const res = await POST(makeReq("{}", "sig"));
    expect(res.status).toBe(200);
  });
});
