/**
 * lib/community/opportunities/__tests__/lock-order.test.ts — THE ONE LOCK ORDER.
 *
 * D-C6(b) methodology: real two-connection Postgres serialization is NOT feasible
 * here (vitest mocks Prisma, CI has no Postgres, files run concurrently), so these
 * are LOGIC-level assertions on a spy `tx` — the CODE contract that the helper
 * issues `SELECT … FOR SHARE`/`FOR UPDATE` on the right tables in the documented
 * order (community User → member BrandMembership → opportunity), and that the
 * retry wrapper bounds P2034. Real concurrent EXECUTION under a barrier is a
 * DEFERRED sim-vs-live CONCERN (plan §9.6 / §11).
 */
import { describe, it, expect, vi } from "vitest";
import {
  acquireOpportunityWriteLocks,
  countAcceptedApplications,
  withOpportunityTxRetry,
} from "@/lib/community/opportunities/lock-order";

interface RecordedLock {
  table: "User" | "BrandMembership" | "CommunityOpportunity" | "other";
  mode: "FOR SHARE" | "FOR UPDATE" | "none";
  sql: string;
}

/**
 * Build a spy `tx` whose `$queryRaw` records every locking SELECT (table + lock
 * mode) and returns the seeded rows for that table. `null` seed → 0 rows.
 */
function makeTx(seed: {
  community?: unknown;
  membership?: unknown;
  opportunity?: unknown;
}) {
  const locks: RecordedLock[] = [];
  const $queryRaw = vi.fn((strings: TemplateStringsArray, ..._vals: unknown[]) => {
    const sql = strings.join(" ");
    const table: RecordedLock["table"] = sql.includes('"BrandMembership"')
      ? "BrandMembership"
      : sql.includes('"CommunityOpportunity"')
        ? "CommunityOpportunity"
        : sql.includes('"User"')
          ? "User"
          : "other";
    const mode: RecordedLock["mode"] = sql.includes("FOR SHARE")
      ? "FOR SHARE"
      : sql.includes("FOR UPDATE")
        ? "FOR UPDATE"
        : "none";
    locks.push({ table, mode, sql });
    if (table === "User") return Promise.resolve(seed.community == null ? [] : [seed.community]);
    if (table === "BrandMembership") return Promise.resolve(seed.membership == null ? [] : [seed.membership]);
    if (table === "CommunityOpportunity") return Promise.resolve(seed.opportunity == null ? [] : [seed.opportunity]);
    return Promise.resolve([]);
  });
  return { tx: { $queryRaw } as never, locks, $queryRaw };
}

const COMMUNITY = "community-a";
const MEMBER = "member-1";
const OPP = "opp-1";
const communitySeed = { role: "BRAND", orgType: "COMMUNITY", opportunitiesEnabled: true };
const membershipSeed = { creatorId: MEMBER };
const opportunitySeed = {
  id: OPP,
  status: "OPEN",
  deadline: null,
  slots: 3,
  closeReason: null,
  postedByUserId: "leader-1",
};

describe("acquireOpportunityWriteLocks — lock ORDER + mode", () => {
  it("MEMBER-on-opportunity path locks User(FOR SHARE) → BrandMembership(FOR UPDATE) → Opportunity(FOR UPDATE), in that order", async () => {
    const { tx, locks } = makeTx({ community: communitySeed, membership: membershipSeed, opportunity: opportunitySeed });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, memberId: MEMBER, opportunityId: OPP });

    expect(locks.map((l) => [l.table, l.mode])).toEqual([
      ["User", "FOR SHARE"],
      ["BrandMembership", "FOR UPDATE"],
      ["CommunityOpportunity", "FOR UPDATE"],
    ]);
    expect(res.community).toEqual(communitySeed);
    expect(res.membership).toEqual(membershipSeed);
    expect(res.opportunity).toEqual(opportunitySeed);
  });

  it("LEADER path skips step 2 (no membership lock): User(FOR SHARE) → Opportunity(FOR UPDATE)", async () => {
    const { tx, locks } = makeTx({ community: communitySeed, opportunity: opportunitySeed });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, opportunityId: OPP });

    expect(locks.map((l) => [l.table, l.mode])).toEqual([
      ["User", "FOR SHARE"],
      ["CommunityOpportunity", "FOR UPDATE"],
    ]);
    expect(res.membership).toBeUndefined();
    expect(res.opportunity).toEqual(opportunitySeed);
  });

  it("REFERRAL-CREATE path (member, no opportunity yet) locks User(FOR SHARE) → BrandMembership(FOR UPDATE) only", async () => {
    const { tx, locks } = makeTx({ community: communitySeed, membership: membershipSeed });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, memberId: MEMBER });

    expect(locks.map((l) => [l.table, l.mode])).toEqual([
      ["User", "FOR SHARE"],
      ["BrandMembership", "FOR UPDATE"],
    ]);
    expect(res.opportunity).toBeUndefined();
  });

  it("SHORT-CIRCUITS on a non-community id: locks ONLY the User, returns community=null (never locks a membership under a bad id)", async () => {
    const { tx, locks } = makeTx({ community: null });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, memberId: MEMBER, opportunityId: OPP });

    expect(locks.map((l) => l.table)).toEqual(["User"]);
    expect(res.community).toBeNull();
    expect(res.membership).toBeUndefined();
    expect(res.opportunity).toBeUndefined();
  });

  it("SHORT-CIRCUITS on a removed member: locks User + BrandMembership, returns membership=null, never locks the opportunity", async () => {
    const { tx, locks } = makeTx({ community: communitySeed, membership: null, opportunity: opportunitySeed });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, memberId: MEMBER, opportunityId: OPP });

    expect(locks.map((l) => l.table)).toEqual(["User", "BrandMembership"]);
    expect(res.membership).toBeNull();
    expect(res.opportunity).toBeUndefined();
  });

  it("a cross-tenant opportunity id misses the community-scoped lock → opportunity=null (404 at the caller)", async () => {
    const { tx } = makeTx({ community: communitySeed, opportunity: null });

    const res = await acquireOpportunityWriteLocks(tx, { communityId: COMMUNITY, opportunityId: OPP });

    expect(res.community).toEqual(communitySeed);
    expect(res.opportunity).toBeNull();
  });
});

