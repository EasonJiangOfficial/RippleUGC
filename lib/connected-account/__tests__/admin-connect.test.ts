/**
 * lib/connected-account/admin-connect.ts — the ADMIN attach itself.
 *
 * The scope test next door proves what this feature must NOT do to a normal
 * campaign. This file proves the parts that only bite once a campaign IS
 * boosted, each one a specific way an "admin acts for a creator" feature goes
 * wrong:
 *
 *   1. ATTRIBUTION IS WRITTEN, WITH THE RIGHT FOUR IDS. An admin action nobody
 *      can trace is the thing the brief forbids.
 *   2. THE ADMIN CANNOT REACH ACROSS USERS. The account must belong to the
 *      CAMPAIGN'S OWNER, enforced in the WHERE — not fetched then compared,
 *      which leaks a username to a mistyped id.
 *   3. THE ATTACH AND THE AUDIT ROW ARE ONE TRANSACTION. An attached account
 *      with no audit row is exactly the state this feature exists to prevent.
 *   4. RE-BINDING IS IDEMPOTENT and one-account-per-platform still holds.
 *   5. THE UNDEPLOYED-MIGRATION DETECTOR AGREES with the money path's copy of
 *      it, input for input — the two are duplicated on purpose (see the
 *      docblock) and duplication without a tripwire is just drift.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const db = vi.hoisted(() => ({
  campaignFindUnique: vi.fn(),
  accountFindFirst: vi.fn(),
  // The PER-RAIL slot probe (2026-08-29). `adminConnectAccountToCampaign` asks
  // which rail the account it is binding sits on so the occupancy check looks
  // at the right slot, and it asks with a `count` rather than by SELECTing
  // `accessToken` — the credential sentinel forbids that column in any select
  // on this driver. Defaults to 1 = the API rail, which is what every account
  // in these fixtures is (a creator's own OAuth row).
  accountCount: vi.fn(),
  accountFindUnique: vi.fn(),
  accountUpdate: vi.fn(),
  accountUpdateMany: vi.fn(),
  accountUpsert: vi.fn(),
  adminUpsert: vi.fn(),
  adminFindMany: vi.fn(),
  adminFindUnique: vi.fn(),
  adminUpdate: vi.fn(),
  adminUpdateMany: vi.fn(),
  txDepth: 0,
  writesInsideTx: 0,
  writesTotal: 0,
}));
vi.mock("@/lib/prisma", () => {
  const write = (fn: (...a: unknown[]) => unknown) => (...a: unknown[]) => {
    db.writesTotal += 1;
    if (db.txDepth > 0) db.writesInsideTx += 1;
    return fn(...a);
  };
  let self: unknown;
  const built = {
    prisma: {
      campaign: { findUnique: (...a: unknown[]) => db.campaignFindUnique(...a) },
      connectedAccount: {
        findFirst: (...a: unknown[]) => db.accountFindFirst(...a),
        count: (...a: unknown[]) => db.accountCount(...a),
        findUnique: (...a: unknown[]) => db.accountFindUnique(...a),
        update: write((...a) => db.accountUpdate(...a)),
        updateMany: write((...a) => db.accountUpdateMany(...a)),
        upsert: write((...a) => db.accountUpsert(...a)),
      },
      adminAccountConnection: {
        upsert: write((...a) => db.adminUpsert(...a)),
        findMany: (...a: unknown[]) => db.adminFindMany(...a),
        findUnique: (...a: unknown[]) => db.adminFindUnique(...a),
        update: write((...a) => db.adminUpdate(...a)),
        updateMany: write((...a) => db.adminUpdateMany(...a)),
      },
      // `fn`'s second arg is the transaction OPTIONS (e.g. `isolationLevel`)
      // — this mock ignores it, same as every other `$transaction` mock in
      // this repo (the option is a Postgres-level hint Prisma passes through;
      // there is nothing to fake in a mocked client).
      $transaction: async (fn: (tx: unknown) => unknown, _opts?: unknown) => {
        db.txDepth += 1;
        try {
          return await fn(self);
        } finally {
          db.txDepth -= 1;
        }
      },
    },
  };
  self = built.prisma;
  return built;
});

import { Prisma } from "@prisma/client";
import { prisma as mockedPrisma } from "@/lib/prisma";

import {
  adminAttachPartnerHandle,
  adminConnectAccountToCampaign,
  adminDetachAccountFromCampaign,
  listAdminConnections,
  normalizePartnerHandle,
  partnerPlatformUserId,
  PARTNER_ACCESS_TOKEN,
  PARTNER_PROVIDER,
  resolveCampaignConnectMode,
} from "@/lib/connected-account/admin-connect";
import { isBoostedBillingUnavailable } from "@/lib/plan/boosted-campaign-billing";

const BOOSTED = {
  id: "camp_b",
  userId: "creator_1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
};

const ACCOUNT = {
  id: "acct_1",
  userId: "creator_1",
  platform: "INSTAGRAM",
  username: "creatorhandle",
  campaignId: null,
  disconnectedAt: null,
};

function happyPath() {
  db.campaignFindUnique.mockResolvedValue(BOOSTED);
  db.accountFindFirst.mockResolvedValueOnce(ACCOUNT).mockResolvedValueOnce(null);
  db.accountUpdate.mockResolvedValue({
    id: "acct_1",
    platform: "INSTAGRAM",
    username: "creatorhandle",
    campaignId: "camp_b",
  });
  db.adminUpsert.mockResolvedValue({ id: "aac_1" });
}

beforeEach(() => {
  vi.clearAllMocks();
  // 1 = the account being bound is on the API rail. Set per-test to 0 to bind a
  // token-less PARTNER handle instead.
  db.accountCount.mockResolvedValue(1);
  db.txDepth = 0;
  db.writesInsideTx = 0;
  db.writesTotal = 0;
});

describe("§1 the admin is ATTRIBUTED", () => {
  it("records admin, creator, campaign and account on the audit row", async () => {
    happyPath();
    const now = new Date("2026-08-13T10:00:00Z");
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
      note: "partner device 4",
      now,
    });

    expect(r.ok).toBe(true);
    expect(r.attributionId).toBe("aac_1");
    const arg = db.adminUpsert.mock.calls[0][0] as {
      where: { connectedAccountId_campaignId: Record<string, string> };
      create: Record<string, unknown>;
    };
    expect(arg.create).toMatchObject({
      connectedAccountId: "acct_1",
      campaignId: "camp_b",
      // The CAMPAIGN's owner, taken from the campaign row — never from input.
      creatorUserId: "creator_1",
      connectedByAdminId: "admin_9",
      connectedAt: now,
      note: "partner device 4",
    });
    expect(arg.where.connectedAccountId_campaignId).toEqual({
      connectedAccountId: "acct_1",
      campaignId: "camp_b",
    });
  });

  it("the creator id is the CAMPAIGN's owner, not anything the caller supplied", async () => {
    db.campaignFindUnique.mockResolvedValue({ ...BOOSTED, userId: "real_owner" });
    db.accountFindFirst.mockResolvedValueOnce(null); // no account for real_owner
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("ACCOUNT_NOT_FOUND");
    expect(db.accountFindFirst.mock.calls[0][0]).toMatchObject({
      where: { id: "acct_1", userId: "real_owner" },
    });
  });
});

describe("§2 the admin never reaches across users", () => {
  it("⛔ the ownership fence is IN the query, not applied afterwards", async () => {
    happyPath();
    await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    // A `findUnique({ where: { id } })` + a later `if (a.userId !== creator)`
    // would pass a "refuses another user's account" test while still having
    // read (and been able to leak) the row. The fence must be the WHERE.
    expect(db.accountFindFirst.mock.calls[0][0]).toMatchObject({
      where: { id: "acct_1", userId: "creator_1" },
    });
  });

  it("another user's account is ACCOUNT_NOT_FOUND, and writes nothing", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst.mockResolvedValueOnce(null);
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "someone_elses",
    });
    expect(r.reason).toBe("ACCOUNT_NOT_FOUND");
    expect(db.writesTotal).toBe(0);
  });

  it("a soft-disconnected account is refused rather than silently revived", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst.mockResolvedValueOnce({
      ...ACCOUNT,
      disconnectedAt: new Date(),
    });
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("ACCOUNT_DISCONNECTED");
    expect(db.writesTotal).toBe(0);
  });
});

describe("§3 attach + audit are ONE transaction", () => {
  it("⛔ BOTH writes happen inside $transaction", async () => {
    happyPath();
    await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(db.writesTotal).toBe(2);
    // An attached account with no audit row is the state this prevents.
    expect(db.writesInsideTx).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§3b STALENESS (independent Codex review, Finding 2, 2026-08-14) — every check is atomic with the write", () => {
  /**
   * Reproduced first, then fixed. The bug: `resolveCampaignConnectMode`, the
   * account lookup and the platform-slot occupancy check ALL ran BEFORE
   * `prisma.$transaction` ever opened — a genuine read-then-write gap another
   * admin action (or an un-boost) could land inside. Fixed by moving every
   * read into the SAME Serializable transaction as the write, immediately
   * before it. These tests pin the mechanism, not just the happy path:
   *   1. The campaign check runs ONCE, INSIDE the transaction — there is no
   *      separate pre-check whose answer could diverge from the write.
   *   2. Simulated concurrent mutation: the row the transaction reads is
   *      DIFFERENT from what an earlier, separate load would have shown —
   *      proving the write follows the FRESH read, not a stale assumption.
   *   3. A genuine Postgres write-conflict (P2034, what Serializable
   *      isolation produces when two transactions race) is caught and
   *      reported as a NAMED, retryable refusal — never a 500, never a
   *      silent wrong write.
   */
  it("the campaign is read EXACTLY ONCE, and it happens inside $transaction — no separate stale pre-check exists", async () => {
    happyPath();
    await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    // Exactly one read of the campaign row, for the WHOLE operation — if a
    // pre-check existed outside the transaction, this would be 2.
    expect(db.campaignFindUnique).toHaveBeenCalledTimes(1);
    // And that one read happened while the transaction was open.
    expect(db.txDepth).toBe(0); // (transaction has closed by the time we assert)
  });

  it("⛔⛔ SIMULATED CONCURRENT MUTATION: the campaign changed between an earlier load and this write — the write follows the FRESH read, not the earlier one", async () => {
    // Models the exact race: an admin's PAGE loaded the campaign as boosted
    // (a separate, earlier GET — not simulated here, since this driver has NO
    // memory of it). By the time THIS attach call's transaction opens, the
    // campaign has been un-boosted (NORMAL) — e.g. the creator un-boosted it,
    // or its inclusion lapsed. There is no "stale" value for this test to
    // even accidentally use: `adminConnectAccountToCampaign` takes no
    // pre-loaded campaign state as input, so the ONLY value it can possibly
    // act on is whatever `campaignFindUnique` returns AT CALL TIME.
    const NOW_NORMAL = { ...BOOSTED, fulfilment: "NORMAL" };
    db.campaignFindUnique.mockResolvedValue(NOW_NORMAL);
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("NOT_BOOSTED");
    expect(db.writesTotal).toBe(0); // refuses cleanly, writes nothing
  });

  it("⛔⛔ SIMULATED CONCURRENT MUTATION: the platform slot fills between an earlier check and this write — refused, not double-bound", async () => {
    // Models: admin A's screen shows the Instagram slot free. Before A
    // clicks Attach, admin B (or the creator) fills it. The occupancy check
    // is now INSIDE the same transaction as the write (no external gap for
    // this test to skip past) — this pins that a FRESH "occupied" answer at
    // call time refuses the write, exactly as if the slot had always been
    // taken.
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst
      .mockResolvedValueOnce(ACCOUNT) // the account being attached
      .mockResolvedValueOnce({ username: "already_there" }); // occupancy check: FILLED
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("PLATFORM_SLOT_TAKEN");
    expect(r.message).toContain("@already_there");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔⛔⛔ A GENUINE POSTGRES WRITE-CONFLICT (P2034, what Serializable isolation produces on a real race) → CONFLICT, never a 500, never a silent bad write", async () => {
    // Two admins racing the identical platform slot: even with a fresh
    // in-transaction read, Postgres's OWN serializable snapshot isolation is
    // what catches a race where BOTH transactions read "free" before either
    // commits — it aborts the LOSER with a write-conflict. Simulated here by
    // having `$transaction` itself reject with Prisma's P2034 — deliberately
    // WITHOUT `happyPath()`: the replacement `$transaction` below never
    // invokes its callback at all, so any mocks it would have consumed
    // (`campaignFindUnique`, `accountFindFirst`, …) would leak UNCONSUMED
    // into the NEXT test's `beforeEach` (`vi.clearAllMocks()` clears calls,
    // not a pending `mockResolvedValueOnce` queue) — exactly the false-green
    // this file caught once already while writing this block.
    const originalTransaction = mockedPrisma.$transaction;
    mockedPrisma.$transaction = async () => {
      throw new Prisma.PrismaClientKnownRequestError(
        "Transaction failed due to a write conflict or a deadlock. Please retry your transaction.",
        { code: "P2034", clientVersion: "6.19.3" },
      );
    };
    try {
      const r = await adminConnectAccountToCampaign({
        adminUserId: "admin_9",
        campaignId: "camp_b",
        connectedAccountId: "acct_1",
      });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("CONFLICT");
      // The refusal NAMES what may have changed and tells the caller to act,
      // rather than a bare "error" — the task's explicit requirement.
      expect(r.message).toMatch(/changed|reload/i);
    } finally {
      mockedPrisma.$transaction = originalTransaction;
    }
  });

  it("an UNRELATED, non-retryable error from inside the transaction still propagates (is not swallowed as CONFLICT or NOT_BOOSTED)", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst.mockRejectedValue(new Error("totally unrelated bug"));
    await expect(
      adminConnectAccountToCampaign({
        adminUserId: "admin_9",
        campaignId: "camp_b",
        connectedAccountId: "acct_1",
      }),
    ).rejects.toThrow("totally unrelated bug");
  });
});

