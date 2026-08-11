/**
 * V2: the free-plan retirement gate (needsFreePlanUpgrade, lib/trial-gate.ts)
 * must fire identically for a user who signed in via CredentialsProvider and
 * one who signed in via GoogleProvider (lib/auth.ts) — the owner's ruling
 * applies "when they log in", not "when they log in with a password".
 *
 * There is no per-request auth-method branch to unit-test here because the
 * seam is architected to have none:
 *
 *   1. `requireSession()` (lib/session.ts) reads ONLY `session.user.id` off
 *      the NextAuth session. It never inspects `account`/`provider`.
 *   2. `getPlanStatus(userId)` (lib/plan.ts) re-reads `plan`/`trialEndsAt`
 *      fresh from the DB by that bare userId, and computes `needsDecision`
 *      (which now includes `needsFreePlanUpgrade`) from those columns alone.
 *   3. `TrialGate` (components/layout/TrialGate.tsx), the client that
 *      force-redirects to /pricing/decide, reads only `needsDecision` off the
 *      GET /api/user/plan JSON body — it has never read a provider either
 *      (see __tests__/components/TrialGate.component.test.tsx, whose session
 *      mock carries only `{ role: "CREATOR" }`, no provider field at all).
 *
 * This file pins that structural fact so a future change can't quietly wire
 * a provider check into the middle of the gate without this test noticing.
 * It complements (does not replace) the behavioural coverage in
 * lib/__tests__/trial-gate.test.ts and lib/__tests__/plan-effective-status-edge-cases.test.ts.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it, expect } from "vitest";

const REPO_ROOT = resolve(__dirname, "../..");
const readRepo = (p: string) => readFileSync(join(REPO_ROOT, p), "utf8");

describe("free-plan gate is auth-method-agnostic (credentials AND Google OAuth)", () => {
  it("requireSession() resolves a bare userId only — no provider/account read", () => {
    const src = readRepo("lib/session.ts");
    expect(src).not.toMatch(/account\.provider/);
    expect(src).not.toMatch(/["']google["']/);
    expect(src).not.toMatch(/["']credentials["']/);
    // The one thing it DOES read off the session.
    expect(src).toMatch(/session\.user/);
  });

  it("getPlanStatus() takes only a userId and never branches on how the user authenticated", () => {
    const src = readRepo("lib/plan.ts");
    expect(src).toMatch(/export async function getPlanStatus\(userId: string\)/);
    expect(src).not.toMatch(/account\.provider/);
    expect(src).not.toMatch(/["']google["']/i);
  });

  it("lib/auth.ts wires BOTH providers through the same unconditional jwt token.id assignment", () => {
    // Both CredentialsProvider and GoogleProvider flow through the same
    // `if (user) { token.id = user.id; ... }` block in the jwt callback (plus
    // one belt-and-suspenders `if (account && user)` re-assignment that fires
    // on every sign-in regardless of provider) — there is no
    // `account.provider === "google" ? ... : ...` branch anywhere that could
    // shape the id/session differently per provider.
    const src = readRepo("lib/auth.ts");
    expect(src).toContain("GoogleProvider(");
    expect(src).toContain("CredentialsProvider(");
    expect(src).toContain("token.id = user.id;");
    // The only provider-conditional branch in the whole callback set is the
    // Google-linking DB work in `signIn` — it never touches `token.id`, and
    // never appears anywhere near a `token.id =` assignment.
    expect(src).not.toMatch(/provider === "google"[\s\S]{0,400}token\.id\s*=/);
  });

  it("needsFreePlanUpgrade itself takes no auth/provider input at all", () => {
    // Its whole signature is { plan, trialEndsAt } — structurally incapable
    // of treating a Google-authenticated row differently from a
    // credentials-authenticated one, since neither is in scope.
    const src = readRepo("lib/trial-gate.ts");
    expect(src).toMatch(
      /export function needsFreePlanUpgrade\(\s*user: FreePlanUser,?\s*\): boolean/,
    );
    const freePlanUserBlock = src.match(
      /export interface FreePlanUser \{[\s\S]*?\}/,
    )?.[0];
    expect(freePlanUserBlock).toBeDefined();
    expect(freePlanUserBlock).not.toMatch(/provider/i);
    expect(freePlanUserBlock).not.toMatch(/stripeSubscriptionId/); // deliberately unconditional, see docblock
  });
});
