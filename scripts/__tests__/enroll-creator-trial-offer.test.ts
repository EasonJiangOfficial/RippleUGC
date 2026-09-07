import { describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  classifyCandidate,
  createEnrollmentStore,
  enrollCreatorTrialOffers,
  parseArguments,
  verifyDatabaseTarget,
  type Candidate,
  type EnrollmentStore,
} from "../enroll-creator-trial-offer";

const BEFORE = new Date("2026-09-07T00:00:00.000Z");
const NOW = new Date("2026-09-08T00:00:00.000Z");
const candidate = (patch: Partial<Candidate> = {}): Candidate => ({
  id: "creator-1",
  createdAt: new Date("2026-08-01Z"),
  role: "CREATOR",
  isCreatorEnabled: false,
  isCoachingAccount: false,
  plan: "FREE",
  stripeSubscriptionId: null,
  catalyst: false,
  creatorTrialOfferAt: null,
  creatorTrialAcceptedAt: null,
  ...patch,
});
function memoryStore(initial: Candidate[]) {
  const rows = new Map(initial.map((row) => [row.id, { ...row }]));
  let chain = Promise.resolve();
  const store: EnrollmentStore = {
    validateGroup: vi.fn(async () => {}),
    listCandidates: vi.fn(async () =>
      [...rows.values()].map((row) => ({ ...row })),
    ),
    enroll: vi.fn(async (id, before, offeredAt) => {
      let result: ReturnType<typeof classifyCandidate> = "excluded";
      chain = chain.then(() => {
        const row = rows.get(id)!;
        result = classifyCandidate(row, before);
        if (result === "offered") row.creatorTrialOfferAt = offeredAt;
      });
      await chain;
      return result;
    }),
  };
  return { store, rows };
}
describe("creator trial offer cohort", () => {
  it.each(["FREE", "LITE", "PRO", "MAX"])(
    "offers previous %s creators without rewriting billing",
    (plan) => {
      expect(classifyCandidate(candidate({ plan }), BEFORE)).toBe("offered");
    },
  );
  it.each([null, "admin-override", "sub_comp"])(
    "includes Catalyst anchor %s",
    (stripeSubscriptionId) => {
      expect(
        classifyCandidate(
          candidate({ catalyst: true, stripeSubscriptionId }),
          BEFORE,
        ),
      ).toBe("offered");
    },
  );
  it.each([
    { plan: "ADMIN", catalyst: true },
    { isCoachingAccount: true, catalyst: true },
    { role: "BRAND", isCreatorEnabled: false },
    { stripeSubscriptionId: "sub_paid" },
    { stripeSubscriptionId: "admin-override" },
    { createdAt: BEFORE },
    { createdAt: new Date("2027-01-01Z") },
  ])("excludes privileged, billed and post-cutoff rows: %o", (patch) => {
    expect(classifyCandidate(candidate(patch), BEFORE)).toBe("excluded");
  });
  it("includes the enabled creator facet but preserves its other account role", () => {
    expect(
      classifyCandidate(
        candidate({ role: "BRAND", isCreatorEnabled: true }),
        BEFORE,
      ),
    ).toBe("offered");
  });
  it("never resets an accepted or previously offered trial", () => {
    expect(
      classifyCandidate(candidate({ creatorTrialAcceptedAt: NOW }), BEFORE),
    ).toBe("accepted");
    expect(
      classifyCandidate(candidate({ creatorTrialOfferAt: NOW }), BEFORE),
    ).toBe("already-offered");
  });
  it("dry-run performs no enrollment or membership write", async () => {
    const { store } = memoryStore([candidate()]);
    expect(
      await enrollCreatorTrialOffers(store, {
        before: BEFORE,
        offeredAt: NOW,
        groupId: "group",
      }),
    ).toMatchObject({ offered: 1, apply: false });
    expect(store.enroll).not.toHaveBeenCalled();
    expect(store.validateGroup).toHaveBeenCalledWith("group");
  });
  it("rejects unknown groups before touching any creator", async () => {
    const { store } = memoryStore([candidate()]);
    store.validateGroup = vi.fn(async () => {
      throw new Error("wrong group");
    });
    await expect(
      enrollCreatorTrialOffers(store, {
        before: BEFORE,
        offeredAt: NOW,
        apply: true,
        groupId: "wrong",
      }),
    ).rejects.toThrow("wrong group");
    expect(store.listCandidates).not.toHaveBeenCalled();
    expect(store.enroll).not.toHaveBeenCalled();
  });
  it("concurrent enrollment and later replay preserve the first timestamp", async () => {
    const { store, rows } = memoryStore([candidate()]);
    const reports = await Promise.all(
      [NOW, new Date("2026-09-09Z")].map((offeredAt) =>
        enrollCreatorTrialOffers(store, {
          before: BEFORE,
          offeredAt,
          apply: true,
        }),
      ),
    );
    expect(reports.reduce((n, r) => n + r.offered, 0)).toBe(1);
    expect(reports.reduce((n, r) => n + r.alreadyOffered, 0)).toBe(1);
    expect(rows.get("creator-1")!.creatorTrialOfferAt).toEqual(NOW);
    const retry = await enrollCreatorTrialOffers(store, {
      before: BEFORE,
      offeredAt: new Date("2026-09-10Z"),
      apply: true,
    });
    expect(retry.alreadyOffered).toBe(1);
  });
  it("uses write-time eligibility when a customer subscribes after inventory", async () => {
    const { store, rows } = memoryStore([candidate()]);
    store.listCandidates = async () => {
      const snapshot = [...rows.values()].map((row) => ({ ...row }));
      rows.get("creator-1")!.stripeSubscriptionId = "sub_new";
      return snapshot;
    };
    const result = await enrollCreatorTrialOffers(store, {
      before: BEFORE,
      offeredAt: NOW,
      apply: true,
    });
    expect(result).toMatchObject({ excluded: 1, offered: 0 });
    expect(rows.get("creator-1")!.creatorTrialOfferAt).toBeNull();
  });
  it("fails loudly after partial progress and retry finishes remaining candidates", async () => {
    const { store, rows } = memoryStore([
      candidate(),
      candidate({ id: "creator-2" }),
    ]);
    const enroll = store.enroll;
    store.enroll = async (...args) => {
      if (args[0] === "creator-2") throw new Error("transaction unavailable");
      return enroll(...args);
    };
    await expect(
      enrollCreatorTrialOffers(store, {
        before: BEFORE,
        offeredAt: NOW,
        apply: true,
      }),
    ).rejects.toThrow();
    expect(rows.get("creator-1")!.creatorTrialOfferAt).toEqual(NOW);
    store.enroll = enroll;
    expect(
      await enrollCreatorTrialOffers(store, {
        before: BEFORE,
        offeredAt: NOW,
        apply: true,
      }),
    ).toMatchObject({ offered: 1, alreadyOffered: 1 });
  });
  it("requires a fixed UTC cutoff and refuses unexpected environments", () => {
    expect(() => parseArguments([])).toThrow();
    expect(() => parseArguments(["--before=2026-02-30T00:00:00Z"])).toThrow();
    expect(() => parseArguments(["--before=2026-09-07"])).toThrow();
    expect(() =>
      parseArguments(["--before=2026-09-07T00:00:00Z", "--force"]),
    ).toThrow();
    expect(parseArguments(["--before=2026-09-07T00:00:00Z"]).apply).toBe(false);
    expect(() =>
      verifyDatabaseTarget(
        "postgres://postgres:secret@db.other.supabase.co/postgres",
      ),
    ).toThrow();
    expect(() =>
      verifyDatabaseTarget(
        "postgres://postgres.tsvfsdtcvxfwqqogjtab:secret@aws-1-us-east-1.pooler.supabase.com/postgres",
      ),
    ).not.toThrow();
    expect(() =>
      verifyDatabaseTarget("postgres://postgres:local@localhost:5433/postgres"),
    ).not.toThrow();
  });
});