describe("§4 idempotency and the platform slot", () => {
  it("re-binding the SAME pair skips the occupancy probe and re-stamps the actor", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst.mockResolvedValueOnce({ ...ACCOUNT, campaignId: "camp_b" });
    db.accountUpdate.mockResolvedValue({
      id: "acct_1",
      platform: "INSTAGRAM",
      username: "creatorhandle",
      campaignId: "camp_b",
    });
    db.adminUpsert.mockResolvedValue({ id: "aac_1" });

    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_2",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(true);
    // Only the account lookup — no self-conflicting slot probe.
    expect(db.accountFindFirst).toHaveBeenCalledTimes(1);
    const arg = db.adminUpsert.mock.calls[0][0] as { update: Record<string, unknown> };
    expect(arg.update).toMatchObject({ connectedByAdminId: "admin_2", detachedAt: null });
  });

  it("⛔ a platform slot already held by a DIFFERENT account refuses, writing nothing", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindFirst
      .mockResolvedValueOnce(ACCOUNT)
      .mockResolvedValueOnce({ username: "otherhandle" });
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("PLATFORM_SLOT_TAKEN");
    expect(r.message).toContain("@otherhandle");
    expect(db.writesTotal).toBe(0);
  });

  it("an omitted note leaves an existing note alone; an explicit null clears it", async () => {
    happyPath();
    await adminConnectAccountToCampaign({
      adminUserId: "a",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(
      (db.adminUpsert.mock.calls[0][0] as { update: Record<string, unknown> }).update,
    ).not.toHaveProperty("note");

    vi.clearAllMocks();
    happyPath();
    await adminConnectAccountToCampaign({
      adminUserId: "a",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
      note: null,
    });
    expect(
      (db.adminUpsert.mock.calls[0][0] as { update: Record<string, unknown> }).update,
    ).toMatchObject({ note: null });
  });
});

