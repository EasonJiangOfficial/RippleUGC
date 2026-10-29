/**
 * Unit tests for scripts/migrate-pre-v2-users-to-trial.ts against a minimal
 * fake Prisma `user` delegate (in-memory Map + a real compare-and-set
 * `updateMany`). No database is touched.
 *
 * The decision itself (`decideCreatorTrialGrant`) is unit-tested exhaustively
 * in lib/plan/__tests__/creator-trial-grant.test.ts — these tests are about
 * the SWEEP: scope, the three writes (grant / trial flag / cohort marker),
 * and idempotency.
 */
import { describe, it, expect, vi } from "vitest";

// The sweep USED to fund every trial it started (`grantTrialCredits`,
// 2026-08-31; retired 2026-10-23). The stub stays so the last describe can
// prove it is never called. That
// is a real Prisma transaction; these tests run against an in-memory fake user
// delegate and touch no database, so the credit module is stubbed out. What the
// grant DOES is covered in lib/credits/__tests__/trial-credit-grant.test.ts;
// what these tests own is the SWEEP.
vi.mock("@/lib/credits", () => ({
  grantTrialCredits: vi.fn(async () => ({
    creditedNow: 27.5,
    duplicate: false,
    balanceCredits: 27.5,
    creditAccountId: "acct_fake",
  })),
}));
import {
  PRE_V2_TRIAL_MIGRATION_PLANS,
  isLegacyPayer,
  planTrialMigration,
  runTrialMigration,
  type MigrationCandidate,
  type MigrationPrisma,
} from "../migrate-pre-v2-users-to-trial";
import { v1MigrationCohort } from "@/lib/plan/v1-migration-notice";
import { isTrialFunded } from "@/lib/trial-gate";
import { TRIAL_DURATION_MS } from "@/lib/stripe";
import { grantTrialCredits } from "@/lib/credits";

const NOW = new Date("2026-08-14T12:00:00.000Z");
const TEN_DAYS = 10 * 24 * 60 * 60 * 1000;
const PAST = new Date(NOW.getTime() - TEN_DAYS);
/** What the trial flag stamps on a null `trialEndsAt` — a REAL seven days. */
const SEVEN_DAYS_FROM_NOW = new Date(NOW.getTime() + TRIAL_DURATION_MS);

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
 * `migratedFromV1At`, which it never reads back.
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
        if ("creatorTrialGrantedAt" in where && (row.creatorTrialGrantedAt ?? null) !== null) {
          return { count: 0 };
        }
        if ("trialEndsAt" in where && (row.trialEndsAt ?? null) !== null) {
          return { count: 0 };
        }
        if ("migratedFromV1At" in where && (row.migratedFromV1At ?? null) !== null) {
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

describe("isLegacyPayer — the write-side discriminator", () => {
  it("treats any truthy stripeSubscriptionId as a payer", () => {
    expect(isLegacyPayer({ stripeSubscriptionId: "sub_realPro123" })).toBe(true);
    expect(isLegacyPayer({ stripeSubscriptionId: "admin-override" })).toBe(true);
    expect(isLegacyPayer({ stripeSubscriptionId: null })).toBe(false);
    expect(isLegacyPayer({ stripeSubscriptionId: "" })).toBe(false);
  });
});

// ⚠️ INVERTED, NOT DELETED (2026-08-31). Owner, overriding his own 2026-08-15
// ruling in his own words: *"When I said there was no clock, I didn't think
// about the system enough back then. Override that and implement the seven-day
// trial thing again"*. The REASON changes, the OUTCOME does not: this row used
// to be skipped as `effective-plan-MAX` (its lapsed date resolved MAX, because
// a date ended nothing). With the clock back, the lapsed date DOES end the
// trial, the row resolves FREE, and `decideCreatorTrialGrant` would approve a
// fresh seven days — so `planTrialMigration` now refuses it itself, as
// `already-had-a-trial`. A bulk backfill must never re-issue a trial; see that
// function's docblock. The assertion that matters — no grant — is unchanged.
describe("planTrialMigration — a row that already had a trial is never re-granted", () => {
  it("skips a stored-MAX lapsed-date undecided user as already-had-a-trial", () => {
    const rows = planTrialMigration(
      [candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false })],
      NOW,
    );
    expect(rows).toHaveLength(1);
    const { decision } = rows[0];
    expect(decision.grant).toBe(false);
    if (decision.grant) throw new Error("expected no grant");
    expect(decision.reason).toBe("already-had-a-trial");
  });
});