describe("countAcceptedApplications — slot truth (membership-JOINed), under the lock", () => {
  it("counts ACCEPTED apps INNER-JOINed to a live BrandMembership (excludes tombstones / removed members)", async () => {
    // COUNT(*) comes back as a bigint from Postgres via $queryRaw; the helper
    // coerces to a Number.
    const $queryRaw = vi.fn().mockResolvedValue([{ count: 2n }]);
    const tx = { $queryRaw } as never;

    const n = await countAcceptedApplications(tx, OPP);

    expect(n).toBe(2);
    // The query JOINs BrandMembership on (communityId, applicantId) and filters
    // status ACCEPTED — a null applicantId (tombstone) or a removed member has no
    // membership row and is excluded. The opportunityId is the bound param.
    const [strings, ...vals] = $queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = strings.join("?");
    expect(sql).toContain('FROM "CommunityOpportunityApplication"');
    expect(sql).toContain('JOIN "BrandMembership"');
    expect(sql).toContain("COUNT(");
    expect(sql).toContain(`a."status" = 'ACCEPTED'`);
    // The JOIN correlates BOTH tenant (communityId=brandId) AND applicant
    // (applicantId=creatorId) — dropping either lets a tombstone / cross-tenant /
    // removed-member row be counted. Assert the exact ON predicate.
    expect(sql).toContain(`m."brandId" = a."communityId"`);
    expect(sql).toContain(`m."creatorId" = a."applicantId"`);
    expect(vals).toEqual([OPP]);
  });

  it("returns 0 when no ACCEPTED app has a live member (all tombstones / removed)", async () => {
    const $queryRaw = vi.fn().mockResolvedValue([{ count: 0n }]);
    const tx = { $queryRaw } as never;
    expect(await countAcceptedApplications(tx, OPP)).toBe(0);
  });
});

describe("withOpportunityTxRetry — bounded P2034 retry", () => {
  it("returns the result on first success (no retry)", async () => {
    const fn = vi.fn().mockResolvedValue("ok");
    expect(await withOpportunityTxRetry(fn)).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries a P2034 conflict then succeeds (2 attempts)", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce({ code: "P2034" })
      .mockResolvedValueOnce("ok");
    expect(await withOpportunityTxRetry(fn)).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("gives up after maxAttempts (3) of persistent P2034 and re-throws the conflict", async () => {
    const conflict = { code: "P2034" };
    const fn = vi.fn().mockRejectedValue(conflict);
    await expect(withOpportunityTxRetry(fn)).rejects.toBe(conflict);
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does NOT retry a non-retryable error (P2002 already_applied) — throws immediately", async () => {
    const dup = { code: "P2002" };
    const fn = vi.fn().mockRejectedValue(dup);
    await expect(withOpportunityTxRetry(fn)).rejects.toBe(dup);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("honors a custom maxAttempts bound", async () => {
    const conflict = { code: "P2034" };
    const fn = vi.fn().mockRejectedValue(conflict);
    await expect(withOpportunityTxRetry(fn, { maxAttempts: 2 })).rejects.toBe(conflict);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