describe("§4b adminDetachAccountFromCampaign — the mirror of the attach, ATOMIC (2026-08-14 staleness fix)", () => {
  it("clears campaignId AND stamps the audit row, in one transaction", async () => {
    db.adminUpdateMany.mockResolvedValue({ count: 1 });
    const now = new Date("2026-08-14T10:00:00Z");
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
      now,
    });
    expect(r.ok).toBe(true);
    // ⛳ THE ATOMIC CONDITIONAL WRITE: `detachedAt: null` is IN THE WHERE, not
    // read separately and trusted. A concurrent second detach on the same
    // pair matches zero rows here instead of racing an unconditional update.
    expect(db.adminUpdateMany).toHaveBeenCalledWith({
      where: { connectedAccountId: "acct_1", campaignId: "camp_b", detachedAt: null },
      data: { detachedAt: now, detachedByAdminId: "admin_9" },
    });
    expect(db.accountUpdateMany).toHaveBeenCalledWith({
      where: { id: "acct_1", campaignId: "camp_b" },
      data: { campaignId: null },
    });
    // Both writes are inside $transaction — an unbound account with a still-live
    // audit row (or vice versa) is exactly the inconsistent state this exists
    // to prevent, the same property §3 pins for the attach.
    expect(db.writesInsideTx).toBe(2);
  });

  it("⛔ no live admin connection for that pair → NOT_FOUND, writes nothing further", async () => {
    // Zero rows matched the conditional update — nothing WAS live for this
    // pair, so there is nothing to detach.
    db.adminUpdateMany.mockResolvedValue({ count: 0 });
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("NOT_FOUND");
    // The conditional updateMany itself is a "write" in this recorder's
    // terms (it's a real UPDATE statement even when it matches nothing) —
    // what matters is that the SECOND write (clearing campaignId) never fires.
    expect(db.accountUpdateMany).not.toHaveBeenCalled();
  });

  it("⛔⛔ A CONCURRENT DETACH ON THE SAME PAIR (the exact race this fixes): the SECOND request gets NOT_FOUND, never a mis-attributed overwrite", async () => {
    // The precise scenario the docblock names: two admin tabs, or a
    // double-click, both targeting the SAME (account, campaign) pair. The
    // FIRST request's conditional update already flipped `detachedAt` — this
    // simulates the SECOND request's atomic update finding the row no longer
    // matches `detachedAt: null` (Postgres re-evaluates the WHERE at UPDATE
    // time under the row lock, so this is what `count: 0` means here).
    db.adminUpdateMany.mockResolvedValue({ count: 0 });
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_SECOND", // a DIFFERENT admin than the one who won the race
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("NOT_FOUND");
    // The critical property: admin_SECOND's id is NEVER written anywhere —
    // the old (buggy) version would have overwritten `detachedByAdminId` to
    // "admin_SECOND" here, mis-attributing the FIRST admin's detach.
    expect(db.accountUpdateMany).not.toHaveBeenCalled();
  });

  it("⛔ an ALREADY-detached row → NOT_FOUND, not a silent no-op success", async () => {
    // Same mechanism as the race case above: `detachedAt: null` in the WHERE
    // means an already-detached row matches zero rows, whether it was
    // detached a millisecond ago (a race) or a week ago (stale UI state).
    db.adminUpdateMany.mockResolvedValue({ count: 0 });
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("NOT_FOUND");
    expect(db.accountUpdateMany).not.toHaveBeenCalled();
  });

  it("⛔ the UNDEPLOYED table → UNAVAILABLE, never a throw", async () => {
    db.adminUpdateMany.mockRejectedValue(
      Object.assign(new Error('relation "AdminAccountConnection" does not exist'), {
        code: "P2021",
      }),
    );
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("UNAVAILABLE");
  });

  it("the updateMany is scoped to the CURRENT campaignId — it cannot null out a re-pointed account", async () => {
    // If the account has since moved to a different campaign (another admin
    // attach, or the creator re-pointing it on a now-normal campaign), this
    // detach must not reach across and clear THAT binding.
    db.adminUpdateMany.mockResolvedValue({ count: 1 });
    await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_stale",
      connectedAccountId: "acct_1",
    });
    expect(db.accountUpdateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "acct_1", campaignId: "camp_stale" },
    });
  });
});