describe("runTrialMigration — dry-run writes nothing", () => {
  it("leaves every row byte-identical and calls updateMany zero times", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: false, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.written).toBe(0);
    expect(summary.flagged).toBe(0);
    expect(summary.marked).toBe(0);
    expect(fake.updateManyCalls).toHaveLength(0);
    expect(fake.store.get("u1")).toEqual(seed[0]);
  });
});

describe("runTrialMigration — paying legacy users keep every paid field", () => {
  it("a paying PRO subscriber is marked, never granted or flagged", async () => {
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
    expect(summary.flagged).toBe(0);
    expect(summary.marked).toBe(1);
    expect(fake.store.get("u2")).toEqual({ ...seed[0], migratedFromV1At: NOW });
    expect(
      v1MigrationCohort({
        migratedFromV1At: NOW,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: null,
      }),
    ).toBe("payer");
  });

  it("granted then paid → payer deck; grant stamp and paid fields stay", async () => {
    const grantedAt = new Date("2026-07-01T00:00:00.000Z");
    const seed = [
      candidate({
        id: "later-payer",
        plan: "PRO",
        stripeSubscriptionId: "sub_after_trial",
        creatorTrialGrantedAt: grantedAt,
        trialEndsAt: PAST,
        trialDecisionMade: true,
      }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.flagged).toBe(0);
    expect(summary.marked).toBe(1);
    const row = fake.store.get("later-payer")!;
    expect(row.plan).toBe("PRO");
    expect(row.stripeSubscriptionId).toBe("sub_after_trial");
    expect(row.trialDecisionMade).toBe(true);
    expect(row.creatorTrialGrantedAt).toEqual(grantedAt);
    expect(row.trialEndsAt).toEqual(PAST);
    expect(row.migratedFromV1At).toEqual(NOW);
    expect(
      v1MigrationCohort({
        migratedFromV1At: row.migratedFromV1At ?? null,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: row.creatorTrialGrantedAt,
        stripeSubscriptionId: row.stripeSubscriptionId,
      }),
    ).toBe("payer");
  });

  it("a paying MAX account is marked, never granted or flagged", async () => {
    const future = new Date(NOW.getTime() + TEN_DAYS);
    const seed = [
      candidate({ id: "u3", plan: "MAX", stripeSubscriptionId: "sub_realMax456", trialEndsAt: future }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.flagged).toBe(0);
    expect(summary.marked).toBe(1);
    expect(fake.store.get("u3")).toEqual({ ...seed[0], migratedFromV1At: NOW });
  });
});

describe("runTrialMigration — stamps the trial flag without rewriting the clock", () => {
  it("flags a stored-MAX lapsed-date row and leaves trialEndsAt alone", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.written).toBe(0);
    expect(summary.flagged).toBe(1);
    expect(summary.marked).toBe(1);

    const row = fake.store.get("u1")!;
    expect(row.trialEndsAt).toEqual(PAST);
    expect(row.creatorTrialGrantedAt).toEqual(NOW);
    expect(row.migratedFromV1At).toEqual(NOW);
    expect(row.plan).toBe("MAX");
    expect(row.trialDecisionMade).toBe(false);
    expect(
      v1MigrationCohort({
        migratedFromV1At: row.migratedFromV1At ?? null,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: row.creatorTrialGrantedAt,
      }),
    ).toBe("trial");

    // Flag write is ONLY the grant timestamp. Marker is a separate write.
    expect(Object.keys(fake.updateManyCalls[0].data)).toEqual(["creatorTrialGrantedAt"]);
    expect(fake.updateManyCalls[0].where).toEqual({ id: "u1", creatorTrialGrantedAt: null });
    expect(fake.updateManyCalls[1].where).toEqual({ id: "u1", migratedFromV1At: null });
  });

  it("stamps a trialEndsAt marker when it is null so isTrialFunded matches the copy", async () => {
    const seed = [
      candidate({
        id: "u-null-clock",
        plan: "PRO",
        trialEndsAt: null,
        trialDecisionMade: false,
      }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.flagged).toBe(1);
    expect(summary.marked).toBe(1);
    const row = fake.store.get("u-null-clock")!;
    expect(row.plan).toBe("PRO");
    expect(row.stripeSubscriptionId).toBeNull();
    expect(row.trialDecisionMade).toBe(false);
    expect(row.creatorTrialGrantedAt).toEqual(NOW);
    // ⚠️ WAS `NOW` — CHANGED 2026-08-31 BECAUSE THE CODE WAS WRONG, NOT THE
    // TEST. The script stamped a bare `now` marker, which is fine when nothing
    // compares it to the clock and is an ALREADY-EXPIRED trial once something
    // does. This case's own name says the point: the stamp exists "so
    // isTrialFunded matches the copy", and a `now` stamp made isTrialFunded
    // FALSE the instant it was written. The script now stamps a real seven-day
    // window, and the isTrialFunded assertion below — unchanged — is what
    // proves it.
    expect(row.trialEndsAt).toEqual(SEVEN_DAYS_FROM_NOW);
    expect(row.trialEndsAt!.getTime() - NOW.getTime()).toBe(TRIAL_DURATION_MS);
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: row.stripeSubscriptionId,
          trialEndsAt: row.trialEndsAt,
          plan: row.plan,
        },
        NOW,
      ),
    ).toBe(true);
    expect(
      v1MigrationCohort({
        migratedFromV1At: row.migratedFromV1At ?? null,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: row.creatorTrialGrantedAt,
        stripeSubscriptionId: row.stripeSubscriptionId,
      }),
    ).toBe("trial");
  });

  it("funds a grant-stamp-only row (trialEndsAt still null) without re-arming the grant", async () => {
    const grantedAt = new Date("2026-07-01T00:00:00.000Z");
    const seed = [
      candidate({
        id: "u-grant-no-clock",
        plan: "PRO",
        trialEndsAt: null,
        creatorTrialGrantedAt: grantedAt,
        stripeSubscriptionId: null,
        trialDecisionMade: false,
      }),
    ];
    const fake = createFakeMigrationPrisma(seed);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.granted).toBe(0);
    expect(summary.written).toBe(0);
    expect(summary.flagged).toBe(1);
    expect(summary.marked).toBe(1);
    const row = fake.store.get("u-grant-no-clock")!;
    expect(row.plan).toBe("PRO");
    expect(row.stripeSubscriptionId).toBeNull();
    expect(row.trialDecisionMade).toBe(false);
    expect(row.creatorTrialGrantedAt).toEqual(grantedAt);
    // ⚠️ WAS `NOW` — same code fix as the case above (2026-08-31): a bare `now`
    // marker is a trial that is over before the write commits.
    expect(row.trialEndsAt).toEqual(SEVEN_DAYS_FROM_NOW);
    expect(row.trialEndsAt!.getTime() - NOW.getTime()).toBe(TRIAL_DURATION_MS);
    expect(
      isTrialFunded(
        {
          stripeSubscriptionId: row.stripeSubscriptionId,
          trialEndsAt: row.trialEndsAt,
          plan: row.plan,
        },
        NOW,
      ),
    ).toBe(true);
    expect(
      v1MigrationCohort({
        migratedFromV1At: row.migratedFromV1At ?? null,
        v1NoticeDismissedAt: null,
        creatorTrialGrantedAt: row.creatorTrialGrantedAt,
        stripeSubscriptionId: row.stripeSubscriptionId,
      }),
    ).toBe("trial");
    expect(fake.updateManyCalls[0].where).toEqual({
      id: "u-grant-no-clock",
      trialEndsAt: null,
    });
    expect(Object.keys(fake.updateManyCalls[0].data)).toEqual(["trialEndsAt"]);
  });

  it("flags BEFORE it marks, so a crash between the two leaves silent-not-mailed", async () => {
    const fake = createFakeMigrationPrisma([
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ]);

    await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(fake.updateManyCalls).toHaveLength(2);
    expect(fake.updateManyCalls[0].where).toEqual({ id: "u1", creatorTrialGrantedAt: null });
    expect(fake.updateManyCalls[1].where).toEqual({ id: "u1", migratedFromV1At: null });
  });
});

