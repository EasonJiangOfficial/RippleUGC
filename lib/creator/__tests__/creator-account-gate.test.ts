/**
 * Unit tests for the dual-account creator-opt-in AUTHORITY (pure):
 *   - canCreateCreatorAccount — WHO may enable (role gate, fail closed),
 *   - decideCreatorPlacement  — WHAT plan an allowed enable lands on.
 *
 * Owner directive: "only managers and owners, the editors and VAs dont allow
 * them to create creator accounts"; a qualifying non-payer is placed on the
 * PERMANENT MAX plan, a real payer's billing is never touched, an
 * operator-provisioned row is never downgraded, and a row the anti-trial-
 * recycle rail acted against (recycleTainted) is enabled FLAG-ONLY — never
 * handed the permanent MAX the rail's revoked trial was weaker than.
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
/** No recycle taint — the common case for every pre-existing scenario. */
const CLEAN = { recycleTainted: false } as const;
const TAINTED = { recycleTainted: true } as const;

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
    expect(decideCreatorPlacement(snapshot({ plan: "FREE" }), CLEAN)).toEqual({
      kind: "place-max",
    });
  });

  it("MAX on an ACTIVE trial with no sub → place-max (make it permanent)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", trialEndsAt: FUTURE, stripeSubscriptionId: null }),
        CLEAN,
      ),
    ).toEqual({ kind: "place-max" });
  });

  it("MAX lapsed + undecided with no sub (the gap case) → place-max", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
        CLEAN,
      ),
    ).toEqual({ kind: "place-max" });
  });

  it("DEAD-END RESIDUE: FREE + dual-account sentinel (effective FREE) → place-max, NOT already-provisioned", () => {
    // A recycle demotion used to leave {plan FREE, sentinel intact}. Classifying
    // that as "already-provisioned" reported maxGranted=true for a FREE outcome
    // and stranded the user with no self-serve path back to MAX.
    expect(
      decideCreatorPlacement(
        snapshot({
          plan: "FREE",
          stripeSubscriptionId: "dual-account-max",
          trialDecisionMade: true,
        }),
        CLEAN,
      ),
    ).toEqual({ kind: "place-max" });
  });

  it("FREE + admin-override sentinel (effective FREE) → place-max (residue, not a live comp)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({
          plan: "FREE",
          stripeSubscriptionId: "admin-override",
          trialDecisionMade: true,
        }),
        CLEAN,
      ),
    ).toEqual({ kind: "place-max" });
  });
});

describe("decideCreatorPlacement — billing-untouched (real Stripe payer)", () => {
  it("PRO with a real sub_ → billing-untouched", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "PRO", stripeSubscriptionId: "sub_realStripe" }),
        CLEAN,
      ),
    ).toEqual({ kind: "billing-untouched" });
  });

  it("MAX with a real sub_ → billing-untouched (never rewrite a payer)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", stripeSubscriptionId: "sub_maxPayer" }),
        CLEAN,
      ),
    ).toEqual({ kind: "billing-untouched" });
  });
});

describe("decideCreatorPlacement — already-provisioned (never downgrade/clobber)", () => {
  it("MAX anchored by the dual-account sentinel → already-provisioned (idempotent)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", stripeSubscriptionId: "dual-account-max" }),
        CLEAN,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("admin-override sentinel on a NON-FREE effective plan → already-provisioned (don't clobber the comp)", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "PRO", stripeSubscriptionId: "admin-override" }),
        CLEAN,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("a residual ULTRA row with the operator sentinel → already-provisioned", () => {
    // Spec Q17 deleted the tier: ULTRA no longer sits beside ADMIN as an
    // operator tier, it narrows to MAX. A MAX row is durable ONLY when it has a
    // subscription anchor, which is exactly what the migration's step-1 sentinel
    // stamp provides — so the re-homed grant is still never downgraded.
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "ULTRA", stripeSubscriptionId: "admin-override" }),
        CLEAN,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("ADMIN with no sub → already-provisioned", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "ADMIN", stripeSubscriptionId: null }),
        CLEAN,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });
});

describe("decideCreatorPlacement — recycle-denied (the anti-trial-recycle rail outranks placement)", () => {
  it("FREE, no sub, TAINTED → recycle-denied (never place-max)", () => {
    expect(decideCreatorPlacement(snapshot({ plan: "FREE" }), TAINTED)).toEqual({
      kind: "recycle-denied",
    });
  });

  it("rail-demotion residue {FREE + dual-account sentinel}, TAINTED → recycle-denied", () => {
    expect(
      decideCreatorPlacement(
        snapshot({
          plan: "FREE",
          stripeSubscriptionId: "dual-account-max",
          trialDecisionMade: true,
        }),
        TAINTED,
      ),
    ).toEqual({ kind: "recycle-denied" });
  });

  it("MAX lapsed + undecided (the gap case), TAINTED → recycle-denied", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
        TAINTED,
      ),
    ).toEqual({ kind: "recycle-denied" });
  });

  it("taint NEVER blocks a real payer's enable → billing-untouched", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "PRO", stripeSubscriptionId: "sub_realStripe" }),
        TAINTED,
      ),
    ).toEqual({ kind: "billing-untouched" });
  });

  it("taint NEVER downgrades an existing MAX+sentinel grant → already-provisioned", () => {
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "MAX", stripeSubscriptionId: "dual-account-max" }),
        TAINTED,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("taint NEVER touches the ADMIN operator tier → already-provisioned", () => {
    expect(
      decideCreatorPlacement(snapshot({ plan: "ADMIN" }), TAINTED),
    ).toEqual({ kind: "already-provisioned" });
  });

  it("taint NEVER downgrades a re-homed ULTRA grant (sentinel-anchored) → already-provisioned", () => {
    // Post-Q17 the row reads MAX + 'admin-override'. Same protection, reached
    // through the sentinel branch instead of a dedicated operator-tier branch.
    expect(
      decideCreatorPlacement(
        snapshot({ plan: "ULTRA", stripeSubscriptionId: "admin-override" }),
        TAINTED,
      ),
    ).toEqual({ kind: "already-provisioned" });
  });
});
