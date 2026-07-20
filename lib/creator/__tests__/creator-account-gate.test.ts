/**
 * Unit tests for the dual-account creator-opt-in AUTHORITY (pure):
 *   - canCreateCreatorAccount — WHO may enable (role gate, fail closed),
 *   - decideCreatorPlacement  — WHAT plan an allowed enable lands on.
 *
 * Owner directive: "only managers and owners, the editors and VAs dont allow
 * them to create creator accounts"; a qualifying non-payer is placed on the
 * PERMANENT MAX plan, a real payer's billing is never touched, and an
 * operator-provisioned row is never downgraded.
 */
import { describe, it, expect } from "vitest";
import {
  canCreateCreatorAccount,
  CREATOR_ENABLE_ROLES,
  decideCreatorPlacement,
  type CreatorPlacementSnapshot,
} from "../creator-account-gate";

function snapshot(
  overrides: Partial<CreatorPlacementSnapshot> = {},
): CreatorPlacementSnapshot {
  return {
    plan: "FREE",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    ...overrides,
  };
}

const FUTURE = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
const PAST = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

describe("canCreateCreatorAccount — ALLOW org owner + MANAGER/OWNER seats", () => {
  it("allows the org owner (role BRAND) with no memberships", () => {
    expect(canCreateCreatorAccount("BRAND", [])).toBe(true);
  });

  it("allows a MANAGER team seat", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "MANAGER" }])).toBe(true);
  });

  it("allows an OWNER team seat (delegated owner on a separate org)", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "OWNER" }])).toBe(true);
  });

  it("allows when ANY membership is MANAGER/OWNER (mixed roster)", () => {
    expect(
      canCreateCreatorAccount("CREATOR", [{ role: "VA" }, { role: "MANAGER" }]),
    ).toBe(true);
  });
});

describe("canCreateCreatorAccount — REJECT editors / VAs / unknown (fail closed)", () => {
  it("rejects an EDITOR seat", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "EDITOR" }])).toBe(false);
  });

  it("rejects a HEAD_EDITOR seat", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "HEAD_EDITOR" }])).toBe(
      false,
    );
  });

  it("rejects a VA seat", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "VA" }])).toBe(false);
  });

  it("rejects a member with NO memberships and a non-BRAND role", () => {
    expect(canCreateCreatorAccount("CREATOR", [])).toBe(false);
    expect(canCreateCreatorAccount("VA", [])).toBe(false);
  });

  it("rejects an unknown/garbage role string (fail closed)", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "SUPERUSER" }])).toBe(
      false,
    );
    expect(canCreateCreatorAccount(undefined, [])).toBe(false);
    expect(canCreateCreatorAccount(null, [])).toBe(false);
  });

  it("is CASE-EXACT: lower-case 'manager'/'owner' do NOT qualify", () => {
    expect(canCreateCreatorAccount("CREATOR", [{ role: "manager" }])).toBe(false);
    expect(canCreateCreatorAccount("CREATOR", [{ role: "owner" }])).toBe(false);
    // and lower-case 'brand' is not the owner role.
    expect(canCreateCreatorAccount("brand", [])).toBe(false);
  });

  it("exposes exactly {MANAGER, OWNER} as the enable roles", () => {
    expect([...CREATOR_ENABLE_ROLES].sort()).toEqual(["MANAGER", "OWNER"]);
  });
});

describe("decideCreatorPlacement — place-max (qualifying non-payer)", () => {
  it("FREE, no sub → place-max", () => {
    expect(decideCreatorPlacement(snapshot({ plan: "FREE" }))).toEqual({
      kind: "place-max",
    });
  });

  it("MAX on an ACTIVE trial with no sub → place-max (make it permanent)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", trialEndsAt: FUTURE, stripeSubscriptionId: null }),
      ),
    ).toEqual({ kind: "place-max" });
  });

  it("MAX lapsed + undecided with no sub (the gap case) → place-max", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
      ),
    ).toEqual({ kind: "place-max" });
  });
});

describe("decideCreatorPlacement — billing-untouched (real Stripe payer)", () => {
  it("PRO with a real sub_ → billing-untouched", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "PRO", stripeSubscriptionId: "sub_realStripe" }),
      ),
    ).toEqual({ kind: "billing-untouched" });
  });

  it("MAX with a real sub_ → billing-untouched (never rewrite a payer)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", stripeSubscriptionId: "sub_maxPayer" }),
      ),
    ).toEqual({ kind: "billing-untouched" });
  });
});

describe("decideCreatorPlacement — already-provisioned (never downgrade/clobber)", () => {
  it("MAX anchored by the dual-account sentinel → already-provisioned (idempotent)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", stripeSubscriptionId: "dual-account-max" }),
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("admin-override sentinel (any plan) → already-provisioned (don't clobber the comp)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "PRO", stripeSubscriptionId: "admin-override" }),
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("ULTRA with no sub → already-provisioned (operator tier, never downgraded)", () => {
    expect(
      decideCreatorPlacement(snapshot({ plan: "ULTRA", stripeSubscriptionId: null })),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("ADMIN with no sub → already-provisioned", () => {
    expect(
      decideCreatorPlacement(snapshot({ plan: "ADMIN", stripeSubscriptionId: null })),
    ).toEqual({ kind: "already-provisioned" });
  });
});
