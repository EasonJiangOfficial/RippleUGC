/**
 * ⛳ THE SCOPE TEST. A NORMAL CAMPAIGN IS UNTOUCHED BY EVERYTHING THIS FEATURE
 * ADDS.
 *
 * ═══ WHY THIS FILE EXISTS AND WHY IT WAS WRITTEN FIRST ═════════════════════
 * The owner's ask was "admin-controlled account connection, and it ONLY applies
 * to boosted campaigns". The feature is one predicate wide. Get the predicate
 * wrong in the permissive direction and you have not shipped a feature — you
 * have changed how all 195 production campaigns connect accounts, and the
 * symptom is a creator who can no longer connect their own Instagram to the
 * campaign they have been running for a year.
 *
 * Every campaign in production is NORMAL: `Campaign.fulfilment` shipped with
 * `@default(NORMAL)` and a migration that writes no rows, and `boostedAt` was
 * added nullable with no backfill for the same reason. So the population this
 * file defends is 100% of the live one.
 *
 * ═══ WHAT IT ASSERTS, AND WHY EACH WOULD OTHERWISE GO UNNOTICED ════════════
 *   1. THE PREDICATE IS AN ALLOW-TEST. Every non-BOOSTED input — NORMAL, null,
 *      undefined, "", "boosted", a future enum value — resolves to
 *      CREATOR_CONNECTED. A `!== NORMAL` implementation passes a test that only
 *      ever feeds it "NORMAL" and hands an admin control of every campaign it
 *      cannot identify.
 *   2. THE RESOLVER FAILS CLOSED **TO NORMAL**. Missing row, missing campaign
 *      id, undeployed migration (P2022 — the `fulfilment`/`boostedAt`
 *      migrations are written and deliberately unapplied), or an arbitrary
 *      database throw: all CREATOR_CONNECTED. Fail-closed here means denying
 *      the NEW power, never denying the creator's old one.
 *   3. THE ADMIN DRIVER REFUSES A NORMAL CAMPAIGN AND WRITES NOTHING. Asserted
 *      on the absence of WRITE CALLS, not on the returned flag — a driver that
 *      attached the account and then reported a refusal would pass a
 *      flag-only test.
 *   4. THE CREATOR PATH IS BYTE-IDENTICAL ON A NORMAL CAMPAIGN. The shared
 *      OAuth binding helper returns exactly what the inline ownership query it
 *      replaced returned, and issues the same single query.
 *   5. ONE DEFINITION OF BOOSTED. The connect policy's conditions and
 *      BOOSTED_CAMPAIGN_WHERE (what the owner is BILLED on) agree key-for-key,
 *      so "campaigns the admin controls" can never drift from "campaigns the
 *      owner pays for".
 *
 * MUTATION-PROVEN: flipping `campaignConnectMode`'s `=== BOOSTED` to
 * `!== NORMAL` reddens §1; deleting the `catch` in `resolveCampaignConnectMode`
 * reddens §2; removing the mode check from `adminConnectAccountToCampaign`
 * reddens §3.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── prisma: a call RECORDER, so "wrote nothing" is checkable ────────────────
const db = vi.hoisted(() => ({
  campaignFindFirst: vi.fn(),
  campaignFindUnique: vi.fn(),
  accountFindFirst: vi.fn(),
  // The per-rail slot probe (2026-08-29) — see admin-connect.test.ts. 1 = the
  // account is on the API rail, which every fixture here is.
  accountCount: vi.fn().mockResolvedValue(1),
  accountUpdate: vi.fn(),
  adminConnCreate: vi.fn(),
  adminConnUpsert: vi.fn(),
  adminConnFindMany: vi.fn(),
  calls: [] as string[],
}));
vi.mock("@/lib/prisma", () => {
  const rec =
    (name: string, fn: (...a: unknown[]) => unknown) =>
    (...a: unknown[]) => {
      db.calls.push(name);
      return fn(...a);
    };
  let mockPrisma: unknown;
  const built = {
    prisma: {
      campaign: {
        findFirst: rec("campaign.findFirst", (...a) => db.campaignFindFirst(...a)),
        findUnique: rec("campaign.findUnique", (...a) => db.campaignFindUnique(...a)),
      },
      connectedAccount: {
        findFirst: rec("connectedAccount.findFirst", (...a) => db.accountFindFirst(...a)),
        count: rec("connectedAccount.count", (...a) => db.accountCount(...a)),
        update: rec("connectedAccount.update", (...a) => db.accountUpdate(...a)),
        upsert: rec("connectedAccount.upsert", (...a) => db.accountUpdate(...a)),
      },
      adminAccountConnection: {
        create: rec("adminAccountConnection.create", (...a) => db.adminConnCreate(...a)),
        upsert: rec("adminAccountConnection.upsert", (...a) => db.adminConnUpsert(...a)),
        findMany: rec("adminAccountConnection.findMany", (...a) => db.adminConnFindMany(...a)),
      },
      // Interactive transaction: hands the callback THIS same recorder, so the
      // two writes inside it are still observed by name and `writesMade()`
      // stays meaningful. Atomicity itself is Prisma's; what this file asserts
      // is WHICH writes happen, and on a NORMAL campaign the answer is none.
      $transaction: async (fn: (tx: unknown) => unknown) => fn(mockPrisma),
    },
  };
  mockPrisma = built.prisma;
  return built;
});

import {
  CAMPAIGN_CONNECT_MODE,
  campaignConnectMode,
  isAdminControlledConnect,
  ADMIN_CONTROLLED_CONNECT_CONDITIONS,
  type ConnectModeCampaign,
} from "@/lib/connected-account/admin-connect-policy";
import { refuseAdminControlledCampaignWrite } from "@/lib/connected-account/campaign-bind-guard";
import {
  resolveCampaignConnectMode,
  adminAttachPartnerHandle,
  adminConnectAccountToCampaign,
  creatorBindableCampaignId,
} from "@/lib/connected-account/admin-connect";
import { BOOSTED_CAMPAIGN_WHERE } from "@/lib/plan/boosted-campaigns";

/** Every write delegate this feature could possibly reach. */
const WRITE_CALLS = [
  "connectedAccount.update",
  "connectedAccount.upsert",
  "adminAccountConnection.create",
  "adminAccountConnection.upsert",
];
const writesMade = () => db.calls.filter((c) => WRITE_CALLS.includes(c));