describe("runTrialMigration — marks EVERY candidate in one sweep", () => {
  it("flags the trial row and marks both the trial row and the payer", async () => {
    const seed = [
      candidate({ id: "trial", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
      candidate({ id: "payer", plan: "PRO", stripeSubscriptionId: "sub_x", trialDecisionMade: true }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });

    expect(summary.written).toBe(0);
    expect(summary.flagged).toBe(1);
    expect(summary.marked).toBe(2);
    expect(fake.store.get("trial")!.migratedFromV1At).toEqual(NOW);
    expect(fake.store.get("trial")!.creatorTrialGrantedAt).toEqual(NOW);
    expect(fake.store.get("payer")!.migratedFromV1At).toEqual(NOW);
    expect(fake.store.get("payer")!.creatorTrialGrantedAt ?? null).toBeNull();
  });
});

describe("runTrialMigration — idempotent: a second run writes nothing extra", () => {
  it("first run flags and marks once; second run writes zero", async () => {
    const seed = [
      candidate({ id: "u1", plan: "MAX", trialEndsAt: PAST, trialDecisionMade: false }),
    ];
    const fake = createFakeMigrationPrisma(seed);

    const first = await runTrialMigration(fake.client, { apply: true, now: NOW });
    expect(first.flagged).toBe(1);
    expect(first.marked).toBe(1);
    const stampedAt = fake.store.get("u1")!.migratedFromV1At;
    const flaggedAt = fake.store.get("u1")!.creatorTrialGrantedAt;
    const trialEndsAtAfterFirst = fake.store.get("u1")!.trialEndsAt;

    const later = new Date(NOW.getTime() + TEN_DAYS);
    const second = await runTrialMigration(fake.client, { apply: true, now: later });
    expect(second.granted).toBe(0);
    expect(second.written).toBe(0);
    expect(second.flagged).toBe(0);
    expect(second.marked).toBe(0);
    expect(fake.store.get("u1")!.migratedFromV1At).toEqual(stampedAt);
    expect(fake.store.get("u1")!.creatorTrialGrantedAt).toEqual(flaggedAt);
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

    expect(summary.candidates).toBe(1);
    expect(summary.flagged).toBe(1);
    expect(summary.marked).toBe(1);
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

// SPEC CHANGE 2026-10-23: plans and trials grant no credits. The sweep used to
// fund every trial it started; it must now stamp the trial and grant nothing.
describe("runTrialMigration — a trial it starts carries no credits", () => {
  it("flags a trial row and never calls grantTrialCredits", async () => {
    vi.mocked(grantTrialCredits).mockClear();
    const fake = createFakeMigrationPrisma([
      candidate({ id: "u-no-credits", plan: "PRO", trialEndsAt: null, trialDecisionMade: false }),
    ]);
    const summary = await runTrialMigration(fake.client, { apply: true, now: NOW });
    expect(summary.flagged).toBe(1);
    expect(grantTrialCredits).not.toHaveBeenCalled();
  });
});
