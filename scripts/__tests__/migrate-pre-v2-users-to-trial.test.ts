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
import { describe, it, expect, vi } from "vitest";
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
    where: Record<string, unknown> & { id: string };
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
        if (!row) return { count: 0 };
        // COMPARE-AND-SET on whichever `<column>: null` guard this write
        // carries — the grant guards on `creatorTrialGrantedAt`, the cohort
        // marker guards on itself. Both are `null` in the `where` by type, so
        // the test is simply "is that column still unset on the row?".
        const guard =
          "creatorTrialGrantedAt" in where ? "creatorTrialGrantedAt" : "migratedFromV1At";
        if ((row[guard] ?? null) !== null) return { count: 0 };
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

describe("runTrialMigration — an already-paid PRO/MAX user keeps every paid field", () => {
  // These rows ARE pre-V2 users, so since the marker was decoupled from the
  // grant they do get stamped. What must never move is their PAID state.
  it("a paying PRO subscriber (real Stripe sub) is never granted", async () => {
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
    // Byte-identical apart from the one additive cohort marker.
    expect(fake.store.get("u2")).toEqual({ ...seed[0], migratedFromV1At: NOW });
  });

  it("a paying/actively-trialing MAX account is never granted", async () => {
    const future = new Date(NOW.getTime() + TEN_DAYS);
    const seed = [
      candidate({ id: "u3", plan: "MAX", stripeSubscriptionId: "sub_realMax456", trialEndsAt: future }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(fake.store.get("u3")).toEqual({ ...seed[0], migratedFromV1At: NOW });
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
    // THE TRAP the helper's docblock warns about — assert the GRANT write's
    // `data` is EXACTLY these two keys, nothing else. `plan` and
    // `trialDecisionMade` must never appear here. The cohort marker is a
    // SEPARATE write with its own guard, asserted below.
    expect(Object.keys(fake.updateManyCalls[0].data).sort()).toEqual([
      "creatorTrialGrantedAt",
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
  it("stamps migratedFromV1At = now on the row it grants", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.marked).toBe(1);
    expect(fake.store.get("u1")!.migratedFromV1At).toEqual(NOW);
  });

  // THE DECOUPLING. A paying legacy PRO/MAX subscriber is skipped by
  // `decideCreatorTrialGrant` (we never disturb paid state) but is still a
  // pre-V2 user and is still owed the explanation. Marking rides the CANDIDATE
  // SET, not the grant.
  it("stamps a SKIPPED paying PRO subscriber, without granting them anything", async () => {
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
    expect(summary.marked).toBe(1);

    const row = fake.store.get("u2")!;
    expect(row.migratedFromV1At).toEqual(NOW);
    expect(row.creatorTrialGrantedAt ?? null).toBeNull();
    expect(row.trialEndsAt ?? null).toBeNull();
    expect(row.plan).toBe("PRO");

    // The ONLY write was the marker — its own guard, its own single key.
    expect(fake.updateManyCalls).toHaveLength(1);
    expect(fake.updateManyCalls[0].where).toEqual({ id: "u2", migratedFromV1At: null });
    expect(Object.keys(fake.updateManyCalls[0].data)).toEqual(["migratedFromV1At"]);
  });

  it("marks EVERY candidate — granted and skipped alike — in one sweep", async () => {
    const seed = [
      candidate({ id: "granted", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
      candidate({ id: "payer", plan: "PRO", stripeSubscriptionId: "sub_x", trialDecisionMade: true }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.written).toBe(1);
    expect(summary.marked).toBe(2);
    expect(fake.store.get("granted")!.migratedFromV1At).toEqual(NOW);
    expect(fake.store.get("payer")!.migratedFromV1At).toEqual(NOW);
  });

  // THE DOUBLE-FIRE CASE the decoupling creates. The two writes now have
  // DIFFERENT eligibility sets, so a row can be marked on one run and become
  // grant-eligible on a later one (an active trial lapses between sweeps). The
  // marker records when the account MOVED, not when a trial was granted.
  it("never overwrites an existing marker when a later run grants the same row", async () => {
    // ⚠️ FAKE TIMERS ARE REQUIRED HERE, and that is itself a finding.
    // `decideCreatorTrialGrant(user, now)` uses its `now` argument ONLY to
    // compute `trialEndsAt`. The ELIGIBILITY half runs through `effectivePlan`,
    // which takes no `now` and reads the real wall clock via
    // `needsTrialDecision` / `isTrialActive`. So the injected clock alone cannot
    // move a row from "active trial" to "lapsed"; the system clock has to.
    const future = new Date(NOW.getTime() + TEN_DAYS);
    const later = new Date(future.getTime() + TEN_DAYS);
    vi.useFakeTimers();
    try {
      // Run 1: an ACTIVE trial → effective MAX → skipped, but marked.
      vi.setSystemTime(NOW);
      const fake = createFakeMigrationPrisma([
        candidate({ id: "u1", plan: "MAX", trialEndsAt: future, trialDecisionMade: false }),
      ]);
      const first = await runTrialMigration(fake.client, { apply: true, now: NOW });
      expect(first.written).toBe(0);
      expect(first.marked).toBe(1);
      expect(fake.store.get("u1")!.migratedFromV1At).toEqual(NOW);

      // Run 2, after that trial lapsed → now grant-eligible.
      vi.setSystemTime(later);
      const second = await runTrialMigration(fake.client, { apply: true, now: later });
      expect(second.written).toBe(1); // the grant DOES fire now
      expect(second.marked).toBe(0); // ...and the marker does NOT move
      expect(fake.store.get("u1")!.migratedFromV1At).toEqual(NOW);
      expect(fake.store.get("u1")!.creatorTrialGrantedAt).toEqual(later);
    } finally {
      vi.useRealTimers();
    }
  });

  it("grants BEFORE it marks, so a crash between the two leaves silent-not-mailed", async () => {
    const fake = createFakeMigrationPrisma([
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ]);

    await runTrialMigration(fake.client, { apply: true, now: NOW });

    // Two separate CAS writes, grant FIRST. The reverse order would leave a
    // marked-but-ungranted row on a crash: mailed about a trial it never got.
    expect(fake.updateManyCalls).toHaveLength(2);
    expect(fake.updateManyCalls[0].where).toEqual({ id: "u1", creatorTrialGrantedAt: null });
    expect(fake.updateManyCalls[1].where).toEqual({ id: "u1", migratedFromV1At: null });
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
      data: { trialEndsAt: NOW, creatorTrialGrantedAt: NOW },
    });
    expect(res.count).toBe(0);
  });

  it("the marker's OWN CAS returns count 0 when migratedFromV1At is already set", async () => {
    const fake = createFakeMigrationPrisma([
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST }),
    ]);
    const original = new Date("2026-08-14T00:00:00.000Z");
    fake.store.get("u1")!.migratedFromV1At = original;

    const res = await fake.client.user.updateMany({
      where: { id: "u1", migratedFromV1At: null },
      data: { migratedFromV1At: NOW },
    });
    expect(res.count).toBe(0);
    expect(fake.store.get("u1")!.migratedFromV1At).toEqual(original);
  });
});
