/**
 * Unit tests for scripts/migrate-pre-v2-users-to-trial.ts against a minimal
 * fake Prisma `user` delegate (in-memory Map + a real compare-and-set
 * `updateMany`, mirroring the CAS idiom `scripts/backfill-stranded-posts-
 * and-sort-order.ts` and `lib/plan/__tests__/fake-boosted-prisma.ts` already
 * use in this repo). No database is touched.
 *
 * The decision itself (`decideCreatorTrialGrant`) is unit-tested exhaustively
 * in lib/plan/__tests__/creator-trial-grant.test.ts — these tests are about
 * the SWEEP: scope (which plans get queried), the write (only the two
 * permitted fields), and idempotency (the marker, and the CAS under a race).
 */
import { describe, it, expect } from "vitest";
import {
  PRE_V2_TRIAL_MIGRATION_PLANS,
  planTrialMigration,
  runTrialMigration,
  type MigrationCandidate,
  type MigrationPrisma,
} from "../migrate-pre-v2-users-to-trial";
const NOW = new Date("2026-08-14T12:00:00.000Z");
const TEN_DAYS = 10 * 24 * 60 * 60 * 1000;
const PAST = new Date(NOW.getTime() - TEN_DAYS);

function candidate(overrides: Partial<MigrationCandidate> & { id: string }): MigrationCandidate {
  return {
    plan: "MAX",
    trialEndsAt: null,
    stripeSubscriptionId: null,
    trialDecisionMade: false,
    creatorTrialGrantedAt: null,
    email: null,
    ...overrides,
  };
}

/** In-memory fake mirroring the repo's CAS-`updateMany` idiom. No DB. */
function createFakeMigrationPrisma(seed: MigrationCandidate[]) {
  const store = new Map<string, MigrationCandidate>(seed.map((u) => [u.id, { ...u }]));
  const updateManyCalls: Array<{
    where: { id: string; creatorTrialGrantedAt: null };
    data: Record<string, unknown>;
  }> = [];

  const client: MigrationPrisma = {
    user: {
      async findMany({ where }) {
        const allowed = new Set(where.plan.in);
        return [...store.values()].filter((u) => allowed.has(u.plan)).map((u) => ({ ...u }));
      },
      async updateMany({ where, data }) {
        updateManyCalls.push({ where, data });
        const row = store.get(where.id);
        // COMPARE-AND-SET: only writes if the marker still matches `null`.
        if (!row || row.creatorTrialGrantedAt !== where.creatorTrialGrantedAt) {
          return { count: 0 };
        }
        Object.assign(row, data);
        return { count: 1 };
      },
    },
  };

  return { client, store, updateManyCalls };
}

describe("PRE_V2_TRIAL_MIGRATION_PLANS — the 'pre-V2 user' scope", () => {
  it("is exactly PRO and MAX, mirroring the (superseded) LITE SQL's population", () => {
    expect(PRE_V2_TRIAL_MIGRATION_PLANS).toEqual(["PRO", "MAX"]);
  });
});

describe("planTrialMigration — pure decision layer", () => {
  // Owner ruling 2026-08-15: trial is 5 posted videos, no clock.
  // A stored-MAX row with a past trialEndsAt and no decision used to look
  // like FREE (date-based needsTrialDecision) and get a grant. That gap is
  // closed: effectivePlan stays MAX, so the sweep correctly skips.
  it("skips a stored-MAX lapsed-date undecided user as effective-plan-MAX", () => {
    const rows = planTrialMigration(
      [candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false })],
      NOW,
    );
    expect(rows).toHaveLength(1);
    const { decision } = rows[0];
    expect(decision.grant).toBe(false);
    if (decision.grant) throw new Error("expected no grant");
    expect(decision.reason).toBe("effective-plan-MAX");
  });
});

describe("runTrialMigration — dry-run writes nothing", () => {
  it("leaves every row byte-identical and calls updateMany zero times", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: false, now: NOW });

    expect(summary.granted).toBe(0); // no clock: stored MAX stays MAX
    expect(summary.written).toBe(0);
    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u1")).toEqual(seed[0]); // unchanged
  });
});

describe("runTrialMigration — an already-paid PRO/MAX user is untouched", () => {
  it("a paying PRO subscriber (real Stripe sub) is never granted or written", async () => {
    const seed = [
      candidate({
        id: "u2",
        plan: "PRO",
        stripeSubscriptionId: "sub_realPro123",
        trialDecisionMade: true,
      }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.written).toBe(0);
    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u2")).toEqual(seed[0]);
  });

  it("a paying/actively-trialing MAX account is never granted or written", async () => {
    const future = new Date(NOW.getTime() + TEN_DAYS);
    const seed = [
      candidate({ id: "u3", plan: "MAX", stripeSubscriptionId: "sub_realMax456", trialEndsAt: future }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u3")).toEqual(seed[0]);
  });
});

describe("runTrialMigration — a stored-MAX lapsed-date row is not written", () => {
  it("apply=true still writes nothing: the gap case is closed, not granted", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.written).toBe(0);
    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u1")).toEqual(seed[0]);
  });
});

describe("runTrialMigration — idempotent: a second run grants nothing extra", () => {
  it("first run skips the closed gap; second run still writes zero", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const first = await runTrialMigration(fake.client, { apply: true, now: NOW });
    expect(first.granted).toBe(0);
    expect(first.written).toBe(0);

    const trialEndsAtAfterFirst = fake.store.get("u1")!.trialEndsAt;

    const second = await runTrialMigration(fake.client, {
      apply: true,
      now: new Date(NOW.getTime() + TEN_DAYS), // even run days later
    });
    expect(second.granted).toBe(0);
    expect(second.written).toBe(0);
    expect(fake.store.get("u1")!.trialEndsAt).toEqual(trialEndsAtAfterFirst);
  });
});

describe("runTrialMigration — scope: FREE, ADMIN and LITE rows are never fetched", () => {
  it("only PRO/MAX rows appear in the candidate set; others are fully untouched", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
      candidate({ id: "free1", plan: "FREE" }),
      candidate({ id: "admin1", plan: "ADMIN" }),
      candidate({ id: "lite1", plan: "LITE" }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.candidates).toBe(1); // only u1 was even queried
    expect(summary.written).toBe(0); // MAX lapsed-date is a skip, not a grant
    for (const id of ["free1", "admin1", "lite1"]) {
      expect(fake.store.get(id)).toEqual(seed.find((u) => u.id === id));
      expect(fake.updateManyCalls.some((c) => c.where.id === id)).toBe(false);
    }
  });
});

describe("the CAS write refuses a raced marker", () => {
  it("updateMany returns count 0 when creatorTrialGrantedAt no longer matches null", async () => {
    const fake = createFakeMigrationPrisma([
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST }),
    ]);
    // Simulate a concurrent writer that already claimed the marker.
    fake.store.get("u1")!.creatorTrialGrantedAt = new Date("2026-08-14T00:00:00.000Z");

    const res = await fake.client.user.updateMany({
      where: { id: "u1", creatorTrialGrantedAt: null },
      data: { trialEndsAt: NOW, creatorTrialGrantedAt: NOW },
    });
    expect(res.count).toBe(0);
  });
});
