/**
 * The boosted invariant on the two PFM write paths — BOTH RULINGS, IN ORDER.
 *
 * ═══ RULING 1 (original) — the hole this file was written for ══════════════
 * `POST /api/accounts/sync-from-pfm` and `GET /api/oauth/post-for-me/callback`
 * each check that the requested campaign BELONGS to the caller and then hand it
 * straight to `reconcilePfmAccounts`. Neither ever asked whether the campaign is
 * BOOSTED — i.e. one whose posting account an ADMIN binds, not the creator.
 *
 * They both bind through THIS function, so the check lives here rather than in
 * two routes: a third caller gets it for free. That is the whole point of the
 * shared guard — the invariant reached only 4 of 7 write paths precisely because
 * each new path re-derived its own campaign lookup.
 *
 * ═══ RULING 2 (2026-08-29) — SUPERSEDES ONE HALF OF RULING 1 ═══════════════
 * A boosted deal now carries TWO account sets. The owner, four times over:
 *
 *   *"for boosted camapigns they should be able to post normally with api or
 *    boosted, with boosted posting being defualt on toggle, nomral campagins
 *    can only post normally"*
 *   *"also for normal api posting they have to connect their accounts again
 *    through api, there would be 2 sets of accounts for a ugc deal"*
 *
 * The second set is the creator's OWN OAuth accounts, and THIS function is the
 * main path that populates them — every account it reconciles came out of
 * Post-for-Me's OAuth flow. So the blanket "boosted campaign ⇒ refuse every
 * creator bind" made the second set impossible to fill.
 *
 * ⚠️ WHAT RULING 2 DID **NOT** OVERTURN, AND IT IS NARROWER THAN IT LOOKS. The
 * refusal did not go away; it moved from the CAMPAIGN to the ACCOUNT. A
 * token-less `provider: "PARTNER"` handle is still the admin's alone — a
 * creator-initiated request may neither bind one nor DETACH one. Only the
 * question changed, from "is this campaign boosted" to "is this account the
 * partner's", answered by `hasApiRail` inside
 * `lib/connected-account/campaign-bind-guard.ts`. The suites below are split
 * along exactly that line: the "still refuses" block is the surviving half of
 * ruling 1 and keeps its full force.
 *
 * ⚠️ THE FAIL-OPEN CASE IS TESTED TOO, AND IT IS NOT AN OVERSIGHT. On a database
 * error — realistically the `fulfilment` column not existing yet — the guard
 * returns "allowed" and the attach proceeds exactly as it did before the
 * feature. `campaignConnectMode` fails closed to CREATOR_CONNECTED for the same
 * reason: the NEW power is the admin's, so a bad read must never lock every
 * creator out of binding their own accounts. Sibling suites in this directory
 * mock `campaign` without `findMany`, and they still pass for this reason.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockAxiosGet = vi.fn();
const mockFindUnique = vi.fn();
const mockFindFirst = vi.fn();
const mockUpsert = vi.fn();
const mockUpdateMany = vi.fn();
const mockUpdate = vi.fn();
const mockCampaignFindFirst = vi.fn();
const mockCampaignFindMany = vi.fn();

vi.mock("axios", () => ({
  default: { get: (...args: unknown[]) => mockAxiosGet(...args) },
  isAxiosError: (err: unknown): boolean =>
    Boolean(
      err &&
        typeof err === "object" &&
        (err as { isAxiosError?: boolean }).isAxiosError === true,
    ),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectedAccount: {
      findUnique: (...a: unknown[]) => mockFindUnique(...a),
      findFirst: (...a: unknown[]) => mockFindFirst(...a),
      upsert: (...a: unknown[]) => mockUpsert(...a),
      updateMany: (...a: unknown[]) => mockUpdateMany(...a),
      update: (...a: unknown[]) => mockUpdate(...a),
    },
    campaign: {
      findFirst: (...a: unknown[]) => mockCampaignFindFirst(...a),
      findMany: (...a: unknown[]) => mockCampaignFindMany(...a),
    },
    platformPost: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (v: string) => `encrypted:${v}` }));
vi.mock("@/lib/queue", () => ({
  matchJobId: (u: string) => `match:${u}`,
  matchQueue: { add: vi.fn() },
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
}));
vi.mock("@/lib/providers/post-for-me", () => ({
  postForMeProvider: { syncPosts: vi.fn() },
}));
vi.mock("@/lib/sync/follower-sync", () => ({ syncFollowerCount: vi.fn() }));
vi.mock("@/lib/accounts/retire-superseded", () => ({
  retireSupersededAccounts: vi.fn().mockResolvedValue([]),
}));

const ORIGINAL_ENV = process.env;

const BOOSTED = {
  id: "camp_boosted",
  userId: "user-1",
  fulfilment: "BOOSTED",
  archivedAt: null,
  masterCampaignId: null,
};
const NORMAL = {
  id: "camp_normal",
  userId: "user-1",
  fulfilment: "NORMAL",
  archivedAt: null,
  masterCampaignId: null,
};

/**
 * The creator's OWN OAuth row: a real (encrypted) token, so `hasApiRail` is
 * true. This is the "second set" a boosted deal now carries.
 */
