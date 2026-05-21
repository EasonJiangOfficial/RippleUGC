/**
 * Tests for joinCommunityTransaction in lib/community-join.ts.
 *
 * Validates the "Path 1 — Single-creator accept" fail-closed transaction:
 *  - membership creation works without a personal Stripe sub
 *  - personal Stripe sub is cancelled in the same tx, audit row written when
 *    an active PLAN_GRANT agreement exists
 *  - if Stripe.cancel throws, the tx rolls back and no membership / audit row
 *    persists
 *  - the cap-of-1 ALREADY_IN_COMMUNITY guard fires before any side effects
 *
 * Stripe is mocked. Prisma is mocked with a transactional in-memory store so
 * `$transaction` rollback semantics are observable.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── In-memory Prisma store ─────────────────────────────────────────────────

interface UserRow {
  id: string;
  role: "CREATOR" | "BRAND" | "COMMUNITY_OWNER";
  stripeSubscriptionId: string | null;
  stripePriceId: string | null;
}

interface CommunityRow {
  id: string;
  name: string;
}

interface MembershipRow {
  id: string;
  communityId: string;
  creatorId: string;
  status: "ACTIVE" | "REMOVED" | "LEFT";
}

interface AgreementRow {
  id: string;
  communityId: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "ENDED";
  seatCap: number;
}

interface BenefitRow {
  agreementId: string;
  benefitType: "PLAN_GRANT" | "SEAT_EXTENSION" | "FEATURE_UNLOCK";
  planGrant: string | null;
}

interface AuditRow {
  agreementId: string;
  actorId: string;
  action: string;
  before: unknown;
  after: unknown;
}

const store = vi.hoisted(() => ({
  users: new Map<string, UserRow>(),
  communities: new Map<string, CommunityRow>(),
  memberships: [] as MembershipRow[],
  agreements: [] as AgreementRow[],
  benefits: [] as BenefitRow[],
  audit: [] as AuditRow[],
  seq: 0,
}));

// Mock Stripe
const stripeMocks = vi.hoisted(() => ({
  cancel: vi.fn(),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    subscriptions: { cancel: stripeMocks.cancel },
  }),
}));

vi.mock("@/lib/prisma", () => {
  const genId = (prefix: string) => `${prefix}-${++store.seq}`;

  // The transactional client. Mutations are buffered onto a snapshot of the
  // store and only committed after the inner callback returns successfully.
  // Throws roll back by discarding the snapshot.
  const buildTxClient = (snapshot: typeof store) => ({
    communityMembership: {
      findFirst: async ({
        where,
      }: {
        where: { creatorId: string; status: string };
      }) =>
        snapshot.memberships.find(
          (m) =>
            m.creatorId === where.creatorId && m.status === where.status,
        ) ?? null,
      count: async ({
        where,
      }: {
        where: { communityId: string; status: string };
      }) =>
        snapshot.memberships.filter(
          (m) =>
            m.communityId === where.communityId && m.status === where.status,
        ).length,
      create: async ({
        data,
      }: {
        data: { communityId: string; creatorId: string; status: string };
        select?: unknown;
      }) => {
        const row: MembershipRow = {
          id: genId("membership"),
          communityId: data.communityId,
          creatorId: data.creatorId,
          status: data.status as MembershipRow["status"],
        };
        snapshot.memberships.push(row);
        return { id: row.id };
      },
    },
    user: {
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { stripeSubscriptionId?: string | null; stripePriceId?: string | null };
      }) => {
        const u = snapshot.users.get(where.id);
        if (!u) throw new Error("User not found in tx");
        if ("stripeSubscriptionId" in data) {
          u.stripeSubscriptionId = data.stripeSubscriptionId ?? null;
        }
        if ("stripePriceId" in data) {
          u.stripePriceId = data.stripePriceId ?? null;
        }
        return u;
      },
    },
    communityLicenseAudit: {
      create: async ({
        data,
      }: {
        data: AuditRow;
      }) => {
        snapshot.audit.push({ ...data });
        return data;
      },
    },
  });

  // Take a deep-ish copy of the store for the tx; on success copy back, on
  // failure discard.
  const snapshotStore = (): typeof store => ({
    users: new Map(
      [...store.users.entries()].map(([k, v]) => [k, { ...v }]),
    ),
    communities: new Map(store.communities),
    memberships: store.memberships.map((m) => ({ ...m })),
    agreements: store.agreements.map((a) => ({ ...a })),
    benefits: store.benefits.map((b) => ({ ...b })),
    audit: store.audit.map((a) => ({ ...a })),
    seq: store.seq,
  });

  const commitSnapshot = (snap: typeof store) => {
    store.users.clear();
    for (const [k, v] of snap.users.entries()) store.users.set(k, v);
    store.communities.clear();
    for (const [k, v] of snap.communities.entries())
      store.communities.set(k, v);
    store.memberships.length = 0;
    store.memberships.push(...snap.memberships);
    store.agreements.length = 0;
    store.agreements.push(...snap.agreements);
    store.benefits.length = 0;
    store.benefits.push(...snap.benefits);
    store.audit.length = 0;
    store.audit.push(...snap.audit);
    store.seq = snap.seq;
  };

  const prisma = {
    user: {
      findUnique: async ({
        where,
        // The select shape varies (community-join.ts pulls memberships+community
        // name). We just return the union of every field the resolver might
        // ask for and let property access pluck what it needs.
      }: {
        where: { id: string };
        select?: unknown;
      }) => {
        const u = store.users.get(where.id);
        if (!u) return null;
        return {
          ...u,
          communityMemberships: store.memberships
            .filter(
              (m) => m.creatorId === u.id && m.status === "ACTIVE",
            )
            .slice(0, 1)
            .map((m) => ({
              id: m.id,
              community: {
                name: store.communities.get(m.communityId)?.name ?? "",
              },
            })),
        };
      },
    },
    community: {
      findUnique: async ({
        where,
      }: {
        where: { id: string };
        select?: unknown;
      }) => {
        const c = store.communities.get(where.id);
        if (!c) return null;
        return {
          name: c.name,
          licenseAgreements: store.agreements
            .filter(
              (a) => a.communityId === c.id && a.status === "ACTIVE",
            )
            .map((a) => ({
              id: a.id,
              seatCap: a.seatCap,
              benefits: store.benefits
                .filter((b) => b.agreementId === a.id)
                .map((b) => ({
                  benefitType: b.benefitType,
                  planGrant: b.planGrant,
                })),
            })),
        };
      },
    },
    communityLicenseAgreement: {
      findMany: async ({
        where,
      }: {
        where: { communityId: string; status: string };
        select?: unknown;
      }) =>
        store.agreements
          .filter(
            (a) =>
              a.communityId === where.communityId && a.status === where.status,
          )
          .map((a) => ({ seatCap: a.seatCap })),
    },
    communityMembership: {
      count: async ({
        where,
      }: {
        where: { communityId: string; status: string };
      }) =>
        store.memberships.filter(
          (m) =>
            m.communityId === where.communityId && m.status === where.status,
        ).length,
    },
    $transaction: async <T,>(
      fn: (tx: ReturnType<typeof buildTxClient>) => Promise<T>,
    ): Promise<T> => {
      const snap = snapshotStore();
      const tx = buildTxClient(snap);
      try {
        const result = await fn(tx);
        commitSnapshot(snap);
        return result;
      } catch (err) {
        // Discard the snapshot — mutations are NOT committed.
        throw err;
      }
    },
  };

  return { prisma };
});

import { joinCommunityTransaction } from "@/lib/community-join";

// ─── Test helpers ───────────────────────────────────────────────────────────

function reset() {
  store.users.clear();
  store.communities.clear();
  store.memberships.length = 0;
  store.agreements.length = 0;
  store.benefits.length = 0;
  store.audit.length = 0;
  store.seq = 0;
  stripeMocks.cancel.mockReset();
}

function nextId(prefix: string): string {
  return `${prefix}-${++store.seq}`;
}

function addUser(args: {
  id?: string;
  role?: "CREATOR" | "BRAND" | "COMMUNITY_OWNER";
  stripeSubscriptionId?: string | null;
} = {}): string {
  const id = args.id ?? nextId("user");
  store.users.set(id, {
    id,
    role: args.role ?? "CREATOR",
    stripeSubscriptionId: args.stripeSubscriptionId ?? null,
    stripePriceId: args.stripeSubscriptionId ? "price_test" : null,
  });
  return id;
}

function addCommunity(args: { id?: string; name?: string } = {}): string {
  const id = args.id ?? nextId("community");
  store.communities.set(id, { id, name: args.name ?? "Test Community" });
  return id;
}

function addAgreement(args: {
  id?: string;
  communityId: string;
  status?: "DRAFT" | "ACTIVE" | "PAUSED" | "ENDED";
  seatCap?: number;
}): string {
  const id = args.id ?? nextId("agreement");
  store.agreements.push({
    id,
    communityId: args.communityId,
    status: args.status ?? "ACTIVE",
    // Default cap is high enough that existing tests (which create 1 member)
    // are not unexpectedly blocked by the seat-cap gate added in Wave F1.
    seatCap: args.seatCap ?? 1000,
  });
  return id;
}

function addBenefit(args: {
  agreementId: string;
  benefitType?: "PLAN_GRANT" | "SEAT_EXTENSION" | "FEATURE_UNLOCK";
  planGrant?: string | null;
}) {
  store.benefits.push({
    agreementId: args.agreementId,
    benefitType: args.benefitType ?? "PLAN_GRANT",
    planGrant: args.planGrant ?? null,
  });
}

function addExistingMembership(args: {
  communityId: string;
  creatorId: string;
}) {
  store.memberships.push({
    id: nextId("membership"),
    communityId: args.communityId,
    creatorId: args.creatorId,
    status: "ACTIVE",
  });
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("joinCommunityTransaction", () => {
  beforeEach(reset);

  it("creates a membership when the creator has no personal Stripe sub", async () => {
    const userId = addUser({ stripeSubscriptionId: null });
    const communityId = addCommunity({ name: "Free Community" });

    const result = await joinCommunityTransaction({ userId, communityId });

    expect(result.communityName).toBe("Free Community");
    expect(result.membershipId).toMatch(/^membership-/);
    expect(store.memberships).toHaveLength(1);
    expect(store.memberships[0]).toMatchObject({
      creatorId: userId,
      communityId,
      status: "ACTIVE",
    });
    // No Stripe call when user had no sub.
    expect(stripeMocks.cancel).not.toHaveBeenCalled();
    // No audit row without a granting agreement.
    expect(store.audit).toHaveLength(0);
  });

  it("cancels personal Stripe sub and writes audit row when an active PRO agreement exists", async () => {
    const userId = addUser({ stripeSubscriptionId: "sub_personal_123" });
    const communityId = addCommunity({ name: "Pro Coach" });
    const agreementId = addAgreement({
      id: "agree-pro",
      communityId,
      status: "ACTIVE",
    });
    addBenefit({ agreementId, planGrant: "PRO" });

    stripeMocks.cancel.mockResolvedValueOnce({ status: "canceled" });

    const result = await joinCommunityTransaction({ userId, communityId });

    expect(result.communityName).toBe("Pro Coach");
    expect(stripeMocks.cancel).toHaveBeenCalledWith("sub_personal_123");

    // Membership exists.
    expect(store.memberships).toHaveLength(1);
    // User's sub fields cleared.
    const updated = store.users.get(userId)!;
    expect(updated.stripeSubscriptionId).toBeNull();
    expect(updated.stripePriceId).toBeNull();

    // Audit row written against the granting agreement.
    expect(store.audit).toHaveLength(1);
    expect(store.audit[0]).toMatchObject({
      agreementId: "agree-pro",
      actorId: userId,
      action: "PERSONAL_SUB_CANCELLED",
    });
    expect(store.audit[0]?.before).toEqual({
      stripeSubscriptionId: "sub_personal_123",
    });
    expect(store.audit[0]?.after).toEqual({ stripeSubscriptionId: null });
  });

  it("rolls back the entire transaction if Stripe.cancel throws (fail-closed)", async () => {
    const userId = addUser({ stripeSubscriptionId: "sub_will_fail" });
    const communityId = addCommunity();
    const agreementId = addAgreement({ communityId, status: "ACTIVE" });
    addBenefit({ agreementId, planGrant: "PRO" });

    stripeMocks.cancel.mockRejectedValueOnce(new Error("Stripe down"));

    await expect(
      joinCommunityTransaction({ userId, communityId }),
    ).rejects.toThrow(/Stripe cancel failed/);

    // Nothing committed.
    expect(store.memberships).toHaveLength(0);
    expect(store.audit).toHaveLength(0);
    // User's sub is unchanged — not cleared.
    expect(store.users.get(userId)?.stripeSubscriptionId).toBe(
      "sub_will_fail",
    );
  });

  it("returns ALREADY_IN_COMMUNITY when the creator already has an active membership", async () => {
    const userId = addUser();
    const otherCommunity = addCommunity({ name: "Original Community" });
    addExistingMembership({ communityId: otherCommunity, creatorId: userId });

    const newCommunity = addCommunity({ name: "Second Community" });

    let caught: (Error & { kind?: string }) | null = null;
    try {
      await joinCommunityTransaction({
        userId,
        communityId: newCommunity,
      });
    } catch (err) {
      caught = err as Error & { kind?: string };
    }

    expect(caught).not.toBeNull();
    expect(caught?.kind).toBe("ALREADY_IN_COMMUNITY");

    // No second membership row was created.
    expect(store.memberships).toHaveLength(1);
    // Stripe was not invoked.
    expect(stripeMocks.cancel).not.toHaveBeenCalled();
  });

  it("throws SEAT_CAP_REACHED when the community is at the loosest seat cap (Wave F1)", async () => {
    // Community has an ACTIVE agreement with seatCap=2 and is already full
    // (two ACTIVE memberships from other creators). A third joiner must be
    // rejected before any membership row is created.
    const communityId = addCommunity({ name: "Capped Community" });
    addAgreement({
      communityId,
      status: "ACTIVE",
      seatCap: 2,
    });
    const existingA = addUser({ id: "user-existing-a" });
    const existingB = addUser({ id: "user-existing-b" });
    addExistingMembership({ communityId, creatorId: existingA });
    addExistingMembership({ communityId, creatorId: existingB });

    const newJoinerId = addUser({ id: "user-new-joiner" });

    let caught: (Error & { kind?: string; communityName?: string }) | null =
      null;
    try {
      await joinCommunityTransaction({ userId: newJoinerId, communityId });
    } catch (err) {
      caught = err as Error & { kind?: string; communityName?: string };
    }

    expect(caught).not.toBeNull();
    expect(caught?.kind).toBe("SEAT_CAP_REACHED");
    expect(caught?.communityName).toBe("Capped Community");

    // Membership count unchanged — third member was NOT added.
    expect(store.memberships).toHaveLength(2);
    // Stripe was not invoked.
    expect(stripeMocks.cancel).not.toHaveBeenCalled();
  });

  it("does NOT enforce seat cap on a community with no ACTIVE license agreements (free community)", async () => {
    // No agreement at all — `isOverSeatCap` returns false, join proceeds.
    const communityId = addCommunity({ name: "Free Community" });
    // Pre-existing members (would exceed any cap, if there were one).
    for (let i = 0; i < 5; i++) {
      const id = addUser({ id: `user-pre-${i}` });
      addExistingMembership({ communityId, creatorId: id });
    }

    const newJoinerId = addUser({ id: "user-free-joiner" });
    const result = await joinCommunityTransaction({
      userId: newJoinerId,
      communityId,
    });

    expect(result.communityName).toBe("Free Community");
    expect(store.memberships).toHaveLength(6);
  });
});
