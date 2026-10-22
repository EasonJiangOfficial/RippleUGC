/**
 * GET /api/cron/subscription-price-restore — service auth and the dry-run
 * default. The job itself is pinned in
 * lib/stripe/__tests__/subscription-price-restore.test.ts; this pins the door.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const stripe = vi.hoisted(() => ({
  list: vi.fn(),
  update: vi.fn(),
  retrieve: vi.fn(),
}));
vi.hoisted(() => {
  process.env.STRIPE_PRICE_MONTHLY = "price_pro_69";
  process.env.STRIPE_PRICE_YEARLY = "price_pro_588";
  process.env.STRIPE_PRICE_MAX_MONTHLY = "price_max_99";
  process.env.STRIPE_PRICE_MAX_YEARLY = "price_max_948";
});
vi.mock("@/lib/stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stripe")>()),
  getStripe: () => ({
    subscriptions: { list: stripe.list, update: stripe.update },
    prices: { retrieve: stripe.retrieve },
  }),
}));

const alerts = vi.hoisted(() => ({ record: vi.fn(async (..._a: unknown[]) => {}) }));
vi.mock("@/lib/alerts/record", () => ({ recordAlert: (...a: unknown[]) => alerts.record(...a) }));

import { GET } from "../route";

const secret = "synthetic-cron-secret-for-tests-only";
const request = (authorization?: string) =>
  new NextRequest("https://example.test/api/cron/subscription-price-restore", {
    headers: authorization ? { authorization } : {},
  });

const AMOUNTS: Record<string, [number, "month" | "year"]> = {
  price_pro_69: [6900, "month"],
  price_pro_588: [58800, "year"],
  price_max_99: [9900, "month"],
  price_max_948: [94800, "year"],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("CRON_SECRET", secret);
  vi.spyOn(console, "log").mockImplementation(() => {});
  stripe.retrieve.mockImplementation(async (id: string) => ({
    id,
    active: true,
    unit_amount: AMOUNTS[id][0],
    recurring: { interval: AMOUNTS[id][1] },
  }));
  stripe.list.mockImplementation(async ({ status }: { status: string }) => ({
    data:
      status === "active"
        ? [
            {
              id: "sub_1",
              customer: "cus_1",
              status: "active",
              items: {
                data: [
                  {
                    id: "si_1",
                    price: { id: "price_v2_pro_149", unit_amount: 14900, recurring: { interval: "month" } },
                  },
                ],
              },
            },
          ]
        : [],
    has_more: false,
  }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("no auth (or a wrong secret) is a 401 and touches no Stripe", async () => {
  for (const header of [undefined, "Bearer wrong", `Basic ${secret}`]) {
    expect((await GET(request(header))).status).toBe(401);
  }
  vi.stubEnv("CRON_SECRET", "");
  expect((await GET(request(`Bearer ${secret}`))).status).toBe(401);
  expect(stripe.retrieve).not.toHaveBeenCalled();
  expect(stripe.list).not.toHaveBeenCalled();
  expect(stripe.update).not.toHaveBeenCalled();
});

it("authorized with SUBSCRIPTION_PRICE_RESTORE_ENABLED unset is a dry run: it counts, it never writes", async () => {
  const response = await GET(request(`Bearer ${secret}`));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(body).toMatchObject({ status: "completed", mode: "dry-run", toSwap: 1, swapped: 0 });
  expect(stripe.update).not.toHaveBeenCalled();
  // Counts only: no customer id leaves through the body.
  expect(JSON.stringify(body)).not.toContain("cus_1");
});

it("a retired-price subscription the job can never move is counted apart and alerted (review m4)", async () => {
  stripe.list.mockImplementation(async ({ status }: { status: string }) => ({
    data:
      status === "active"
        ? [{
            id: "sub_sched", customer: "cus_9", status: "active", schedule: "sub_sched_1",
            items: { data: [{ id: "si_9", price: { id: "price_v2_pro_149", unit_amount: 14900, recurring: { interval: "month" } } }] },
          }]
        : [],
    has_more: false,
  }));
  vi.spyOn(console, "error").mockImplementation(() => {});

  const response = await GET(request(`Bearer ${secret}`));
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body).toMatchObject({ toSwap: 0, skipped: 1, needsManual: 1 });
  expect(alerts.record).toHaveBeenCalledTimes(1);
  expect(alerts.record.mock.calls[0][0]).toMatchObject({
    severity: "WARN",
    code: "STRIPE_PRICE_RESTORE_NEEDS_MANUAL",
    context: { subscriptions: [{ subscriptionId: "sub_sched", reason: "has a subscription schedule" }] },
  });
  expect(JSON.stringify(body)).not.toContain("cus_9");
});

it("no stuck subscription, no alert", async () => {
  await GET(request(`Bearer ${secret}`));
  expect(alerts.record).not.toHaveBeenCalled();
});

it("authorized and enabled applies the swap", async () => {
  vi.stubEnv("SUBSCRIPTION_PRICE_RESTORE_ENABLED", "true");
  stripe.update.mockResolvedValue({});

  const body = await (await GET(request(`Bearer ${secret}`))).json();

  expect(body).toMatchObject({ mode: "enabled", swapped: 1, failed: 0 });
  expect(stripe.update).toHaveBeenCalledTimes(1);
});

it("a misconfigured target is a 503 'aborted', never a write", async () => {
  vi.stubEnv("SUBSCRIPTION_PRICE_RESTORE_ENABLED", "true");
  stripe.retrieve.mockImplementation(async (id: string) => ({
    id,
    active: true,
    unit_amount: 1,
    recurring: { interval: "month" },
  }));

  const response = await GET(request(`Bearer ${secret}`));

  expect(response.status).toBe(503);
  expect((await response.json()).status).toBe("aborted");
  expect(stripe.update).not.toHaveBeenCalled();
});

it("a Stripe outage is a bare 503 with no error body", async () => {
  stripe.retrieve.mockRejectedValue(new Error("sk_live_secret leaked in a message"));
  vi.spyOn(console, "error").mockImplementation(() => {});

  const response = await GET(request(`Bearer ${secret}`));

  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: "unavailable" });
});