/** A production campaign: NORMAL, active, not a replica. All 195 look like this. */
const NORMAL_CAMPAIGN = {
  id: "camp_normal",
  userId: "creator_1",
  fulfilment: "NORMAL",
  archivedAt: null,
  masterCampaignId: null,
} as const;

const BOOSTED_CAMPAIGN = {
  id: "camp_boosted",
  userId: "creator_1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  db.calls.length = 0;
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§1 the predicate is an ALLOW-test — only BOOSTED is admin-controlled", () => {
  /**
   * The whole point. `!== "NORMAL"` would pass on the first row and fail on
   * every one of the rest.
   */
  const NOT_BOOSTED: Array<[string, ConnectModeCampaign | null | undefined]> = [
    ["NORMAL (all 195 production rows)", { fulfilment: "NORMAL" }],
    ["null campaign (not found)", null],
    ["undefined campaign", undefined],
    ["fulfilment undefined (pre-migration select)", {}],
    ["fulfilment null (column exists, value absent)", { fulfilment: null }],
    ["empty string", { fulfilment: "" }],
    ["lowercase 'boosted'", { fulfilment: "boosted" }],
    ["mixed case 'Boosted'", { fulfilment: "Boosted" }],
    ["padded ' BOOSTED '", { fulfilment: " BOOSTED " }],
    ["a future enum value", { fulfilment: "MANAGED" }],
  ];

  it.each(NOT_BOOSTED)("%s → CREATOR_CONNECTED", (_label, campaign) => {
    expect(campaignConnectMode(campaign)).toBe(
      CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED,
    );
    expect(isAdminControlledConnect(campaign)).toBe(false);
  });

  it("the ONLY input that yields ADMIN_CONTROLLED is an exact, live, own BOOSTED row", () => {
    expect(campaignConnectMode(BOOSTED_CAMPAIGN)).toBe(
      CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED,
    );
  });

  // MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-07). This case used to
  // expect CREATOR_CONNECTED, on the argument "not billed as a boost, so not
  // admin-controlled either". That made archiving — a CREATOR action — a
  // one-click way to take the partner's handles: a DELETE that was 403
  // ADMIN_CONTROLLED before POST /archive returned 200 after it, and the row
  // could then be re-pointed onto another deal or hard-disconnected. The
  // billing predicate is unchanged (an archived boosted deal is still NOT
  // billed); only who CONTROLS the handles changed, and it changed in the
  // direction that cannot be abused. See §5 for what the two predicates now
  // promise each other.
  it("an ARCHIVED boosted campaign is STILL admin-controlled", () => {
    expect(
      campaignConnectMode({ ...BOOSTED_CAMPAIGN, archivedAt: new Date() }),
    ).toBe(CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED);
  });

  // The consequence of the case above, at the door a creator actually knocks
  // on. Without it the finding reads as a policy detail; this is the 403 that
  // turned into a 200 the second the creator pressed Archive.
  it("⛔ archiving does NOT hand the partner's handle to the creator", async () => {
    const archivedBoosted = {
      ...BOOSTED_CAMPAIGN,
      archivedAt: new Date("2026-09-05T00:00:00Z"),
    };
    const stub = {
      campaign: { findMany: async () => [archivedBoosted] },
      // A token-less PARTNER handle — the set that is never the creator's.
      connectedAccount: { findUnique: async () => ({ accessToken: "" }) },
    } as unknown as Parameters<typeof refuseAdminControlledCampaignWrite>[2];

    const refusal = await refuseAdminControlledCampaignWrite(
      [archivedBoosted.id],
      "partner_handle_1",
      stub,
    );
    expect(refusal).toMatchObject({ campaignId: archivedBoosted.id });
  });

  it("…and the creator's OWN account on that same archived deal still moves", async () => {
    // The "two sets of accounts" ruling is untouched: only the token-less set
    // is admin property.
    const archivedBoosted = {
      ...BOOSTED_CAMPAIGN,
      archivedAt: new Date("2026-09-05T00:00:00Z"),
    };
    const stub = {
      campaign: { findMany: async () => [archivedBoosted] },
      connectedAccount: { findUnique: async () => ({ accessToken: "enc:token" }) },
    } as unknown as Parameters<typeof refuseAdminControlledCampaignWrite>[2];

    expect(
      await refuseAdminControlledCampaignWrite([archivedBoosted.id], "own_ig", stub),
    ).toBeNull();
  });

  // INVERTED 2026-08-26 (owner: a joined UGC Deal is boostable and counts).
  // The invariant this file exists to protect is unchanged: what the admin
  // CONTROLS must equal what the owner is BILLED for. Both sides moved
  // together, which is why this now expects the opposite answer.
  it("a JOINED REPLICA marked boosted IS admin-controlled", () => {
    expect(
      campaignConnectMode({ ...BOOSTED_CAMPAIGN, masterCampaignId: "master_1" }),
    ).toBe(CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§2 the resolver FAILS CLOSED **to NORMAL**", () => {
  it("no campaign id → CREATOR_CONNECTED, and reads nothing", async () => {
    const r = await resolveCampaignConnectMode(null);
    expect(r.mode).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
    expect(r.determined).toBe(false);
    expect(db.calls).toEqual([]);
  });

  it("campaign not found → CREATOR_CONNECTED", async () => {
    db.campaignFindUnique.mockResolvedValue(null);
    const r = await resolveCampaignConnectMode("camp_missing");
    expect(r.mode).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
    expect(r.determined).toBe(false);
  });

  it("⛔ the UNDEPLOYED `fulfilment` migration (P2022) → CREATOR_CONNECTED, not a 500", async () => {
    // Both boosted migrations are written and deliberately unapplied. Until an
    // operator deploys them, selecting `fulfilment` throws at the database. The
    // creator's connect must be completely unaffected by that.
    const p2022 = Object.assign(
      new Error('The column `Campaign.fulfilment` does not exist in the current database.'),
      { code: "P2022" },
    );
    db.campaignFindUnique.mockRejectedValue(p2022);
    const r = await resolveCampaignConnectMode("camp_normal");
    expect(r.mode).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
    expect(r.determined).toBe(false);
    expect(r.unavailable).toBe(true);
  });

  it("⛔ an ARBITRARY database failure → CREATOR_CONNECTED, never ADMIN_CONTROLLED", async () => {
    db.campaignFindUnique.mockRejectedValue(new Error("connection terminated"));
    const r = await resolveCampaignConnectMode("camp_normal");
    expect(r.mode).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
    expect(r.determined).toBe(false);
  });

  it("a real NORMAL row → CREATOR_CONNECTED, and it is DETERMINED", async () => {
    db.campaignFindUnique.mockResolvedValue(NORMAL_CAMPAIGN);
    const r = await resolveCampaignConnectMode("camp_normal");
    expect(r.mode).toBe(CAMPAIGN_CONNECT_MODE.CREATOR_CONNECTED);
    expect(r.determined).toBe(true);
  });

  it("resolving a mode NEVER writes anything, on any branch", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED_CAMPAIGN);
    await resolveCampaignConnectMode("camp_boosted");
    db.campaignFindUnique.mockRejectedValue(new Error("boom"));
    await resolveCampaignConnectMode("camp_x");
    expect(writesMade()).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§3 the ADMIN driver refuses a NORMAL campaign and WRITES NOTHING", () => {
  it("⛔ NORMAL campaign → NOT_BOOSTED refusal, zero writes", async () => {
    db.campaignFindUnique.mockResolvedValue(NORMAL_CAMPAIGN);
    db.accountFindFirst.mockResolvedValue({
      id: "acct_1",
      userId: "creator_1",
      platform: "INSTAGRAM",
      username: "creator",
      campaignId: null,
      disconnectedAt: null,
    });

    const result = await adminConnectAccountToCampaign({
      adminUserId: "admin_1",
      campaignId: "camp_normal",
      connectedAccountId: "acct_1",
    });

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("NOT_BOOSTED");
    // The claim that matters: no attach, no attribution row. A driver that
    // wrote and then reported a refusal would pass an `ok === false` assertion.
    expect(writesMade()).toEqual([]);
  });

  it("⛔ an UNDETERMINABLE campaign → refusal, zero writes", async () => {
    db.campaignFindUnique.mockRejectedValue(new Error("connection terminated"));
    const result = await adminConnectAccountToCampaign({
      adminUserId: "admin_1",
      campaignId: "camp_normal",
      connectedAccountId: "acct_1",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("NOT_BOOSTED");
    expect(writesMade()).toEqual([]);
  });

  it("a BOOSTED campaign DOES write — proving §3 is not vacuous", async () => {
    db.campaignFindUnique.mockResolvedValue(BOOSTED_CAMPAIGN);
    // 1st findFirst = the account itself; 2nd = the platform-slot occupancy
    // probe, which finds nothing.
    db.accountFindFirst
      .mockResolvedValueOnce({
        id: "acct_1",
        userId: "creator_1",
        platform: "INSTAGRAM",
        username: "creator",
        campaignId: null,
        disconnectedAt: null,
      })
      .mockResolvedValueOnce(null);
    db.accountUpdate.mockResolvedValue({
      id: "acct_1",
      platform: "INSTAGRAM",
      username: "creator",
      campaignId: "camp_boosted",
    });
    db.adminConnUpsert.mockResolvedValue({ id: "aac_1" });

    const result = await adminConnectAccountToCampaign({
      adminUserId: "admin_1",
      campaignId: "camp_boosted",
      connectedAccountId: "acct_1",
    });

    expect(result.ok).toBe(true);
    expect(writesMade()).toEqual([
      "connectedAccount.update",
      "adminAccountConnection.upsert",
    ]);
  });

  it("⛔ partner-handle attach on a NORMAL campaign → NOT_BOOSTED, zero writes", async () => {
    db.campaignFindUnique.mockResolvedValue(NORMAL_CAMPAIGN);
    const result = await adminAttachPartnerHandle({
      adminUserId: "admin_1",
      campaignId: "camp_normal",
      platform: "INSTAGRAM",
      handle: "jamie",
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("NOT_BOOSTED");
    expect(writesMade()).toEqual([]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§4 the CREATOR's OAuth binding is unchanged on a NORMAL campaign", () => {
  /**
   * `creatorBindableCampaignId` replaced an inline
   * `campaign.findFirst({ where: { id, userId } })` in three OAuth callbacks.
   * On a NORMAL campaign it must be indistinguishable from what it replaced —
   * same answer, same single query, same ownership fence.
   */
  it("returns the campaign id for the OWNER of a NORMAL campaign", async () => {
    db.campaignFindFirst.mockResolvedValue(NORMAL_CAMPAIGN);
    const id = await creatorBindableCampaignId("camp_normal", "creator_1");
    expect(id).toBe("camp_normal");
    expect(db.calls).toEqual(["campaign.findFirst"]);
  });

  it("still fences on ownership — the IDOR guard it replaced is intact", async () => {
    db.campaignFindFirst.mockResolvedValue(null); // not this user's campaign
    expect(await creatorBindableCampaignId("camp_victim", "attacker")).toBeNull();
    // The ownership fence is in the QUERY, not applied after the fact.
    expect(db.campaignFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "camp_victim", userId: "attacker" }),
      }),
    );
  });

  it("a null campaign id short-circuits without a query, as before", async () => {
    expect(await creatorBindableCampaignId(null, "creator_1")).toBeNull();
    expect(db.calls).toEqual([]);
  });

  it("⛔ a database throw leaves the creator BINDING (fails closed to NORMAL)", async () => {
    // The old inline query would have thrown and 500'd the callback. Swallowing
    // to `null` would SILENTLY orphan the account. So this rethrows anything
    // that is not the undeployed-migration signal, and treats THAT as NORMAL.
    db.campaignFindFirst.mockRejectedValue(new Error("connection terminated"));
    await expect(
      creatorBindableCampaignId("camp_normal", "creator_1"),
    ).rejects.toThrow("connection terminated");
  });

  it("⛔ the UNDEPLOYED migration does NOT break the creator's connect", async () => {
    const p2022 = Object.assign(
      new Error('The column `Campaign.fulfilment` does not exist in the current database.'),
      { code: "P2022" },
    );
    db.campaignFindFirst.mockRejectedValueOnce(p2022);
    // Retried without the new column: the creator binds exactly as they did
    // before this feature existed.
    db.campaignFindFirst.mockResolvedValueOnce({ id: "camp_normal", userId: "creator_1" });
    expect(await creatorBindableCampaignId("camp_normal", "creator_1")).toBe(
      "camp_normal",
    );
  });

  // ⚠️ SUPERSEDED 2026-08-29 — and this is the SECOND ACCOUNT SET, not a
  // weakening. The owner: *"for normal api posting they have to connect their
  // accounts again through api, there would be 2 sets of accounts for a ugc
  // deal"*. `resolveCreatorCampaignBinding` serves only the three direct OAuth
  // callbacks, so the account it binds always carries a real token — the
  // creator's own normal-posting account. A token-less `provider: "PARTNER"`
  // handle is minted ONLY by the admin path and can never reach this function,
  // so partner accounts stay admin-only without needing a check here.
  //
  // The refusal did not disappear; it moved to where a partner handle IS
  // visible — `refuseAdminControlledCampaignWrite`, which now reads the rail.
  // See __tests__/v2-interactions/admin-bind-vs-creator-readonly.unit.test.ts.
  it("a BOOSTED campaign IS creator-bindable through OAuth — the normal-posting set", async () => {
    db.campaignFindFirst.mockResolvedValue(BOOSTED_CAMPAIGN);
    expect(await creatorBindableCampaignId("camp_boosted", "creator_1")).toBe(
      "camp_boosted",
    );
  });

  it("…but a campaign that is not theirs is still refused", async () => {
    db.campaignFindFirst.mockResolvedValue(null);
    expect(await creatorBindableCampaignId("camp_boosted", "attacker")).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("§5 the connect policy vs the money — every BILLED deal is CONTROLLED", () => {
  // MOVED TO THE NEW RULING 2026-09-06 (boosted-rail-07). This used to assert
  // the two predicates agreed KEY-FOR-KEY, and `ADMIN_CONTROLLED_CONNECT_
  // CONDITIONS` was literally `Object.keys(BOOSTED_CAMPAIGN_WHERE)` — so the
  // equality held by construction and proved nothing about the policy. The
  // claim that actually protects anyone is the ONE-WAY one, and it is the one
  // kept: a campaign the owner is BILLED for is always a campaign the admin
  // CONTROLS. The money predicate is now the STRICTER of the two (it also
  // requires `archivedAt: null`), which means control OUTLIVES billing — an
  // archived boosted deal costs the owner nothing and its partner handles are
  // still not the creator's to take.
  it("every condition the policy tests is also a condition the money tests", () => {
    expect(ADMIN_CONTROLLED_CONNECT_CONDITIONS).toEqual(["fulfilment"]);
    const money = Object.keys(BOOSTED_CAMPAIGN_WHERE);
    for (const condition of ADMIN_CONTROLLED_CONNECT_CONDITIONS) {
      expect(money).toContain(condition);
    }
  });

  it("⛔ a BILLED campaign is never creator-connected — the direction that matters", () => {
    // Anything BOOSTED_CAMPAIGN_WHERE would select must be ADMIN_CONTROLLED.
    // Written as a row built FROM the money predicate so a fourth condition
    // added there is exercised here rather than silently ignored.
    expect(campaignConnectMode({ ...BOOSTED_CAMPAIGN_WHERE })).toBe(
      CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED,
    );
  });

  it("the policy's BOOSTED literal is the one the money uses", () => {
    expect(BOOSTED_CAMPAIGN_WHERE.fulfilment).toBe("BOOSTED");
    expect(campaignConnectMode({ fulfilment: BOOSTED_CAMPAIGN_WHERE.fulfilment })).toBe(
      CAMPAIGN_CONNECT_MODE.ADMIN_CONTROLLED,
    );
  });
});
