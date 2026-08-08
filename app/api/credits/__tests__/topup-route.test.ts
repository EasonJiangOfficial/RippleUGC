/**
 * `POST /api/credits/topup` — the credit-pack Checkout opener.
 *
 * Two contracts it exists to hold, both of them failure-shaped:
 *   1. FAIL CLOSED on missing config. `STRIPE_CREDIT_TOPUP_PRICE_ID` is a human
 *      config step (a one-time Stripe price must be created by hand). Unset, the
 *      route must 503 with a CRITICAL alert — never hand Stripe an empty price,
 *      and never silently no-op a Buy button.
 *   2. Q8. LITE is outside the credit system, so it cannot BUY credits either;
 *      selling a pack that plan can never spend takes money for nothing.
 *
 * It also pins that NOTHING is credited here — the balance moves only when the
 * paid webhook posts the TOPUP entry.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Plan } from "@prisma/client";

const session = vi.hoisted(() => ({
  userId: "u1" as string | null,
  plan: "PRO" as Plan | null,
  error: null as unknown,
}));
vi.mock("@/lib/editor/creator-session", () => ({
  requireCreatorWithPlan: vi.fn(async () => ({
    userId: session.userId,
    plan: session.plan,
    error: session.error,
  })),
}));

const guard = vi.hoisted(() => ({ response: null as unknown }));
vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: vi.fn(async () => guard.response),
}));

const mockSessionsCreate = vi.fn(async (..._a: unknown[]) => ({ id: "cs_1", url: "https://stripe.test/cs_1" }));
vi.mock("@/lib/stripe", () => ({
  stripe: { checkout: { sessions: { create: (...a: unknown[]) => mockSessionsCreate(...a) } } },
}));

vi.mock("@/lib/stripe-customer", () => ({
  getOrCreateStripeCustomer: vi.fn(async () => "cus_1"),
}));

const mockUserFindUnique = vi.fn(async (..._a: unknown[]) => ({
  id: "u1",
  email: "creator@example.com",
  name: "Creator",
  stripeCustomerId: "cus_1",
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findUnique: (...a: unknown[]) => mockUserFindUnique(...a) } },
}));

const mockRecordAlert = vi.fn(async (..._a: unknown[]) => {});
vi.mock("@/lib/alerts/record", () => ({
  recordAlert: (...a: unknown[]) => mockRecordAlert(...a),
}));

import { POST } from "../topup/route";
import { CREDIT_TOPUP_KIND, CREDIT_TOPUP_PACK_CREDITS } from "@/lib/stripe/credit-topup";

const PREV_PRICE = process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;

beforeEach(() => {
  session.userId = "u1";
  session.plan = "PRO";
  session.error = null;
  guard.response = null;
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "price_topup";
  mockSessionsCreate.mockClear();
  mockRecordAlert.mockClear();
});

function req(body: unknown = {}): NextRequest {
  return new NextRequest("http://localhost/api/credits/topup", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function call(body: unknown = {}) {
  const res = await POST(req(body));
  return { status: res.status, body: await res.json() };
}

describe("FAIL CLOSED — unconfigured price id", () => {
  it("503s with a CRITICAL alert instead of calling Stripe", async () => {
    delete process.env.STRIPE_CREDIT_TOPUP_PRICE_ID;

    const { status, body } = await call();

    expect(status).toBe(503);
    expect(body.error).toMatch(/contact support/i);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
    expect(mockRecordAlert).toHaveBeenCalledTimes(1);
    expect(mockRecordAlert.mock.calls[0][0]).toMatchObject({ severity: "CRITICAL" });

    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = PREV_PRICE ?? "price_topup";
  });

  it("treats a blank price id as unconfigured (never sends '' to Stripe)", async () => {
    process.env.STRIPE_CREDIT_TOPUP_PRICE_ID = "   ";
    const { status } = await call();
    expect(status).toBe(503);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

describe("OWNER SPEC Q8 — LITE cannot buy credits", () => {
  it.each(["LITE", "FREE", "ADMIN"] as const)("%s is refused with 403", async (plan) => {
    session.plan = plan;
    const { status } = await call();
    expect(status).toBe(403);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });
});

describe("the happy path", () => {
  it("opens a one-time session for exactly one pack and returns its URL", async () => {
    const { status, body } = await call();

    expect(status).toBe(200);
    expect(body).toMatchObject({
      url: "https://stripe.test/cs_1",
      credits: CREDIT_TOPUP_PACK_CREDITS,
    });

    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(params.mode).toBe("payment");
    expect(params.line_items).toEqual([{ price: "price_topup", quantity: 1 }]);
    // NO adjustable_quantity: what Stripe charges and what the metadata claims
    // must not be separately variable, because the webhook credits the metadata.
    expect(JSON.stringify(params)).not.toContain("adjustable_quantity");
    expect(params.metadata).toEqual({
      kind: CREDIT_TOPUP_KIND,
      userId: "u1",
      credits: String(CREDIT_TOPUP_PACK_CREDITS),
    });
  });

  /**
   * ⚠️ INVERTED 2026-08-08, NOT DELETED. `from: "editing"` used to return the
   * creator to `/editing` — the standalone edit-request board. The owner
   * retired that page ("editing shouldnt be it's own page. this should be built
   * into the plan post flow and also the auto poster slideout when I click on a
   * row"), so the surface a creator was blocked on IS the planner now. The
   * token is kept in the closed map because a browser tab holding the previous
   * bundle still sends it, and this pins WHERE it lands.
   */
  it("returns a creator who bought from the retired /editing token to the planner", async () => {
    await call({ from: "editing" });
    const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
    expect(params.success_url).toBe("http://localhost:3000/posts/create?topup=success");
    expect(params.cancel_url).toBe("http://localhost:3000/posts/create?topup=cancelled");
  });

  /**
   * The map's VALUES may never carry a query string: `success_url`/`cancel_url`
   * append `?topup=…`, so a path that already had a `?` would produce a URL
   * with two of them. Cheap to state, impossible to notice by reading.
   */
  it.each([["create"], ["editing"]])(
    "the %s return path carries no query string of its own",
    async (from) => {
      await call({ from });
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
      expect(params.success_url.split("?").length).toBe(2);
      expect(params.cancel_url.split("?").length).toBe(2);
    },
  );

  it.each([
    ["an unknown token", { from: "somewhere-else" }],
    ["an absolute URL", { from: "https://evil.test/steal" }],
    ["a path", { from: "//evil.test" }],
    ["nothing at all", {}],
  ])(
    "never lets the caller steer the Stripe redirect — %s falls back to /posts/create",
    async (_label, body) => {
      await call(body);
      const params = mockSessionsCreate.mock.calls[0][0] as Record<string, string>;
      expect(params.success_url).toBe("http://localhost:3000/posts/create?topup=success");
      expect(params.cancel_url).toBe("http://localhost:3000/posts/create?topup=cancelled");
    },
  );

  it("blocks the purchase while an admin is acting as this account", async () => {
    guard.response = new Response(JSON.stringify({ error: "blocked" }), { status: 403 });
    const res = await POST(req());
    expect(res.status).toBe(403);
    expect(mockSessionsCreate).not.toHaveBeenCalled();
  });

  it("502s (never 500) when Stripe throws", async () => {
    mockSessionsCreate.mockRejectedValueOnce(new Error("stripe down"));
    const { status, body } = await call();
    expect(status).toBe(502);
    expect(body.error).toMatch(/try again/i);
    expect(mockRecordAlert).toHaveBeenCalled();
  });
});
