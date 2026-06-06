import { describe, it, expect } from "vitest";
import { isFreePortfolioPlan } from "@/lib/portfolio/entitlement";

const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000);
const PAST = new Date(Date.now() - 24 * 60 * 60 * 1000);

describe("isFreePortfolioPlan — who gets the portfolio free", () => {
  it("MAX plan is entitled", () => {
    expect(isFreePortfolioPlan({ plan: "MAX", trialEndsAt: null, adminRole: "USER" })).toBe(true);
  });

  it("ADMIN plan is entitled", () => {
    expect(isFreePortfolioPlan({ plan: "ADMIN", trialEndsAt: null, adminRole: "USER" })).toBe(true);
  });

  it("ADMIN role is entitled regardless of plan", () => {
    expect(isFreePortfolioPlan({ plan: "FREE", trialEndsAt: null, adminRole: "ADMIN" })).toBe(true);
    expect(isFreePortfolioPlan({ plan: "PRO", trialEndsAt: null, adminRole: "ADMIN" })).toBe(true);
  });

  it("an active registration trial resolves to MAX → entitled", () => {
    expect(isFreePortfolioPlan({ plan: "FREE", trialEndsAt: FUTURE, adminRole: "USER" })).toBe(true);
  });

  it("FREE (no/expired trial) is NOT entitled — normal $50 flow", () => {
    expect(isFreePortfolioPlan({ plan: "FREE", trialEndsAt: null, adminRole: "USER" })).toBe(false);
    expect(isFreePortfolioPlan({ plan: "FREE", trialEndsAt: PAST, adminRole: "USER" })).toBe(false);
  });

  it("PRO is NOT entitled — pays the $50 one-time", () => {
    expect(isFreePortfolioPlan({ plan: "PRO", trialEndsAt: null, adminRole: "USER" })).toBe(false);
  });

  it("REVIEWER role does not grant entitlement on its own", () => {
    expect(isFreePortfolioPlan({ plan: "FREE", trialEndsAt: null, adminRole: "REVIEWER" })).toBe(false);
  });
});
