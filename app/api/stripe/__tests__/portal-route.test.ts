/**
 * POST /api/stripe/portal — the other half of the plan-transition split.
 *
 * Checkout sells UPGRADES in place and refuses every step down with
 * `nextHref: "/billing"`. This route is what /billing actually opens. Two
 * things it must not regress:
 *   1. `return_url` is `/billing`, not `/dashboard` — the customer came from
 *      the page that shows where they stand.
 *   2. A `flow_data` Stripe rejection (portal config missing the capability)
 *      retries as a plain portal open. Failing closed here recreates the
 *      original dead end: a control that leads nowhere.
 *
 * Every Stripe call is a fake. Nothing in this file may reach the network.
 *
 * Callers: vitest only. Affected API: POST /api/stripe/portal.
 * No data-file I/O. User: "NEW JOB: plan transitions / billing 404 from
 * HANDOFF-V2.md. Implement that only."
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

vi.mock("@/lib/admin/impersonation", () => ({
  guardAdminImpersonation: async () => null,
}));

const mockUserFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: (...args: unknown[]) => mockUserFindUnique(...args) },
  },
}));

const mockPortalCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    billingPortal: {
      sessions: { create: (...args: unknown[]) => mockPortalCreate(...args) },
    },
  },
}));

vi.mock("@/lib/plan", () => ({
  isRealStripeSubscriptionId: (id: string | null | undefined) =>
    typeof id === "string" && id.startsWith("sub_"),
}));

import { POST } from "../portal/route";

function req(body?: unknown): NextRequest {
  return new NextRequest("http://localhost/api/stripe/portal", {
    method: "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXTAUTH_URL = "http://localhost:3000";
  mockRequireSession.mockResolvedValue({ userId: "u1", error: null });
  mockUserFindUnique.mockResolvedValue({
    id: "u1",
    stripeCustomerId: "cus_1",
    stripeSubscriptionId: "sub_1",
  });
  mockPortalCreate.mockResolvedValue({ url: "https://stripe.test/portal" });
});

describe("POST /api/stripe/portal", () => {
  it("returns 404 when the user has no Stripe customer", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      stripeCustomerId: null,
      stripeSubscriptionId: null,
    });

    const res = await POST(req());
    expect(res.status).toBe(404);
    expect(mockPortalCreate).not.toHaveBeenCalled();
  });

  it("opens a plain portal whose return_url is /billing, not /dashboard", async () => {
    const res = await POST(req());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("https://stripe.test/portal");
    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
    });
  });

  it("deep-links an update flow onto the live subscription", async () => {
    await POST(req({ flow: "update" }));

    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
      flow_data: {
        type: "subscription_update",
        subscription_update: { subscription: "sub_1" },
      },
    });
  });

  it("deep-links a cancel flow onto the live subscription", async () => {
    await POST(req({ flow: "cancel" }));

    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
      flow_data: {
        type: "subscription_cancel",
        subscription_cancel: { subscription: "sub_1" },
      },
    });
  });

  it("retries WITHOUT flow_data when Stripe rejects the deep link", async () => {
    mockPortalCreate
      .mockRejectedValueOnce(new Error("subscription_update is not enabled"))
      .mockResolvedValueOnce({ url: "https://stripe.test/portal-plain" });

    const res = await POST(req({ flow: "update" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.url).toBe("https://stripe.test/portal-plain");
    expect(mockPortalCreate).toHaveBeenCalledTimes(2);
    expect(mockPortalCreate).toHaveBeenLastCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
    });
  });

  it("does not send flow_data when there is no real subscription to point at", async () => {
    mockUserFindUnique.mockResolvedValue({
      id: "u1",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: null,
    });

    await POST(req({ flow: "update" }));

    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
    });
  });

  it("treats an unparseable body as a plain portal open, not a 400", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/stripe/portal", {
        method: "POST",
        body: "not-json",
      }),
    );

    expect(res.status).toBe(200);
    expect(mockPortalCreate).toHaveBeenCalledWith({
      customer: "cus_1",
      return_url: "http://localhost:3000/billing",
    });
  });
});