describe("database transaction contract", () => {
  it("locks the latest row and CAS writes only offer metadata; membership stays idempotent", async () => {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const tx = {
      $queryRaw: vi.fn(async (query: { sql: string; values: unknown[] }) => {
        statements.push(query);
        return query.sql.includes("FOR SHARE")
          ? [{ id: "group" }]
          : [candidate()];
      }),
      $executeRaw: vi.fn(async (query: { sql: string; values: unknown[] }) => {
        statements.push(query);
        return 1;
      }),
    };
    const db = {
      $transaction: vi.fn(async (body: (t: typeof tx) => Promise<unknown>) =>
        body(tx),
      ),
    };
    const outcome = await createEnrollmentStore(
      db as unknown as PrismaClient,
    ).enroll("creator-1", BEFORE, NOW, "group");
    expect(outcome).toBe("offered");
    expect(statements[1].sql).toContain("FOR UPDATE OF u");
    const update = statements.find((query) =>
      query.sql.includes('UPDATE "User"'),
    )!;
    expect(update.sql).toContain('"creatorTrialOfferAt" IS NULL');
    expect(update.sql).toContain('"creatorTrialAcceptedAt" IS NULL');
    expect(update.sql).toContain('u."stripeSubscriptionId" IS NULL OR EXISTS');
    const changedColumns = update.sql.split("WHERE")[0];
    expect(changedColumns).not.toMatch(
      /"(plan|stripeSubscriptionId|trialEndsAt|migratedFromV1At|v2LoyaltyClaimedAt)"/,
    );
    expect(update.values).toContain(NOW);
    const membership = statements.find((query) =>
      query.sql.includes('INSERT INTO "BrandMembership"'),
    )!;
    expect(membership.sql).toContain(
      'ON CONFLICT ("brandId", "creatorId") DO NOTHING',
    );
    expect(membership.sql).not.toMatch(/DELETE|UPDATE|phone|personalBrand/);
  });
  it("rejects a changed eligibility CAS instead of counting it as success", async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [candidate()]),
      $executeRaw: vi.fn(async () => 0),
    };
    const db = {
      $transaction: vi.fn(async (body: (t: typeof tx) => Promise<unknown>) =>
        body(tx),
      ),
    };
    await expect(
      createEnrollmentStore(db as unknown as PrismaClient).enroll(
        "creator-1",
        BEFORE,
        NOW,
      ),
    ).rejects.toThrow("eligibility changed");
  });
});
