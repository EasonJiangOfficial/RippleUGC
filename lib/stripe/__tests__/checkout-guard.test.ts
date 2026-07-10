/**
 * Unit tests for assertSelfServePlanCheckoutAllowed (B1) — the single
 * self-serve PLAN checkout eligibility gate shared by app/api/stripe/checkout
 * and the pricing-decision pro/max routes.
 */
import { describe, it, expect } from "vitest";
import { assertSelfServePlanCheckoutAllowed } from "../checkout-guard";

describe("assertSelfServePlanCheckoutAllowed", () => {
  it("returns a 400 NextResponse for an ULTRA user", async () => {
    const res = assertSelfServePlanCheckoutAllowed({ plan: "ULTRA" });
    expect(res).not.toBeNull();
    expect(res?.status).toBe(400);
    const body = await res!.json();
    expect(body.error).toMatch(/managed plan|contact support/i);
  });

  it.each(["FREE", "PRO", "MAX", "ADMIN"])(
    "returns null (checkout allowed) for a %s user",
    (plan) => {
      expect(assertSelfServePlanCheckoutAllowed({ plan })).toBeNull();
    },
  );
});
