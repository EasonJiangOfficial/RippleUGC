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
  accountUpdate: vi.fn(),
  accountUpdateMany: vi.fn(),
  adminUpsert: vi.fn(),
  adminFindMany: vi.fn(),
  adminFindUnique: vi.fn(),
  adminUpdate: vi.fn(),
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
        update: write((...a) => db.accountUpdate(...a)),
        updateMany: write((...a) => db.accountUpdateMany(...a)),
      },
      adminAccountConnection: {
        upsert: write((...a) => db.adminUpsert(...a)),
        findMany: (...a: unknown[]) => db.adminFindMany(...a),
        findUnique: (...a: unknown[]) => db.adminFindUnique(...a),
        update: write((...a) => db.adminUpdate(...a)),
      },
      $transaction: async (fn: (tx: unknown) => unknown) => {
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

import {
  adminConnectAccountToCampaign,
  adminDetachAccountFromCampaign,
  listAdminConnections,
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

describe("§4b adminDetachAccountFromCampaign — the mirror of the attach", () => {
  it("clears campaignId AND stamps the audit row, in one transaction", async () => {
    db.adminFindUnique.mockResolvedValue({ id: "aac_1", detachedAt: null });
    const now = new Date("2026-08-14T10:00:00Z");
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
      now,
    });
    expect(r.ok).toBe(true);
    expect(db.accountUpdateMany).toHaveBeenCalledWith({
      where: { id: "acct_1", campaignId: "camp_b" },
      data: { campaignId: null },
    });
    expect(db.adminUpdate).toHaveBeenCalledWith({
      where: { id: "aac_1" },
      data: { detachedAt: now, detachedByAdminId: "admin_9" },
    });
    // Both writes are inside $transaction — an unbound account with a still-live
    // audit row (or vice versa) is exactly the inconsistent state this exists
    // to prevent, the same property §3 pins for the attach.
    expect(db.writesInsideTx).toBe(2);
  });

  it("⛔ no live admin connection for that pair → NOT_FOUND, writes nothing", async () => {
    db.adminFindUnique.mockResolvedValue(null);
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("NOT_FOUND");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔ an ALREADY-detached row → NOT_FOUND, not a silent no-op success", async () => {
    db.adminFindUnique.mockResolvedValue({ id: "aac_1", detachedAt: new Date() });
    const r = await adminDetachAccountFromCampaign({
      adminUserId: "admin_9",
      campaignId: "camp_b",
      connectedAccountId: "acct_1",
    });
    expect(r.reason).toBe("NOT_FOUND");
    expect(db.writesTotal).toBe(0);
  });

  it("⛔ the UNDEPLOYED table → UNAVAILABLE, never a throw", async () => {
    db.adminFindUnique.mockRejectedValue(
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
    db.adminFindUnique.mockResolvedValue({ id: "aac_1", detachedAt: null });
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

describe("§5 listing degrades to empty when the table is not deployed", () => {
  it("a missing table reads as 'nothing admin-connected', not a 500", async () => {
    db.adminFindMany.mockRejectedValue(
      Object.assign(new Error('relation "AdminAccountConnection" does not exist'), {
        code: "P2021",
      }),
    );
    expect(await listAdminConnections("camp_b")).toEqual([]);
  });

  it("returns the rows when the table IS there", async () => {
    db.adminFindMany.mockResolvedValue([{ id: "aac_1" }]);
    expect(await listAdminConnections("camp_b")).toEqual([{ id: "aac_1" }]);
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
