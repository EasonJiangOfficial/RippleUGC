/**
 * S3 — out-of-order Stripe events must NOT resurrect canceled paid access.
 *
 * Stripe retries deliveries OUT OF ORDER for up to 3 days. A delayed OLDER
 * `customer.subscription.updated`/`created` carrying a stale "active" snapshot
 * can arrive AFTER a `customer.subscription.deleted` already downgraded the user
 * to FREE. Acting on the stale snapshot would restore PRO/MAX with a dead sub id.
 *
 * The fix retrieves the LIVE subscription in the created + updated(active) lanes
 * and branches on its CURRENT status. These tests pin:
 *   - stale updated(active) + live=canceled → NO plan/pointer write;
 *   - live=active → activates;
 *   - created lane, same;
 *   - the deleted → stale-updated(active) replay sequence leaves the user FREE;
 *   - resource_missing on the live retrieve → no-op (never crash / resurrect).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockConstructEvent = vi.fn();
const mockSubRetrieve = vi.fn();
const mockPlanForPriceId = vi.fn();
vi.mock("@/lib/stripe", () => ({
  isWarmupPriceId: () => false,
  planForPriceId: (...args: unknown[]) => mockPlanForPriceId(...args),
  stripe: {
    webhooks: {
      constructEvent: (...args: unknown[]) => mockConstructEvent(...args),
    },
    subscriptions: {
      retrieve: (...args: unknown[]) => mockSubRetrieve(...args),
    },
  },
}));

const mockUserFindMany = vi.fn();
const mockUserUpdate = vi.fn();
const mockUserUpdateMany = vi.fn();
const mockStripeEventUpsert = vi.fn();
const mockStripeEventUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findFirst: vi.fn(),
      findMany: (...args: unknown[]) => mockUserFindMany(...args),
      update: (...args: unknown[]) => mockUserUpdate(...args),
      updateMany: (...args: unknown[]) => mockUserUpdateMany(...args),
    },
    stripeEvent: {
      upsert: (...args: unknown[]) => mockStripeEventUpsert(...args),
      update: (...args: unknown[]) => mockStripeEventUpdate(...args),
    },
  },
}));

vi.mock("@/lib/portfolio/lifecycle", () => ({ markPaid: vi.fn() }));
vi.mock("@/lib/portfolio/queue", () => ({ enqueuePortfolioJob: vi.fn() }));
const mockRecordAlert = vi.fn();
vi.mock("@/lib/alerts/record", async () =>
  (await import("@/__tests__/helpers/alerts-record-mock")).alertsRecordMock({
    recordAlert: (...args: unknown[]) => mockRecordAlert(...args),
  }),
);
const mockRestoreCampaigns = vi.fn();
vi.mock("@/lib/campaign-archive", () => ({
  restoreCampaignsOnUpgrade: (...args: unknown[]) =>
    mockRestoreCampaigns(...args),
}));

import { POST } from "../route";

function makeReq(body: string): NextRequest {
  const headers = new Headers();
  headers.set("stripe-signature", "sig");
  return new NextRequest("https://example.com/api/stripe/webhook", {
    method: "POST",
    headers,
    body,
  });
}

/** A downgraded creator: plan already FREE after a subscription.deleted. */
const freeUser = { id: "u_free", plan: "FREE", stripeCustomerId: "cus_1" };

/** The event snapshot for a stale updated(active)/created(active) retry. */
function subEvent(type: string, id: string) {
  return {
    id,
    type,
    data: {
      object: {
        id: "sub_stale",
        customer: "cus_1",
        status: "active", // STALE — the live sub may be canceled by now
        cancel_at: null,
        created: 1_700_000_000,
        items: { data: [{ price: { id: "price_pro_monthly" } }] },
      },
    },
  };
}

