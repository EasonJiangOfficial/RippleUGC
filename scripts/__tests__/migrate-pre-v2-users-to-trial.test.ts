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
import { TRIAL_DURATION_MS } from "@/lib/stripe";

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

/**
 * The stored row is WIDER than the SELECT shape: the sweep writes
 * `migratedFromV1At`, which it never reads back, so it is not on
 * `MigrationCandidate`. The fake store has to be able to hold (and assert on)
 * what was written, not just what was queried.
 */
type StoredRow = MigrationCandidate & { migratedFromV1At?: Date | null };

/** In-memory fake mirroring the repo's CAS-`updateMany` idiom. No DB. */
function createFakeMigrationPrisma(seed: MigrationCandidate[]) {
  const store = new Map<string, StoredRow>(seed.map((u) => [u.id, { ...u }]));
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
  it("grants the exact TRIAL_DURATION_MS window to a lapsed-trial-no-decision user", () => {
    const rows = planTrialMigration(
      [candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false })],
      NOW,
    );
    expect(rows).toHaveLength(1);
    const { decision } = rows[0];
    expect(decision.grant).toBe(true);
    if (!decision.grant) throw new Error("expected grant");
    expect(decision.trialEndsAt.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
  });
});

describe("runTrialMigration — dry-run writes nothing", () => {
  it("leaves every row byte-identical and calls updateMany zero times", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: false, now: NOW });

    expect(summary.granted).toBe(1); // the PLAN says grant...
    expect(summary.written).toBe(0); // ...but nothing was written.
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

describe("runTrialMigration — writes ONLY the two permitted fields", () => {
  it("never touches plan or trialDecisionMade, on the row that DOES get granted", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.written).toBe(1);
    expect(fake.updateManyCalls).toHaveLength(1);
    // THE TRAP the helper's docblock warns about — assert the write's `data`
    // is EXACTLY these keys, nothing else. `migratedFromV1At` is the third and
    // it is deliberate (a cohort marker, not an entitlement); `plan` and
    // `trialDecisionMade` must never appear here.
    expect(Object.keys(fake.updateManyCalls[0].data).sort()).toEqual([
      "creatorTrialGrantedAt",
      "migratedFromV1At",
      "trialEndsAt",
    ]);

    const row = fake.store.get("u1")!;
    // plan and trialDecisionMade are byte-identical to what was seeded.
    expect(row.plan).toBe("MAX");
    expect(row.trialDecisionMade).toBe(false);
    // The two permitted fields DID change.
    expect(row.creatorTrialGrantedAt).toEqual(NOW);
    expect(row.trialEndsAt?.getTime()).toBe(NOW.getTime() + TRIAL_DURATION_MS);
  });
});

describe("runTrialMigration — stamps the V1 cohort marker", () => {
  // REGRESSION GUARD. `migratedFromV1At` had NO WRITER anywhere in the repo, so
  // `isMigratedFromV1` was false for every row forever: the in-app banner
  // (components/plan/V1MigrationNotice.tsx) rendered for nobody and
  // scripts/send-v1-migration-emails.ts (`WHERE migratedFromV1At IS NOT NULL`)
  // selected zero rows and mailed nobody. This sweep is the writer that
  // prisma/migrations/20260817090000_user_v1_migration_marker/migration.sql:16
  // already says it is.
  it("stamps migratedFromV1At = now on the row it grants, in the same UPDATE", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    await runTrialMigration(fake.client, { apply: true, now: NOW });

    // ONE update — the marker is not a second round-trip that can half-apply.
    expect(fake.updateManyCalls).toHaveLength(1);
    expect(fake.updateManyCalls[0].data.migratedFromV1At).toEqual(NOW);
    expect(fake.store.get("u1")!.migratedFromV1At).toEqual(NOW);
  });

  it("does NOT stamp a row it skips (a paying PRO subscriber stays un-migrated)", async () => {
    const seed = [
      candidate({
        id: "u2",
        plan: "PRO",
        stripeSubscriptionId: "sub_realPro123",
        trialDecisionMade: true,
      }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u2")!.migratedFromV1At ?? null).toBeNull();
  });

  it("a dry run stamps nobody", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    await runTrialMigration(fake.client, { apply: false, now: NOW });

    expect(fake.store.get("u1")!.migratedFromV1At ?? null).toBeNull();
  });

  it("the CAS still holds: a second run neither re-grants nor re-stamps the marker", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    await runTrialMigration(fake.client, { apply: true, now: NOW });
    const stampedAt = fake.store.get("u1")!.migratedFromV1At;

    const later = new Date(NOW.getTime() + TEN_DAYS);
    const second = await runTrialMigration(fake.client, { apply: true, now: later });

    expect(second.written).toBe(0);
    // The ORIGINAL migration timestamp survives — this column records WHEN the
    // account moved, so a re-run must never overwrite it with a later clock.
    expect(fake.store.get("u1")!.migratedFromV1At).toEqual(stampedAt);
  });
});

describe("runTrialMigration — idempotent: a second run grants nothing extra", () => {
  it("first run grants once; second run (same marker) writes zero", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const first = await runTrialMigration(fake.client, { apply: true, now: NOW });
    expect(first.granted).toBe(1);
    expect(first.written).toBe(1);

    const trialEndsAtAfterFirst = fake.store.get("u1")!.trialEndsAt;

    const second = await runTrialMigration(fake.client, {
      apply: true,
      now: new Date(NOW.getTime() + TEN_DAYS), // even run days later
    });
    expect(second.granted).toBe(0); // decideCreatorTrialGrant: already-granted
    expect(second.written).toBe(0);
    // trialEndsAt was NOT shifted by the second run.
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
    expect(summary.written).toBe(1);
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
      data: { trialEndsAt: NOW, creatorTrialGrantedAt: NOW, migratedFromV1At: NOW },
    });
    expect(res.count).toBe(0);
    // The raced row is left un-marked as well as un-granted — the CAS covers
    // both facts because they are one statement.
    expect(fake.store.get("u1")!.migratedFromV1At ?? null).toBeNull();
  });
});