const OWN_OAUTH_ROW = {
  id: "acct_own",
  platform: "INSTAGRAM",
  platformUserId: "ig-1",
  username: "creator",
  campaignId: null,
  disconnectedAt: null,
  accessToken: "encrypted:pfm:sa_ig",
};

/**
 * A PARTNER handle, exactly as `upsertPartnerHandleAccount` mints it
 * (`lib/connected-account/admin-connect.ts`): empty token, `PARTNER` provider,
 * `partner:` platformUserId. Admin-set, and still untouchable by a creator.
 */
const PARTNER_ROW = {
  id: "acct_partner",
  platform: "INSTAGRAM",
  platformUserId: "partner:brandhandle",
  username: "brandhandle",
  provider: "PARTNER",
  campaignId: null,
  disconnectedAt: null,
  accessToken: "",
};

/** The local row `reconcilePfmAccounts` finds for the incoming PFM account. */
let existingRow: Record<string, unknown> | null = null;
/** Rows the bind guard can read by id when it checks the rail. */
let railRowsById: Record<string, { accessToken: string | null }> = {};

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  process.env = { ...ORIGINAL_ENV, POST_FOR_ME_API_KEY: "pfm_test_key" };

  existingRow = null;
  railRowsById = {
    [OWN_OAUTH_ROW.id]: { accessToken: OWN_OAUTH_ROW.accessToken },
    [PARTNER_ROW.id]: { accessToken: PARTNER_ROW.accessToken },
  };

  // One INSTAGRAM account waiting to be bound.
  mockAxiosGet.mockResolvedValue({
    data: {
      data: [
        {
          id: "sa_ig",
          platform: "instagram",
          username: "creator",
          user_id: "ig-1",
          status: "connected",
        },
      ],
    },
  });
  // Two different callers share `connectedAccount.findUnique`: the reconciler
  // looks the row up by its (userId, platform, platformUserId) key, and the
  // bind guard reads the rail by primary key. Route on the where-clause shape.
  mockFindUnique.mockImplementation(async (args: { where?: { id?: string } }) =>
    args?.where?.id ? (railRowsById[args.where.id] ?? null) : existingRow,
  );
  mockFindFirst.mockResolvedValue(null); // no platform-slot conflict
  mockUpdateMany.mockResolvedValue({ count: 0 });
  mockUpsert.mockImplementation(async (args: Record<string, never>) => ({
    id: "local-new",
    platform: "INSTAGRAM",
    username: "creator",
    campaignId:
      (args as { create?: { campaignId?: string } }).create?.campaignId ?? null,
  }));
});

afterEach(() => {
  process.env = ORIGINAL_ENV;
});