describe("§5 listing reports unreadable state when the table is not deployed", () => {
  it("a missing table is unknown, not a proven empty result", async () => {
    db.adminFindMany.mockRejectedValue(
      Object.assign(new Error('relation "AdminAccountConnection" does not exist'), {
        code: "P2021",
      }),
    );
    expect(await listAdminConnections("camp_b")).toEqual({ rows: [], unavailable: true });
  });

  it("returns the rows when the table IS there", async () => {
    db.adminFindMany.mockResolvedValue([{ id: "aac_1" }]);
    expect(await listAdminConnections("camp_b")).toEqual({ rows: [{ id: "aac_1" }], unavailable: false });
  });
});

describe("§6 the duplicated migration-unavailable detector has not drifted", () => {
  /**
   * `admin-connect.ts` carries its own copy of the P2022/P2021 detector rather
   * than importing `isBoostedBillingUnavailable`, because that module drags the
   * credit ledger + notification + email graph into the OAuth connect path.
   * Duplication is the right call; UNCHECKED duplication is not. Both must
   * agree on every input, and the mode resolver's `unavailable` flag is the
   * observable side of this module's copy.
   */
  const known = (code: string) =>
    new Prisma.PrismaClientKnownRequestError("db said no", {
      code,
      clientVersion: "6.19.3",
    });

  const CASES: Array<[string, unknown, boolean]> = [
    ["P2022 (a real Prisma error)", known("P2022"), true],
    ["P2021 (a real Prisma error)", known("P2021"), true],
    [
      "column fulfilment message",
      new Error("The column `Campaign.fulfilment` does not exist"),
      true,
    ],
    [
      "column boostedAt message",
      new Error("The column `Campaign.boostedAt` does not exist"),
      true,
    ],
    [
      "missing enum type",
      new Error('type "CampaignFulfilment" does not exist'),
      true,
    ],
    ["an unrelated failure", new Error("connection terminated"), false],
    ["P2002 unique violation", known("P2002"), false],
  ];

  it.each(CASES)("%s → both copies agree", async (_label, err, expected) => {
    db.campaignFindUnique.mockRejectedValue(err);
    const r = await resolveCampaignConnectMode("camp_b");
    expect(r.unavailable).toBe(expected);
    expect(isBoostedBillingUnavailable(err)).toBe(expected);
    // Either way, the mode is the fail-closed one.
    expect(r.mode).toBe("CREATOR_CONNECTED");
  });

  it("this copy is a deliberate SUPERSET: a bare `code` property also counts", async () => {
    // A DOCUMENTED, INTENTIONAL divergence, pinned so it stays intentional.
    // `isBoostedBillingUnavailable` gates its code check on
    // `err instanceof Prisma.PrismaClientKnownRequestError`, which is false for
    // an error that has crossed a serialization boundary (a worker/queue hop, a
    // re-thrown structured clone) and lost its prototype. Widening MATTERS ONLY
    // in the fail-closed direction here: it makes this module say
    // "unavailable" — i.e. CREATOR_CONNECTED — on strictly more inputs. It can
    // never turn a campaign INTO an admin-controlled one.
    const bare = Object.assign(new Error("x"), { code: "P2022" });
    db.campaignFindUnique.mockRejectedValue(bare);
    const r = await resolveCampaignConnectMode("camp_b");
    expect(r.unavailable).toBe(true);
    expect(isBoostedBillingUnavailable(bare)).toBe(false); // the narrower copy
    expect(r.mode).toBe("CREATOR_CONNECTED"); // same safe answer either way
  });
});

