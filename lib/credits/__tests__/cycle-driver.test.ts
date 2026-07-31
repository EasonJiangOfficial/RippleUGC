/**
 * `runCreditCycle` (lib/credits/cycle-driver.ts) — THE ENGINE'S ONLY CALLER.
 *
 * ═══ WHAT WOULD HAVE SHIPPED WITHOUT THIS ═════════════════════════════════
 * `grantCycleCredits` had ZERO call sites. The CHARGE path was wired, so every
 * credit-metered creator would have sat at a 0 balance and been refused
 * INSUFFICIENT_CREDITS on their first schedule attempt. The first test below is
 * the one that fails if the driver is ever reduced to a no-op.
 *
 * The other four claims, each a specific way this goes silently wrong:
 *   1. EXPIRE BEFORE GRANT. Reversing the order wipes the grant that was just
 *      made (expiry sweeps the whole cached balance), leaving every paying
 *      creator at ZERO while both calls report success.
 *   2. THE KEY IS THE BILLING PERIOD. Deriving it from `new Date()` double-grants
 *      every creator whose anchor is not the 1st, once per month, forever.
 *   3. REDELIVERY IS SAFE. A retried / overlapping / hand-re-run tick must grant
 *      nothing the second time and leave the balance untouched.
 *   4. ONE BAD USER MUST NOT COST EVERYONE ELSE THEIR MONTH.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";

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

import { runCreditCycle, CREDIT_CYCLE_PAGE_SIZE } from "@/lib/credits/cycle-driver";
import { billingCycleKey } from "@/lib/credits/billing-cycle";
import { debitCredits } from "@/lib/credits/debit";
import { grantCycleCredits } from "@/lib/credits/cycle";
import { assertCreditInvariant } from "@/lib/credits/ledger";

/** Anchor day 15 — deliberately NOT the 1st, so a wall-clock key differs. */
const ANCHOR_15 = new Date("2025-03-15T09:30:00.000Z");
/** Mid-period for an anchor-15 user: the 2026-07-15 cycle. */
const MID_CYCLE = new Date("2026-07-20T03:00:00.000Z");
/** The NEXT anchor day — the roll-over moment. */
const NEXT_ANCHOR = new Date("2026-08-15T03:00:00.000Z");

const balanceOf = async (userId: string) =>
  (await fp.client.creditAccount.findUnique({ where: { userId } }))?.balanceCredits ?? null;

const eventsFor = async (userId: string) =>
  [...fp.cycleEvents.values()].filter((e) => e.userId === userId);