async function reconcile(attachCampaignId: string | null) {
  const { reconcilePfmAccounts } = await import("../pfm-reconcile");
  return reconcilePfmAccounts({
    userId: "user-1",
    attachCampaignId,
    connectedPlatform: "INSTAGRAM",
  });
}

/** The campaignId the upsert actually wrote, or null when it wrote none. */
function boundCampaignId(): string | null {
  const call = mockUpsert.mock.calls[0]?.[0] as
    | { create?: { campaignId?: string }; update?: { campaignId?: string } }
    | undefined;
  return call?.create?.campaignId ?? call?.update?.campaignId ?? null;
}

// ═══════════════════════════════════════════════════════════════════════════
// RULING 2 — the second account set. These four are the behaviour that was
// impossible before 2026-08-29.
// ═══════════════════════════════════════════════════════════════════════════
describe("a creator CAN connect their own accounts to a boosted campaign", () => {
  it("binds the creator's OWN OAuth account to a BOOSTED campaign", async () => {
    // The exact case the owner asked for: the normal-API-posting set on a deal
    // whose default rail is boosted.
    existingRow = OWN_OAUTH_ROW;
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(boundCampaignId()).toBe("camp_boosted");
  });

  it("treats a BRAND-NEW row as API-rail — bound, with no rail read at all", async () => {
    // PFM cannot mint a partner handle: `upsertPartnerHandleAccount` is the
    // only writer of `accessToken: ""` + `provider: "PARTNER"`, and the upsert
    // in pfm-reconcile always writes `encrypt("pfm:<id>")`. So a row that does
    // not exist yet is API-rail by construction and needs no query to prove it.
    existingRow = null;
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(boundCampaignId()).toBe("camp_boosted");
    // HOT PATH: the campaign is never even read for a brand-new account.
    expect(mockCampaignFindMany).not.toHaveBeenCalled();
  });

  it("adds the just-connected account without detaching the creator's other account", async () => {
    // The slot-eviction path is unchanged when BOTH accounts are the creator's.
    existingRow = null;
    mockFindFirst.mockResolvedValue({
      id: OWN_OAUTH_ROW.id,
      campaignId: "camp_boosted",
    });
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(mockUpdate).not.toHaveBeenCalled();
    expect(boundCampaignId()).toBe("camp_boosted");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE PER-RAIL PLATFORM SLOT (2026-08-29) — the blocker that had to go first.
//
// Every "one account per platform per campaign" query in the codebase read
// `{ campaignId, platform, disconnectedAt: null }`. On a boosted deal the
// partner's Instagram already sat in that slot, so the creator connecting THEIR
// Instagram either lost the conflict (stayed orphaned, silently) or evicted the
// partner. Two sets of accounts cannot exist under one slot, so the slot gained
// a third component: the RAIL (`sameRailWhere`).
// ═══════════════════════════════════════════════════════════════════════════
describe("the platform slot is per RAIL, so both sets fit on one deal", () => {
  it("the unscoped poll's 'deal already has one' probe asks only about API-RAIL accounts", async () => {
    // An unscoped poll adds an OLD unassigned account only when the deal has
    // none on this platform (2026-10-23, pfm-reconcile-one-channel.test.ts).
    // That probe must never count the partner's handle in the other rail.
    existingRow = OWN_OAUTH_ROW;
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    const probe = mockFindFirst.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(probe.where).toMatchObject({
      campaignId: "camp_boosted",
      platform: "INSTAGRAM",
      disconnectedAt: null,
      accessToken: { not: "" },
    });
    expect(boundCampaignId()).toBe("camp_boosted");
  });

  it("a partner Instagram in the partner slot does NOT block the creator's own Instagram", async () => {
    // The real-database behaviour, expressed through the mock: the partner row
    // exists on this campaign's INSTAGRAM, but the rail-filtered probe does not
    // match it, so there is no conflict and the creator's account binds.
    existingRow = OWN_OAUTH_ROW;
    mockFindFirst.mockImplementation(
      async (args: { where?: { accessToken?: unknown } }) =>
        args?.where?.accessToken === undefined
          ? { id: PARTNER_ROW.id, campaignId: "camp_boosted" }
          : null,
    );
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    // Both sets now live on one deal…
    expect(boundCampaignId()).toBe("camp_boosted");
    // …and the partner's row was never written to. Not evicted, not orphaned,
    // not re-pointed.
    expect(mockUpdate).not.toHaveBeenCalled();
    // The only updateMany this pass runs is the unrelated soft-disconnect
    // sweep, and it is fenced to `provider: "POST_FOR_ME"` — a PARTNER row is
    // structurally out of its reach.
    for (const [args] of mockUpdateMany.mock.calls) {
      expect((args as { where: { provider?: string } }).where.provider).toBe(
        "POST_FOR_ME",
      );
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// RULING 1, SURVIVING HALF — a PARTNER account is the admin's. Narrowing the
// guard must never become unlocking it.
// ═══════════════════════════════════════════════════════════════════════════
describe("a PFM connect still cannot touch a PARTNER account", () => {
  it("refuses to bind a partner handle to a boosted campaign", async () => {
    existingRow = PARTNER_ROW;
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(mockUpsert).toHaveBeenCalled(); // the account still syncs…
    expect(boundCampaignId()).toBeNull(); // …it is just not bound
  });

  it("never evicts the boosted campaign's partner account either", async () => {
    // The attach path moves any OTHER account off the campaign's platform slot.
    // A detach is a write, so the guard is asked about the account being
    // EVICTED — that is what stops a creator's stray reconnect from unbinding
    // the handle an admin set.
    existingRow = null;
    mockFindFirst.mockResolvedValue({
      id: PARTNER_ROW.id,
      campaignId: "camp_boosted",
    });
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(mockUpdate).not.toHaveBeenCalled();
    // The creator account joins alongside the partner; neither is detached.
    expect(boundCampaignId()).toBe("camp_boosted");
  });

  it("refuses even when the row is unreadable — unproven is not allowed", async () => {
    existingRow = PARTNER_ROW;
    railRowsById = {}; // guard's rail read finds nothing
    mockCampaignFindMany.mockResolvedValue([BOOSTED]);

    await reconcile("camp_boosted");

    expect(boundCampaignId()).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// UNTOUCHED BY EITHER RULING.
// ═══════════════════════════════════════════════════════════════════════════
describe("everything outside a boosted deal is unchanged", () => {
  it("still binds normally on a NORMAL campaign (brand-new row)", async () => {
    existingRow = null;
    mockCampaignFindMany.mockResolvedValue([NORMAL]);

    await reconcile("camp_normal");

    expect(boundCampaignId()).toBe("camp_normal");
  });

  it("still binds normally on a NORMAL campaign (existing row)", async () => {
    existingRow = OWN_OAUTH_ROW;
    mockCampaignFindMany.mockResolvedValue([NORMAL]);

    await reconcile("camp_normal");

    expect(boundCampaignId()).toBe("camp_normal");
  });

  it("a passive sync asks nothing — no campaign id, no query", async () => {
    existingRow = OWN_OAUTH_ROW;

    await reconcile(null);

    expect(mockCampaignFindMany).not.toHaveBeenCalled();
  });

  it("fails open to the pre-feature behaviour when the campaign read throws", async () => {
    // e.g. the `fulfilment` migration is not deployed. Locking creators out on
    // a bad read would be a total outage of account binding. Uses an EXISTING
    // row so the guard's campaign read is actually reached.
    existingRow = OWN_OAUTH_ROW;
    mockCampaignFindMany.mockRejectedValue(
      Object.assign(new Error("column does not exist"), { code: "P2022" }),
    );

    await reconcile("camp_normal");

    expect(boundCampaignId()).toBe("camp_normal");
  });
});
