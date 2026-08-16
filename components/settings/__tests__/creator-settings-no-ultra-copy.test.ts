/**
 * CreatorSettingsSections · Plan & Billing — Ultra tier purge, both halves.
 *
 * Static-source guard (see app/__tests__/landing-no-ultra-tier.test.ts for the
 * convention this mirrors).
 *
 * ═══ TWO SEPARATE PURGES, AND THIS FILE NOW COVERS BOTH ═══════════════════
 * 1. The COPY purge (owner directive 2026-07-23) removed the dedicated
 *    "Ultra: managed plan with full access — contact support to change
 *    billing." sentence. At that point the plan-comparison checks were
 *    deliberately KEPT — they were functional gates (badge colour, billing
 *    button) that never rendered the word "Ultra" to a user.
 * 2. The TIER deletion (spec Q17) removed the plan itself, so those comparisons
 *    went too: `profile?.plan === "ULTRA"` is now unrepresentable in the app's
 *    `PlanTier` union and would be a compile error, not merely dead.
 *
 * The behaviour that the copy purge cared about is unchanged and still pinned
 * below: a residual ULTRA row must never be stranded on the "Upgrade to PRO"
 * fallback, which would be actively wrong for an account that already has full
 * access. It gets there by a different route now — `planTierFromDb` maps ULTRA
 * to MAX at the boundary, so this component only ever sees MAX.
 */
import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { planTierFromDb } from "@/lib/plan-tiers";

const source = readFileSync(
  new URL("../CreatorSettingsSections.tsx", import.meta.url),
  "utf8",
);

describe("CreatorSettingsSections has no user-facing Ultra tier copy", () => {
  it("the dedicated 'Ultra: managed plan' billing sentence is gone", () => {
    expect(source).not.toContain("Ultra: managed plan");
    expect(source).not.toContain("Ultra:");
  });

  it("no ULTRA plan comparison survives anywhere in the component", () => {
    // Spec Q17: the functional gates the copy purge spared are gone too.
    expect(source).not.toMatch(/plan === "ULTRA"/);
    expect(source).not.toMatch(/\bULTRA\b/);
  });

  /**
   * ═══ INVERTED 2026-08-14 — THE ENTITLEMENT-DRIFT FIX ══════════════════════
   *
   * The two assertions below used to pin the RAW `profile?.plan` comparisons
   * that drove the "full access" sentence and the billing button. Those
   * comparisons are now the DEFECT, not the contract, so the guards are
   * inverted rather than deleted: the behaviour they protected is unchanged,
   * and the new form protects it against the specific regression that would
   * undo this fix (someone reintroducing a raw-plan read).
   *
   * WHY THE OLD FORM WAS WRONG. Registration writes `plan: "MAX"` for EVERY
   * signup (app/api/auth/register/route.ts), so `profile.plan === "MAX"` is
   * true for a trialing creator, for a creator whose trial lapsed undecided,
   * and for a paying subscriber alike. Pinned as a contract, it guaranteed
   * that every trial user was told they had "full access to all features"
   * while `proFeaturesAvailable` — the server's own answer, already honoured on
   * six other surfaces since ba532a40 — said false.
   *
   * WHAT SURVIVES UNCHANGED. The intent of both original tests:
   *   · a genuinely full-access account still gets the full-access sentence and
   *     is NOT stranded on the upgrade fallback (the copy purge's actual point,
   *     and the reason the ULTRA→MAX boundary mapping below still matters);
   *   · the billing button is NOT narrowed away from a MAX subscriber.
   * Only the PREDICATE moved — from a raw column to the server's answer.
   */
  it("the 'full access' branch keys on softwareFeaturesAvailable, not a raw plan", () => {
    // ═══ RE-POINTED 2026-08-15, NOT WEAKENED ═══════════════════════════════
    // This assertion pinned `proFeaturesAvailable` as the predicate driving
    // "full access" until the owner ruled LITE gets every SOFTWARE feature
    // ("give LITE everything except boosted") and `proFeaturesAvailable`
    // narrowed to gate only the VA-seat entitlement. The component moved onto
    // the new `softwareFeaturesAvailable` field for this branch — a raw-plan
    // comparison is still the defect the surrounding tests guard against, so
    // this regex just follows the predicate to where it actually lives now.
    expect(source).toContain("You have full access to all features.");
    expect(source).toMatch(
      /softwareFeaturesAvailable\s*\n?\s*\?\s*"You have full access to all features\."/,
    );
    // The fallback still exists, so the match above is a real branch choice
    // rather than the only string in the file. Its wording changed with the
    // fix ("Choose a plan…"), because "Upgrade to PRO" was being shown to
    // accounts whose stored plan already said MAX.
    expect(source).toContain("Choose a plan to unlock every feature.");
    // …and a trial gets its OWN sentence rather than either of the two above:
    // it is neither full access nor a plain unentitled account.
    expect(source).toContain("Free trial:");
    // 2026-08-15 — NEW: LITE gets its OWN sentence too, distinct from both
    // "full access" (it does not have boosted/editing) and the trial copy
    // above (it is not trialing, it is paying). A LITE payer landing on
    // either neighboring branch would be a silent regression of the ruling.
    expect(source).toContain(
      "Lite: every feature except boosted campaigns. Upgrade for credits to run editing and premium posting.",
    );
  });

  it("no raw-plan comparison decides entitlement anywhere in this component", () => {
    // The regression this file now exists to prevent. `profile.plan` may still
    // be TYPED and documented here, but it must never be compared to a tier.
    expect(source).not.toMatch(/profile\?\.plan === "(PRO|MAX|ADMIN|FREE)"/);
  });

  it("the billing button is gated on a real Stripe customer, not on the plan", () => {
    // A MAX SUBSCRIBER still gets it — they have a stripeCustomerId — so the
    // gate the original test protected is not narrowed. What it no longer does
    // is offer "Manage subscription" to the trialing MAX accounts that make up
    // every fresh signup, for whom POST /api/stripe/portal answers 404 "No
    // billing account found" (app/api/stripe/portal/route.ts) and the button's
    // only possible outcome was an error toast.
    expect(source).toMatch(/\{profile\?\.hasBillingAccount \? \(/);
  });

  it("a residual ULTRA row reaches this component as MAX, so it lands on 'full access'", () => {
    // THE REASON the deletion above is safe: the narrowing happens at the DB
    // boundary, not in the component. Without this the tests above would only
    // prove the string is gone, not that the account is still served correctly.
    expect(planTierFromDb("ULTRA")).toBe("MAX");
  });

  it("Connected Accounts rows truncate the handle and keep Disconnect on the row", () => {
    expect(source).toContain('data-testid="connected-account-row"');
    expect(source).toContain("truncate text-sm font-medium text-themed");
    expect(source).toContain("h-7 shrink-0 px-2 text-xs");
    expect(source).not.toMatch(
      /Connected Accounts[\s\S]{0,400}xl:grid-cols-3/,
    );

  });
});