beforeEach(() => {
  fp.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("THE DRIVER GRANTS — the failure this unit exists to fix", () => {
  it("a PRO creator with no account gets an account and 100 credits", async () => {
    // ⚠️ MUTATION SENTINEL. Make `runCreditCycle` a no-op and this is the first
    // thing that fails. Before this module existed, THIS was production.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.granted).toBe(1);
    expect(s.grantedCredits).toBe(100);
    expect(await balanceOf("u_pro")).toBe(100);
  });

  it("MAX gets 500 and LITE gets nothing at all — not even an account (Q8)", async () => {
    fp.seedUser({ id: "u_max", plan: "MAX", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_lite", plan: "LITE", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(await balanceOf("u_max")).toBe(500);
    // A LITE user must never acquire a CreditAccount as a side effect of the
    // monthly cron — an account with a permanent 0 balance is the trap
    // lib/credits/plans.ts exists to prevent.
    expect(await balanceOf("u_lite")).toBe(null);
  });

  it("a stored-FREE user on an ACTIVE TRIAL is metered at MAX", async () => {
    // `resolveEffectivePlan` returns MAX for an active trial regardless of the
    // stored column, so a candidate filter of `plan IN (PRO, MAX)` alone would
    // silently skip this user. The trial disjunct is what catches them.
    fp.seedUser({
      id: "u_trial",
      plan: "FREE",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-08-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    await runCreditCycle({ now: MID_CYCLE });

    expect(await balanceOf("u_trial")).toBe(500);
  });

  it("an EXPIRED, undecided trial resolves to FREE and is NOT granted", async () => {
    // The other half of the same rule — `needsTrialDecision` wins over a stored
    // MAX. Registration sets plan = MAX and never auto-downgrades it, so
    // granting on the raw column would pay every lapsed signup.
    fp.seedUser({
      id: "u_lapsed",
      plan: "MAX",
      createdAt: ANCHOR_15,
      trialEndsAt: new Date("2026-01-01T00:00:00.000Z"),
      stripeSubscriptionId: null,
      trialDecisionMade: false,
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.notMetered).toBe(1);
    expect(await balanceOf("u_lapsed")).toBe(null);
  });

  it("the ledger invariant holds for every account the driver touched", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    await runCreditCycle({ now: NEXT_ANCHOR }); // an expiry entry too
    const accountId = (await fp.client.creditAccount.findUnique({
      where: { userId: "u_pro" },
    }))!.id;
    // Cached balance === the sum of every entry. A grant/expiry pair that wrote
    // the balance directly instead of appending a ledger row breaks this.
    await expect(assertCreditInvariant(accountId)).resolves.not.toThrow();
  });
});

describe("EXPIRE FIRST, THEN GRANT — reversing this zeroes every paying creator", () => {
  it("the new allotment SURVIVES the roll-over", async () => {
    // ⚠️ MUTATION SENTINEL for the ordering. `expireCycleCreditsInTx` sweeps
    // `account.balanceCredits` IN FULL — it takes no amount. Grant-then-expire
    // therefore destroys the grant it just made and leaves the user at 0, with
    // both calls reporting success and the ledger still balancing.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: MID_CYCLE }); // opens 2026-07-15 with 100
    expect(await balanceOf("u_pro")).toBe(100);

    await runCreditCycle({ now: NEXT_ANCHOR }); // closes 2026-07-15, opens 2026-08-15

    expect(await balanceOf("u_pro")).toBe(100);
  });

  it("UNUSED CREDITS DO NOT ROLL OVER (spec Q2) — the leftover is swept, not added", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });

    // Spend 40, leaving 60 unused at the end of the period.
    for (let i = 0; i < 40; i += 1) {
      await debitCredits({
        userId: "u_pro",
        plan: "PRO",
        action: "POST",
        refType: "SCHEDULED_POST",
        refId: `p${i}`,
        idempotencyKey: `k${i}`,
      });
    }
    expect(await balanceOf("u_pro")).toBe(60);

    const s = await runCreditCycle({ now: NEXT_ANCHOR });

    // Exactly the new allotment — NOT 160.
    expect(await balanceOf("u_pro")).toBe(100);
    expect(s.expired).toBe(1);
    expect(s.expiredCredits).toBe(60);
  });

  it("expiry names the CLOSING cycle and the grant names the OPENING one", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    await runCreditCycle({ now: NEXT_ANCHOR });

    const events = await eventsFor("u_pro");
    const grants = events.filter((e) => e.kind === "GRANT").map((e) => e.cycleKey).sort();
    const expiries = events
      .filter((e) => e.kind === "EXPIRY" && e.creditsApplied > 0)
      .map((e) => e.cycleKey);

    expect(grants).toEqual(["2026-07-15", "2026-08-15"]);
    expect(expiries).toEqual(["2026-07-15"]);
  });

  it("a DOWNGRADED user's stranded balance still expires (expiry takes no plan)", async () => {
    // cycle.ts:218-224. A PRO → LITE user still holds a real balance; gating
    // the sweep on "currently metered" would leave it on the account forever.
    // The candidate filter's `creditAccount: { isNot: null }` disjunct is what
    // keeps them in the scan at all after the plan column changes.
    fp.seedUser({ id: "u_down", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    expect(await balanceOf("u_down")).toBe(100);

    fp.seedUser({ id: "u_down", plan: "LITE", createdAt: ANCHOR_15 });
    const s = await runCreditCycle({ now: NEXT_ANCHOR });

    expect(s.expiredCredits).toBe(100);
    expect(s.notMetered).toBe(1); // no new grant — LITE is outside the system
    expect(await balanceOf("u_down")).toBe(0);
  });
});

describe("THE KEY COMES FROM THE BILLING PERIOD, NOT THE CLOCK", () => {
  it("A NEW CALENDAR MONTH INSIDE THE SAME PERIOD GRANTS NOTHING", async () => {
    // ⚠️ THE MUTATION SENTINEL FOR THE CYCLE KEY, and the strongest form of it:
    // this asserts BEHAVIOUR, not a string. Swap `billingCycleKey` for a
    // `${y}-${m}` key off `new Date()` and the second run below mints "2026-08"
    // — a cycle key never seen before — so CreditCycleEvent's unique triple does
    // not fire, the grant lands, and the creator silently ends on 200.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    await runCreditCycle({ now: new Date("2026-07-20T03:00:00Z") });
    expect(await balanceOf("u_pro")).toBe(100);

    // 2026-08-01: a different MONTH, the same BILLING PERIOD (2026-07-15 →
    // 2026-08-15). This user has not earned a new allotment yet.
    const s = await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    expect(s.granted).toBe(0);
    expect(s.grantDuplicates).toBe(1);
    expect(await balanceOf("u_pro")).toBe(100);
  });

  it("the recorded cycleKey is the period START, and it is not a month key", () => {
    // Pins the actual string the ledger will carry, so a silent format change
    // shows up here rather than in a reconciliation months later.
    const user = { createdAt: ANCHOR_15 };
    expect(billingCycleKey(user, new Date("2026-08-01T03:00:00Z"))).toBe("2026-07-15");
  });

  it("the grant event carries the billing-period key", async () => {
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    const grant = (await eventsFor("u_pro")).find((e) => e.kind === "GRANT")!;
    expect(grant.cycleKey).toBe("2026-07-15");
  });

  it("two users with DIFFERENT anchors roll over on different days", async () => {
    fp.seedUser({ id: "u_15th", plan: "PRO", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_1st", plan: "PRO", createdAt: new Date("2025-03-01T00:00:00Z") });

    await runCreditCycle({ now: new Date("2026-07-20T03:00:00Z") });
    expect(await balanceOf("u_15th")).toBe(100);
    expect(await balanceOf("u_1st")).toBe(100);

    // 2026-08-01 is the 1st-anchored user's new period, and still mid-period
    // for the 15th-anchored one. A single shared key cannot express this.
    const s = await runCreditCycle({ now: new Date("2026-08-01T03:00:00Z") });

    expect(s.granted).toBe(1);
    expect(s.grantDuplicates).toBe(1);
    const keys = (await eventsFor("u_1st"))
      .filter((e) => e.kind === "GRANT")
      .map((e) => e.cycleKey)
      .sort();
    expect(keys).toEqual(["2026-07-01", "2026-08-01"]);
  });
});

describe("REDELIVERY IS SAFE — the driver run twice over the same state", () => {
  it("THE SECOND RUN GRANTS NOTHING AND THE BALANCE IS UNCHANGED", async () => {
    // The idempotency proof the brief asks for, stated end-to-end rather than
    // at the engine level: the whole DRIVER, run twice, at the same instant.
    fp.seedUser({ id: "u_a", plan: "PRO", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_b", plan: "MAX", createdAt: new Date("2025-03-02T00:00:00Z") });

    const first = await runCreditCycle({ now: MID_CYCLE });
    const balancesAfterFirst = [await balanceOf("u_a"), await balanceOf("u_b")];
    const ledgerAfterFirst = fp.ledgerEntries.size;
    const eventsAfterFirst = fp.cycleEvents.size;

    const second = await runCreditCycle({ now: MID_CYCLE });

    expect(first.granted).toBe(2);
    expect(second.granted).toBe(0);
    expect(second.grantedCredits).toBe(0);
    expect(second.grantDuplicates).toBe(2);
    expect([await balanceOf("u_a"), await balanceOf("u_b")]).toEqual(balancesAfterFirst);
    // Nothing was appended: no ledger entry, no cycle event.
    expect(fp.ledgerEntries.size).toBe(ledgerAfterFirst);
    expect(fp.cycleEvents.size).toBe(eventsAfterFirst);
  });

  it("re-running AFTER a roll-over does not re-expire the fresh grant", async () => {
    // The scenario cycle.ts:20-28 names: a late retry of the closing cycle's
    // expiry must not sweep the balance the new cycle just granted. Here the
    // whole roll-over is replayed, which is strictly harder.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    await runCreditCycle({ now: NEXT_ANCHOR });
    expect(await balanceOf("u_pro")).toBe(100);

    await runCreditCycle({ now: NEXT_ANCHOR });
    await runCreditCycle({ now: new Date("2026-08-20T03:00:00Z") });

    expect(await balanceOf("u_pro")).toBe(100);
  });

  it("a run that redelivers on top of a HAND-MADE grant is still a no-op", async () => {
    // An operator ran `grantCycleCredits` manually for this cycle. The driver
    // must recognise it — idempotency is structural (the CreditCycleEvent
    // triple), not a matter of both callers choosing the same key.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await grantCycleCredits({
      userId: "u_pro",
      plan: "PRO",
      cycleKey: "2026-07-15",
      credits: 100,
      idempotencyKey: "a-completely-different-key",
    });

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.granted).toBe(0);
    expect(s.grantDuplicates).toBe(1);
    expect(await balanceOf("u_pro")).toBe(100);
  });
});

describe("BOUNDS — this iterates the user table", () => {
  it("pages with a cursor instead of loading every user at once", async () => {
    for (let i = 0; i < 25; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const spy = vi.spyOn(fp.client.user, "findMany");

    const s = await runCreditCycle({ now: MID_CYCLE, pageSize: 10 });

    expect(s.scanned).toBe(25);
    expect(s.granted).toBe(25);
    // 10 + 10 + 5 → the short page ends the walk; no unbounded findMany.
    expect(spy.mock.calls.length).toBe(3);
    for (const [args] of spy.mock.calls) {
      expect((args as { take: number }).take).toBeLessThanOrEqual(10);
    }
    // Every page after the first is cursor-anchored.
    expect((spy.mock.calls[0][0] as Record<string, unknown>).cursor).toBeUndefined();
    expect((spy.mock.calls[1][0] as Record<string, unknown>).cursor).toBeDefined();
  });

  it("stops at the user ceiling and says so, instead of walking the whole table", async () => {
    for (let i = 0; i < 12; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const s = await runCreditCycle({ now: MID_CYCLE, pageSize: 5, maxUsers: 7 });

    expect(s.truncated).toBe(true);
    expect(s.scanned).toBe(7);
    expect(s.granted).toBe(7);
  });

  it("never has more than `concurrency` roll-overs in flight", async () => {
    for (let i = 0; i < 20; i += 1) {
      fp.seedUser({ id: `u${String(i).padStart(3, "0")}`, plan: "PRO", createdAt: ANCHOR_15 });
    }
    let inFlight = 0;
    let peak = 0;
    const real = fp.client.$transaction.bind(fp.client);
    vi.spyOn(fp.client, "$transaction").mockImplementation((async (fn: never, o: never) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      try {
        // Yield so overlapping work can actually accumulate.
        await new Promise((r) => setTimeout(r, 0));
        return await real(fn, o);
      } finally {
        inFlight -= 1;
      }
    }) as never);

    await runCreditCycle({ now: MID_CYCLE, pageSize: 20, concurrency: 4 });

    expect(peak).toBeGreaterThan(1); // proves the pool really is concurrent
    expect(peak).toBeLessThanOrEqual(4);
  });

  it("the shipped page size is a real bound, not a placeholder", () => {
    expect(CREDIT_CYCLE_PAGE_SIZE).toBeGreaterThan(0);
    expect(CREDIT_CYCLE_PAGE_SIZE).toBeLessThanOrEqual(1000);
  });
});

describe("PARTIAL FAILURE — one poisoned user must not cost everyone their month", () => {
  it("counts the failure and GRANTS EVERY OTHER USER", async () => {
    // Without isolation the walk is ordered by id, so the same suffix of users
    // would lose their allotment every night until a human noticed.
    for (const id of ["u1", "u2", "u3", "u4"]) {
      fp.seedUser({ id, plan: "PRO", createdAt: ANCHOR_15 });
    }
    const real = fp.client.creditAccount.create.bind(fp.client.creditAccount);
    vi.spyOn(fp.client.creditAccount, "create").mockImplementation((async (args: never) => {
      if ((args as { data: { userId: string } }).data.userId === "u2") {
        throw new Error("simulated database failure for u2");
      }
      return real(args);
    }) as never);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const s = await runCreditCycle({ now: MID_CYCLE });

    expect(s.failed).toBe(1);
    expect(s.granted).toBe(3);
    expect(await balanceOf("u1")).toBe(100);
    expect(await balanceOf("u2")).toBe(null);
    expect(await balanceOf("u3")).toBe(100);
    expect(await balanceOf("u4")).toBe(100);
    // The failure is LOGGED with the user id — the driver swallows it, so this
    // and the cron's ERROR alert are the only signals it happened.
    expect(errors.mock.calls.some((c) => String(c[0]).includes("u2"))).toBe(true);
  });

  it("a failed user is retried, correctly, on the next tick", async () => {
    fp.seedUser({ id: "u1", plan: "PRO", createdAt: ANCHOR_15 });
    const real = fp.client.creditAccount.create.bind(fp.client.creditAccount);
    const spy = vi
      .spyOn(fp.client.creditAccount, "create")
      .mockImplementationOnce((async () => {
        throw new Error("transient");
      }) as never)
      .mockImplementation(real as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await runCreditCycle({ now: MID_CYCLE })).failed).toBe(1);
    expect(await balanceOf("u1")).toBe(null);

    const second = await runCreditCycle({ now: MID_CYCLE });

    expect(second.failed).toBe(0);
    expect(second.granted).toBe(1);
    expect(await balanceOf("u1")).toBe(100);
    spy.mockRestore();
  });

  it("a user is rolled over ATOMICALLY — never expired without being granted", async () => {
    // Both calls share one transaction, so a grant failure must also unwind the
    // expiry. The alternative leaves a paying creator at zero until tomorrow.
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });
    await runCreditCycle({ now: MID_CYCLE });
    expect(await balanceOf("u_pro")).toBe(100);

    vi.spyOn(console, "error").mockImplementation(() => {});
    const realCreate = fp.client.creditCycleEvent.create.bind(fp.client.creditCycleEvent);
    vi.spyOn(fp.client.creditCycleEvent, "create").mockImplementation((async (args: never) => {
      const data = (args as { data: { kind: string } }).data;
      if (data.kind === "GRANT") throw new Error("grant leg failed");
      return realCreate(args);
    }) as never);

    const s = await runCreditCycle({ now: NEXT_ANCHOR });

    expect(s.failed).toBe(1);
    expect(s.expired).toBe(0);
    // The expiry rolled back with the grant — the creator keeps last cycle's
    // credits rather than being left holding nothing.
    expect(await balanceOf("u_pro")).toBe(100);
  });
});

describe("SCAN SCOPE — who the driver even looks at", () => {
  it("ignores users who are neither metered, trialing, nor holding an account", async () => {
    fp.seedUser({ id: "u_free", plan: "FREE", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_admin", plan: "ADMIN", createdAt: ANCHOR_15 });
    fp.seedUser({ id: "u_pro", plan: "PRO", createdAt: ANCHOR_15 });

    const s = await runCreditCycle({ now: MID_CYCLE });

    // Only the PRO user is a candidate at all — FREE and ADMIN never enter the
    // scan, so they cost nothing per night.
    expect(s.scanned).toBe(1);
    expect(s.granted).toBe(1);
  });
});
