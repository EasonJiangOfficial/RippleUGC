/**
 * Tests for getOrCreateStripeCustomer — the stale-customer self-heal that fixes
 * "Could not start checkout" (No such customer) on the trial-decision page.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRetrieve = vi.fn();
const mockCreate = vi.fn();
vi.mock("@/lib/stripe", () => ({
  stripe: {
    customers: {
      retrieve: (...a: unknown[]) => mockRetrieve(...a),
      create: (...a: unknown[]) => mockCreate(...a),
    },
  },
}));

const mockUserUpdate = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { update: (...a: unknown[]) => mockUserUpdate(...a) } },
}));

import { getOrCreateStripeCustomer } from "@/lib/stripe-customer";

const baseUser = {
  id: "u1",
  email: "creator@test.com",
  name: "Creator",
  stripeCustomerId: null as string | null,
};

function resourceMissing(): Error & { code: string } {
  return Object.assign(new Error("No such customer: cus_stale"), {
    code: "resource_missing",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUserUpdate.mockResolvedValue({});
  mockCreate.mockResolvedValue({ id: "cus_new" });
});

describe("getOrCreateStripeCustomer", () => {
  it("reuses a valid existing customer (no create, no retrieve-recreate)", async () => {
    mockRetrieve.mockResolvedValue({ id: "cus_ok", deleted: undefined });
    const id = await getOrCreateStripeCustomer({
      ...baseUser,
      stripeCustomerId: "cus_ok",
    });
    expect(id).toBe("cus_ok");
    expect(mockRetrieve).toHaveBeenCalledWith("cus_ok");
    expect(mockCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it("recreates + persists when the stored customer is MISSING (resource_missing)", async () => {
    mockRetrieve.mockRejectedValue(resourceMissing());
    const id = await getOrCreateStripeCustomer({
      ...baseUser,
      stripeCustomerId: "cus_stale",
    });
    expect(id).toBe("cus_new");
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { stripeCustomerId: "cus_new" },
    });
  });

  it("recreates when the stored customer is DELETED on Stripe", async () => {
    mockRetrieve.mockResolvedValue({ id: "cus_del", deleted: true });
    const id = await getOrCreateStripeCustomer({
      ...baseUser,
      stripeCustomerId: "cus_del",
    });
    expect(id).toBe("cus_new");
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
  });

  it("creates a customer when the user has none (no retrieve)", async () => {
    const id = await getOrCreateStripeCustomer({
      ...baseUser,
      stripeCustomerId: null,
    });
    expect(id).toBe("cus_new");
    expect(mockRetrieve).not.toHaveBeenCalled();
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { stripeCustomerId: "cus_new" },
    });
  });

  it("rethrows a TRANSIENT retrieve error — never masks an outage with a recreate", async () => {
    mockRetrieve.mockRejectedValue(
      Object.assign(new Error("Stripe down"), { code: "api_error" }),
    );
    await expect(
      getOrCreateStripeCustomer({ ...baseUser, stripeCustomerId: "cus_live" }),
    ).rejects.toThrow("Stripe down");
    // No silent duplicate customer for a transient failure.
    expect(mockCreate).not.toHaveBeenCalled();
  });
});
