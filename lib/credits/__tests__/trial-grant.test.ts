/**
 * `grantTrialCredits` (lib/credits/trial-grant.ts) — the credits that make the
 * V2 trial's "5 free videos" actually free.
 *
 * Two properties matter and nothing else does:
 *
 *   1. THE AMOUNT IS DERIVED FROM THE RATE TABLE — 5 posts + 5 edits. A literal
 *      would under-fund the trial silently the day EDIT is repriced, and the
 *      creator would hit a paywall mid-flow.
 *   2. IT IS IDEMPOTENT PER USER. Registration is retried (re-POSTing over an
 *      unverified row is a supported flow), and credits ROLL OVER — there is no
 *      end-of-cycle sweep left to wash a double grant away, so a duplicate is
 *      PERMANENT free money.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// Same hoisted-holder + Proxy pattern as cycle.test.ts: vi.mock is hoisted above
// every top-level const, so the factory cannot close over `fp` directly.
const holder = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { createFakePrisma } from "@/lib/credits/__tests__/fake-prisma";

const fp = createFakePrisma();
holder.current = fp.client;

import {
  grantTrialCredits,
  TRIAL_CYCLE_KEY,
  TRIAL_GRANT_CREDITS,
  TRIAL_PLATFORM_COUNT,
} from "@/lib/credits/trial-grant";
import { getCreditBalance } from "@/lib/credits/account";
import { priceCredits } from "@/lib/credits/rates";
import { TRIAL_FREE_EDITS, TRIAL_FREE_POSTS } from "@/lib/trial-gate";
import { REQUIRED_PLATFORM_OPTIONS } from "@/lib/campaign/required-platforms";

beforeEach(() => {
  fp.reset();
});

describe("TRIAL_GRANT_CREDITS — derived from the rate table, not typed", () => {
  it("TRIAL_PLATFORM_COUNT is derived from the canonical platform list, not a literal 4", () => {
    // The trial must cover a REAL, full-fan-out post — all supported
    // platforms — not a degenerate single-platform one. A fifth platform
    // integration must move this automatically.
    expect(TRIAL_PLATFORM_COUNT).toBe(REQUIRED_PLATFORM_OPTIONS.length);
    expect(TRIAL_PLATFORM_COUNT).toBe(4);
  });

  it("is exactly 5 PREMIUM posts, EACH fanned out to every platform, + 5 edits at current prices", () => {
    // ⬅️ v3 prices PREMIUM_POST per PLATFORM TARGET, not per video. A trial
    // video posted to only ONE platform is the degenerate case, not the one
    // the grant must fund — so `unitCount` is posts × platforms, never posts
    // alone (that was the 2026-08-12 bug: passing TRIAL_FREE_POSTS straight
    // through priced "5 platforms", i.e. five SINGLE-platform posts).
    expect(TRIAL_GRANT_CREDITS).toBe(
      priceCredits("PREMIUM_POST", TRIAL_FREE_POSTS * TRIAL_PLATFORM_COUNT) +
        priceCredits("EDIT", TRIAL_FREE_EDITS),
    );
  });

  it("is 30 today (PREMIUM_POST 0.5/platform × 5 posts × 4 platforms, EDIT 4 × 5)", () => {
    // 5 × 4 × 0.5 = 10 (posts, full fan-out) + 5 × 4 = 20 (edits) = 30. Pinned
    // so a repricing surfaces as a deliberate decision here rather than as
    // invisible drift in what the owner subsidises per signup.
    expect(TRIAL_GRANT_CREDITS).toBe(30);
  });

  it("covers exactly 5 four-platform premium posts and 5 edits — nothing left over", () => {
    const fourPlatformPost = priceCredits("PREMIUM_POST", 4);
    const totalPostCost = TRIAL_FREE_POSTS * fourPlatformPost;
    const totalEditCost = TRIAL_FREE_EDITS * priceCredits("EDIT", 1);
    expect(TRIAL_GRANT_CREDITS).toBe(totalPostCost + totalEditCost);
  });

  it("a call site that passes a POST count where a PLATFORM count is meant under-funds the trial (the 2026-08-12 bug)", () => {
    // This is exactly the buggy call this fix replaces: pricing
    // TRIAL_FREE_POSTS (5) directly as PREMIUM_POST's unitCount silently
    // prices "5 platforms" — five SINGLE-platform posts — not five
    // full-fan-out ones. It must come out strictly BELOW the real grant.
    const buggyGrant =
      priceCredits("PREMIUM_POST", TRIAL_FREE_POSTS) +
      priceCredits("EDIT", TRIAL_FREE_EDITS);
    expect(buggyGrant).toBe(22.5);
    expect(buggyGrant).toBeLessThan(TRIAL_GRANT_CREDITS);
  });
});

describe("grantTrialCredits — the grant", () => {
  it("loads the trial credits into a brand-new creator's account", async () => {
    const result = await grantTrialCredits("u_new");

    expect(result.skipped).toBe(false);
    expect(result).toMatchObject({ duplicate: false, grantedCredits: TRIAL_GRANT_CREDITS });
    expect(result.balanceCredits).toBe(TRIAL_GRANT_CREDITS);

    const balance = await getCreditBalance("u_new");
    expect(balance.balanceCredits).toBe(TRIAL_GRANT_CREDITS);
  });

  it("books it under the TRIAL cycle key, not a billing period", async () => {
    // A billing-period key would occupy the slot the nightly cron needs and cap
    // the creator at the trial's credits for their whole first month.
    await grantTrialCredits("u_new");
    const events = [...fp.cycleEvents.values()];
    expect(events).toHaveLength(1);
    expect(events[0].cycleKey).toBe(TRIAL_CYCLE_KEY);
    expect(events[0].kind).toBe("GRANT");
    expect(events[0].creditsApplied).toBe(TRIAL_GRANT_CREDITS);
  });

  it("posts a real ledger entry (the balance is derivable, never hand-written)", async () => {
    await grantTrialCredits("u_new");
    const entries = [...fp.ledgerEntries.values()];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      type: "GRANT",
      amountCredits: TRIAL_GRANT_CREDITS,
      idempotencyKey: "credit-trial-grant:u_new",
    });
  });
});

describe("grantTrialCredits — IDEMPOTENCY (a retried registration must not double-grant)", () => {
  it("a second call grants NOTHING and leaves the balance untouched", async () => {
    const first = await grantTrialCredits("u_retry");
    const second = await grantTrialCredits("u_retry");

    expect(first).toMatchObject({ duplicate: false, grantedCredits: TRIAL_GRANT_CREDITS });
    // `duplicate` reports the ORIGINAL grant's size — the number that changed is
    // the balance, and it did not.
    expect(second).toMatchObject({ duplicate: true, grantedCredits: TRIAL_GRANT_CREDITS });

    const balance = await getCreditBalance("u_retry");
    expect(balance.balanceCredits).toBe(TRIAL_GRANT_CREDITS);
    expect(balance.balanceCredits).not.toBe(TRIAL_GRANT_CREDITS * 2);
  });

  it("five calls post exactly ONE ledger entry and ONE cycle event", async () => {
    for (let i = 0; i < 5; i += 1) await grantTrialCredits("u_storm");

    expect([...fp.ledgerEntries.values()]).toHaveLength(1);
    expect([...fp.cycleEvents.values()]).toHaveLength(1);
    expect((await getCreditBalance("u_storm")).balanceCredits).toBe(TRIAL_GRANT_CREDITS);
  });

  // ⚠️ NO TRUE-CONCURRENCY TEST HERE, deliberately. Two OVERLAPPING (not merely
  // repeated) grants are serialized in production by the `credit-account:<id>`
  // advisory lock plus the `version` CAS, and a loser's transaction ROLLS BACK.
  // The in-memory fake models the unique constraints and the CAS but has no
  // rollback, so an interleaved second call leaves its balance write behind after
  // its ledger insert throws — a fake artifact that would fail an honest
  // assertion for a reason production does not have. Overlap is covered where it
  // can be modelled: lib/credits/__tests__/cycle.test.ts.

  it("keys idempotency on the USER, so two creators each get their own grant", async () => {
    await grantTrialCredits("u_a");
    await grantTrialCredits("u_b");

    expect((await getCreditBalance("u_a")).balanceCredits).toBe(TRIAL_GRANT_CREDITS);
    expect((await getCreditBalance("u_b")).balanceCredits).toBe(TRIAL_GRANT_CREDITS);
    expect([...fp.ledgerEntries.values()]).toHaveLength(2);
  });
});