const liveActiveSub = {
  id: "sub_stale",
  customer: "cus_1",
  status: "active",
  cancel_at: null,
  created: 1_700_000_000,
  items: { data: [{ price: { id: "price_pro_monthly" } }] },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
  mockStripeEventUpsert.mockResolvedValue({ id: "ledger_1", succeeded: false });
  mockStripeEventUpdate.mockResolvedValue({});
  mockPlanForPriceId.mockReturnValue("PRO");
  mockUserFindMany.mockResolvedValue([freeUser]);
  mockUserUpdate.mockResolvedValue({});
  mockUserUpdateMany.mockResolvedValue({ count: 0 });
  mockRestoreCampaigns.mockResolvedValue(undefined);
});

describe("customer.subscription.updated — stale active snapshot", () => {
  it("live=canceled → NO plan/pointer write (the dead sub can't resurrect PRO)", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.updated", "evt_stale_upd"),
    );
    // The event says active, but the LIVE sub is canceled (a since-canceled sub
    // whose older updated(active) is being retried out of order).
    mockSubRetrieve.mockResolvedValue({ ...liveActiveSub, status: "canceled" });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockSubRetrieve).toHaveBeenCalledWith("sub_stale");
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });

  it("live=active → activates (a genuine active sub still grants PRO)", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.updated", "evt_live_upd"),
    );
    mockSubRetrieve.mockResolvedValue(liveActiveSub);
    mockUserFindMany.mockResolvedValue([{ id: "u_free", plan: "FREE" }]);

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          plan: "PRO",
          stripeSubscriptionId: "sub_stale",
        }),
      }),
    );
  });

  it("live retrieve resource_missing → no-op (the sub is gone, never crash)", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.updated", "evt_missing_upd"),
    );
    mockSubRetrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription: sub_stale"), {
        code: "resource_missing",
      }),
    );

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).not.toHaveBeenCalled();
  });
});

describe("customer.subscription.created — stale active snapshot", () => {
  it("live=canceled → NO write", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.created", "evt_stale_created"),
    );
    mockSubRetrieve.mockResolvedValue({ ...liveActiveSub, status: "canceled" });

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("live=active → activates", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.created", "evt_live_created"),
    );
    mockSubRetrieve.mockResolvedValue(liveActiveSub);
    mockUserFindMany.mockResolvedValue([{ id: "u_free", plan: "FREE" }]);

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ plan: "PRO" }),
      }),
    );
  });

  it("live retrieve resource_missing → no-op", async () => {
    mockConstructEvent.mockReturnValue(
      subEvent("customer.subscription.created", "evt_missing_created"),
    );
    mockSubRetrieve.mockRejectedValue(
      Object.assign(new Error("gone"), { code: "resource_missing" }),
    );

    const res = await POST(makeReq("{}"));

    expect(res.status).toBe(200);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });
});

describe("the deleted → stale-updated(active) replay sequence leaves the user FREE", () => {
  it("second (stale) updated(active) after a deleted downgrade re-activates NOTHING", async () => {
    // Event 1: subscription.deleted → deactivatePro downgrades to FREE (count 1).
    mockConstructEvent.mockReturnValueOnce({
      id: "evt_seq_deleted",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_stale", customer: "cus_1", status: "canceled" } },
    });
    mockUserFindMany.mockResolvedValueOnce([{ id: "u_free" }]);
    mockUserUpdateMany.mockResolvedValueOnce({ count: 1 });

    const res1 = await POST(makeReq("{}"));
    expect(res1.status).toBe(200);
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1); // the downgrade landed

    // Event 2: the OLDER updated(active) is retried out of order. Its snapshot
    // says active, but the LIVE sub is canceled → NO re-activation.
    mockConstructEvent.mockReturnValueOnce(
      subEvent("customer.subscription.updated", "evt_seq_stale"),
    );
    mockSubRetrieve.mockResolvedValue({ ...liveActiveSub, status: "canceled" });

    const res2 = await POST(makeReq("{}"));
    expect(res2.status).toBe(200);
    // The user stays FREE: no activatePro write, no further downgrade write.
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockUserUpdateMany).toHaveBeenCalledTimes(1); // still just the first
  });
});