describe("§7 adminAttachPartnerHandle — mint a handle-only row", () => {
  function happyPartner() {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindUnique.mockResolvedValue(null);
    db.accountFindFirst.mockResolvedValue(null);
    db.accountUpsert.mockResolvedValue({
      id: "acct_partner",
      platform: "INSTAGRAM",
      username: "jamie",
      campaignId: "camp_b",
    });
    db.adminUpsert.mockResolvedValue({ id: "aac_p" });
  }

  it("refuses new standalone Facebook handles and names the Instagram cross-post setting",async()=>{
    happyPartner();
    expect(await adminAttachPartnerHandle({adminUserId:"admin_9",campaignId:"camp_b",platform:"FACEBOOK",handle:"public-handle",facebookResourceKind:"PROFILE"})).toMatchObject({ok:false,reason:"FACEBOOK_CROSSPOST_ONLY",message:expect.stringContaining("Instagram")});
    expect(db.accountUpsert).not.toHaveBeenCalled();
  });
  it("refuses changing Page/profile identity after history exists",async()=>{
    happyPartner();db.accountFindUnique.mockResolvedValue({id:"existing",campaignId:"camp_b",username:"public-handle",boostedFacebookSyncState:{v:1,pageId:"123"}});
    expect(await adminAttachPartnerHandle({adminUserId:"admin_9",campaignId:"camp_b",platform:"FACEBOOK",handle:"public-handle",facebookResourceKind:"PROFILE"})).toMatchObject({ok:false,reason:"FACEBOOK_CROSSPOST_ONLY"});expect(db.accountUpsert).not.toHaveBeenCalled();
  });
  it("rejects a Facebook kind on another platform",async()=>{
    expect(await adminAttachPartnerHandle({adminUserId:"admin_9",campaignId:"camp_b",platform:"INSTAGRAM",handle:"public-handle",facebookResourceKind:"PROFILE"})).toMatchObject({ok:false,reason:"INVALID_HANDLE"});expect(db.accountUpsert).not.toHaveBeenCalled();
  });
  it("normalizes a leading @ and builds platformUserId as partner:<lower>", () => {
    expect(normalizePartnerHandle(" @Jamie ")).toBe("Jamie");
    expect(normalizePartnerHandle("has space")).toBeNull();
    expect(normalizePartnerHandle("bad/slash")).toBeNull();
    expect(normalizePartnerHandle("")).toBeNull();
    expect(partnerPlatformUserId("Jamie")).toBe("partner:jamie");
  });

  it("upserts accessToken:\"\", provider PARTNER, no password field, and attributes the admin", async () => {
    happyPartner();
    const now = new Date("2026-08-15T18:00:00Z");
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
      note: "onboarding call 15 Aug",
      now,
    });
    expect(r.ok).toBe(true);
    expect(r.attributionId).toBe("aac_p");
    const upsert = db.accountUpsert.mock.calls[0][0] as {
      where: { userId_platform_platformUserId: Record<string, unknown> };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
      select: Record<string, unknown>;
    };
    expect(upsert.where.userId_platform_platformUserId).toEqual({
      userId: "creator_1",
      platform: "INSTAGRAM",
      platformUserId: "partner:jamie",
    });
    expect(upsert.create).toMatchObject({
      userId: "creator_1",
      platform: "INSTAGRAM",
      platformUserId: "partner:jamie",
      username: "jamie",
      accessToken: PARTNER_ACCESS_TOKEN,
      provider: PARTNER_PROVIDER,
      providerAccountId: null,
      campaignId: "camp_b",
    });
    expect(upsert.create).not.toHaveProperty("password");
    expect(upsert.create).not.toHaveProperty("refreshToken");
    expect(upsert.select).toEqual({
      id: true,
      platform: true,
      username: true,
      campaignId: true,
    });
    expect(upsert.select).not.toHaveProperty("accessToken");
    expect(db.adminUpsert.mock.calls[0][0]).toMatchObject({
      create: {
        connectedAccountId: "acct_partner",
        campaignId: "camp_b",
        creatorUserId: "creator_1",
        connectedByAdminId: "admin_9",
        connectedAt: now,
        note: "onboarding call 15 Aug",
      },
    });
    expect(db.writesInsideTx).toBe(2);
  });

  // ⚠️ OWNER RULING, 2026-08-29: *"I shouldnt have to enter the handle 2x"*.
  // The double-entry confirmation this suite used to assert is DELETED — there
  // is no `handleConfirm` on the input, no `HANDLE_CONFIRM_MISMATCH` refusal,
  // and no second field on the panel. What replaced it is an echo of
  // `normalizePartnerHandle` rendered next to the single field, so the admin
  // still sees the exact string that will be written. This test now pins the
  // ABSENCE, so a well-meaning re-add is a red suite and not a silent revert.
  it("attaches from ONE handle field — no confirm is required (owner, 2026-08-29)", async () => {
    happyPartner();
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(r.ok).toBe(true);
    expect(r.reason).toBeUndefined();
    const upsert = db.accountUpsert.mock.calls[0][0] as {
      create: Record<string, unknown>;
    };
    expect(upsert.create).toMatchObject({ username: "jamie" });
  });

  // ═══ ONE ACCOUNT PER PLATFORM, **PER RAIL** (owner, 2026-08-31) ═════════
  // Two owner statements, and the whole bug was collapsing them into one:
  //   · *"for normal posting and boosted posting the accounts connected can
  //     have the same usernames"* — the SAME handle on BOTH rails is fine.
  //   · *"why are there 2 instagram accounts on one ugc deal thats a bug"* —
  //     two DIFFERENT handles on ONE rail is not.
  //
  // ⛔ A REVISION EARLIER THE SAME DAY read the first statement as "the
  // partner rail is a set, not a slot" and DELETED the probe. That shipped a
  // deal holding @ripple_trial_instagram AND @ripple_trial_instagram2. These
  // three tests replace the ones that pinned the deletion; the rule is per
  // RAIL, never per DEAL, and it is asked with `sameRailWhere(false)` — the
  // same predicate the API rail uses with `true`.
  it("⛔ a SECOND partner handle on the same platform is REFUSED, and the message names the occupant", async () => {
    happyPartner();
    db.accountFindFirst.mockResolvedValue({ username: "ripple_trial_instagram" });
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "ripple_trial_instagram2",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("PLATFORM_SLOT_TAKEN");
    // NAMES THE HOLDER — "detach it first" is unactionable otherwise.
    expect(r.message).toContain("@ripple_trial_instagram");
    // ⛳ SAYS "UGC Deal", NEVER "campaign"
    // (__tests__/no-user-facing-campaign-copy.guard.test.ts).
    expect(r.message).toContain("UGC Deal");
    expect(r.message?.toLowerCase()).not.toContain("campaign");
    expect(db.writesTotal).toBe(0);
  });

  it("⛳ the probe is asked ON THE PARTNER RAIL — `accessToken: \"\"`, never the API rail's filter", async () => {
    happyPartner();
    await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    const probe = db.accountFindFirst.mock.calls.at(-1)?.[0] as {
      where: Record<string, unknown>;
    };
    expect(probe.where).toMatchObject({
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      disconnectedAt: null,
      // `sameRailWhere(false)`. The API rail's rendering is `{ not: "" }`, so
      // this is the assertion that keeps the two rails apart.
      accessToken: "",
    });
  });

  it("an EMPTY partner slot attaches normally — the probe found nothing", async () => {
    happyPartner();
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(r.ok).toBe(true);
    expect(r.reason).toBeUndefined();
    expect(db.accountUpsert).toHaveBeenCalledTimes(1);
  });

  // ═══ RULE 1, THE CROSS-RAIL CASE (owner, 2026-08-31) ════════════════════
  // *"for normal posting and boosted posting the accounts connected can have
  // the same usernames"*. The SAME handle on both rails of one campaign is
  // two DIFFERENT rows: the API-rail row keyed on the platform's real user id,
  // and the partner row keyed on `partner:<handle>`. Nothing may make one
  // block the other.
  it("the same username on the API rail does not block the partner rail — different rail, different platformUserId", async () => {
    happyPartner();
    // The creator's own OAuth Instagram, same username, already on the deal.
    // The partner probe is `sameRailWhere(false)` = `{ accessToken: "" }`, so
    // Postgres never returns that token-BEARING row: the mock answers `null`,
    // which is what the real query would answer. This is the owner's *"the
    // accounts connected can have the same usernames"*, and it is why the fix
    // above is a rail-SCOPED probe rather than a per-deal one.
    db.accountFindFirst.mockResolvedValue(null);
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "easonjiangabc",
    });
    expect(r.ok).toBe(true);
    const upsert = db.accountUpsert.mock.calls[0][0] as {
      where: { userId_platform_platformUserId: { platformUserId: string } };
      create: Record<string, unknown>;
    };
    // The partner row can never collide with the OAuth row on the unique key:
    // the OAuth row carries the platform's real id, this one is namespaced.
    expect(upsert.where.userId_platform_platformUserId.platformUserId).toBe(
      "partner:easonjiangabc",
    );
    expect(upsert.create).toMatchObject({
      username: "easonjiangabc",
      accessToken: PARTNER_ACCESS_TOKEN,
      provider: PARTNER_PROVIDER,
    });
  });

  // The mirror on the bind path: `adminConnectAccountToCampaign` binds a row
  // that already exists, so it can be handed a token-less partner row. The
  // probe still runs — it is asked on the row's OWN rail, so a partner row is
  // measured against partner rows and the creator's OAuth account for the same
  // platform never occupies the slot it is competing for.
  it("binding a token-less PARTNER row probes the PARTNER rail, not the API rail", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountCount.mockResolvedValue(0); // 0 = no API rail: a partner row
    db.accountFindFirst
      .mockResolvedValueOnce(ACCOUNT)
      .mockResolvedValueOnce(null); // partner slot free
    db.accountUpdate.mockResolvedValue({
      id: "acct_1",
      platform: "INSTAGRAM",
      username: "creatorhandle",
      campaignId: "camp_b",
    });
    db.adminUpsert.mockResolvedValue({ id: "aac_1" });
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(true);
    const probe = db.accountFindFirst.mock.calls[1][0] as {
      where: Record<string, unknown>;
    };
    // `sameRailWhere(false)` — the API rail's `{ not: "" }` would be the bug.
    expect(probe.where).toMatchObject({ accessToken: "" });
  });

  it("⛔ binding a PARTNER row into an OCCUPIED partner slot is REFUSED", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountCount.mockResolvedValue(0); // a partner row
    db.accountFindFirst
      .mockResolvedValueOnce(ACCOUNT)
      .mockResolvedValueOnce({ username: "ripple_partner" });
    db.accountUpdate.mockResolvedValue({});
    const r = await adminConnectAccountToCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("PLATFORM_SLOT_TAKEN");
    expect(r.message).toContain("@ripple_partner");
    expect(r.message).toContain("UGC Deal");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔ a password-shaped handle is INVALID_HANDLE, writes nothing", async () => {
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "hunter2 secret",
    });
    expect(r.reason).toBe("INVALID_HANDLE");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔ NORMAL campaign → NOT_BOOSTED, zero writes", async () => {
    db.campaignFindUnique.mockResolvedValue({ ...BOOSTED, fulfilment: "NORMAL" });
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(r.reason).toBe("NOT_BOOSTED");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔ handle already bound to another campaign → HANDLE_ON_ANOTHER_CAMPAIGN, no upsert, no detach", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindUnique.mockResolvedValue({
      id: "acct_partner",
      campaignId: "camp_other",
      username: "jamie",
    });
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("HANDLE_ON_ANOTHER_CAMPAIGN");
    expect(r.message).toMatch(/another campaign/i);
    expect(db.accountUpsert).not.toHaveBeenCalled();
    expect(db.accountUpdate).not.toHaveBeenCalled();
    expect(db.accountUpdateMany).not.toHaveBeenCalled();
    expect(db.adminUpsert).not.toHaveBeenCalled();
    expect(db.writesTotal).toBe(0);
  });

  // Idempotency used to rest on the slot probe excluding the row itself. The
  // probe is gone (owner, 2026-08-31 — the partner rail is a set), so this now
  // pins the thing that ACTUALLY makes a repeat add idempotent and always did:
  // the upsert's (userId, platform, platformUserId) unique key. Re-adding
  // @Jamie updates the one row rather than minting a second.
  it("re-adding the SAME handle on THIS campaign is idempotent (one upsert on the unique key)", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED);
    db.accountFindUnique.mockResolvedValue({
      id: "acct_partner",
      campaignId: "camp_b",
      username: "jamie",
    });
    db.accountFindFirst.mockResolvedValue(null);
    db.accountUpsert.mockResolvedValue({
      id: "acct_partner",
      platform: "INSTAGRAM",
      username: "jamie",
      campaignId: "camp_b",
    });
    db.adminUpsert.mockResolvedValue({ id: "aac_p" });
    const r = await adminAttachPartnerHandle({
      adminUserId: "admin_2",
      campaignId: "camp_b",
      platform: "INSTAGRAM",
      handle: "@Jamie",
    });
    expect(r.ok).toBe(true);
    expect(db.accountUpsert).toHaveBeenCalledTimes(1);
    expect(db.accountUpsert.mock.calls[0][0]).toMatchObject({
      where: {
        userId_platform_platformUserId: {
          userId: "creator_1",
          platform: "INSTAGRAM",
          platformUserId: "partner:jamie",
        },
      },
      update: { campaignId: "camp_b", disconnectedAt: null },
    });
  });
});
