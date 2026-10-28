/**
 * Retiring the row a cross-provider reconnect superseded.
 *
 * Direction, since 2026-08-24: the OUTSTAND row is the dead one and the
 * POST_FOR_ME row is the survivor. See OLD_OUTSTAND below.
 *
 * Every case here FAILS on the code as it shipped: the Outstand callback
 * upserted on (userId, platform, platformUserId), a key that cannot match
 * across providers, so the old Post-for-Me row survived live beside the new
 * one and kept all of the scheduled work.
 *
 * The db is a tiny in-memory fake rather than a mocked Prisma client: the
 * ordering (re-point, then retire) and the unique-key collision are the parts
 * that can actually be got wrong, and neither is observable through a stack of
 * `vi.fn()` assertions.
 */
import { describe, it, expect } from "vitest";
import {
  findSupersededAccounts,
  normalizeHandle,
  retireSupersededAccounts,
  type SurvivingAccount,
} from "@/lib/accounts/retire-superseded";

type Account = {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  platformUserId: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
  /** "" = the token-less partner rail; anything else = API rail. Default API. */
  accessToken?: string;
};

type Target = {
  id: string;
  scheduledPostId: string;
  connectedAccountId: string;
  status: string;
  publishedAt: Date | null;
  platformPostId: string | null;
};

type Post = { id: string; status: string };

/** Minimal Prisma-shaped fake covering exactly the calls the module makes. */
function makeDb(accounts: Account[], targets: Target[], posts: Post[]) {
  const postStatus = (id: string) =>
    posts.find((p) => p.id === id)?.status ?? "SCHEDULED";

  return {
    connectedAccount: {
      findMany: async ({ where }: any) =>
        accounts
          .filter(
            (a) =>
              a.userId === where.userId &&
              a.platform === where.platform &&
              a.disconnectedAt === null &&
              a.id !== where.id.not &&
              a.provider !== where.provider.not &&
              // sameRailWhere: `{ accessToken: "" }` or `{ accessToken: { not: "" } }`.
              (where.accessToken === undefined ||
                (where.accessToken === ""
                  ? (a.accessToken ?? "enc") === ""
                  : (a.accessToken ?? "enc") !== "")),
          )
          .map((a) => ({
            id: a.id,
            username: a.username,
            provider: a.provider,
            campaignId: a.campaignId,
          })),
      update: async ({ where, data }: any) => {
        const a = accounts.find((x) => x.id === where.id)!;
        Object.assign(a, data);
        return a;
      },
      updateMany: async ({ where, data }: any) => {
        const hit = accounts.filter((a) => where.id.in.includes(a.id));
        hit.forEach((a) => Object.assign(a, data));
        return { count: hit.length };
      },
    },
    postTarget: {
      findMany: async ({ where }: any) => {
        const rows = targets.filter((t) => {
          if (where.connectedAccountId?.in)
            return where.connectedAccountId.in.includes(t.connectedAccountId);
          return t.connectedAccountId === where.connectedAccountId;
        });
        return rows
          .filter((t) => {
            if (where.status && t.status !== where.status) return false;
            if (where.publishedAt === null && t.publishedAt !== null) return false;
            if (where.platformPostId === null && t.platformPostId !== null)
              return false;
            if (
              where.scheduledPost?.status &&
              postStatus(t.scheduledPostId) !== where.scheduledPost.status
            )
              return false;
            if (
              where.scheduledPostId?.in &&
              !where.scheduledPostId.in.includes(t.scheduledPostId)
            )
              return false;
            return true;
          })
          .map((t) => ({ id: t.id, scheduledPostId: t.scheduledPostId }));
      },
      updateMany: async ({ where, data }: any) => {
        const hit = targets.filter((t) => where.id.in.includes(t.id));
        hit.forEach((t) => Object.assign(t, data));
        return { count: hit.length };
      },
    },
  } as any;
}

/**
 * The superseded row. It was a POST_FOR_ME row until 2026-08-24, when the
 * owner cancelled Outstand and the direction of every real reconnect flipped:
 * creators now leave Outstand FOR Post for Me, not the other way round. A
 * retired provider can never be the survivor, so the fixtures have to face the
 * way production does or they pin a rule the code no longer has.
 */
const OLD_OUTSTAND: Account = {
  id: "ca_old",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "OUTSTAND",
  platformUserId: "28233288879639",
  campaignId: "camp_1",
  disconnectedAt: null,
};

/** The row the creator just reconnected and can see working. */
const NEW_PFM: Account = {
  id: "ca_new",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "POST_FOR_ME",
  platformUserId: "17841426004801",
  campaignId: "camp_1",
  disconnectedAt: null,
};

const survivorOf = (a: Account): SurvivingAccount => ({
  id: a.id,
  userId: a.userId,
  platform: a.platform,
  username: a.username,
  provider: a.provider,
  platformUserId: a.platformUserId,
  campaignId: a.campaignId,
});

describe("a retired provider can never be the survivor", () => {
  it("makes no match when the surviving row is itself on a retired provider", async () => {
    // Production 2026-08-24, INSTAGRAM @quadtradewayz: the OUTSTAND row was
    // NEWER than the POST_FOR_ME row that held 62 published posts and the
    // campaign link. Every caller here picks a survivor by recency, so without
    // this clause the dead row wins and the creator's earning account is the
    // one soft-retired. Outstand answers HTTP 402 on every route, so there is
    // no reading under which that row should survive anything.
    const accounts = [{ ...NEW_PFM }, { ...OLD_OUTSTAND }];
    const db = makeDb(accounts, [], []);

    expect(await findSupersededAccounts(survivorOf(OLD_OUTSTAND), db)).toEqual([]);

    // ...and the full pass writes nothing at all.
    const result = await retireSupersededAccounts(survivorOf(OLD_OUTSTAND), db);
    expect(result.retiredAccountIds).toEqual([]);
    expect(accounts.find((a) => a.id === "ca_new")!.disconnectedAt).toBeNull();
  });

  it("still retires the retired row when the LIVE row is the survivor", async () => {
    const accounts = [{ ...NEW_PFM }, { ...OLD_OUTSTAND }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(NEW_PFM), db);

    expect(result.retiredAccountIds).toEqual(["ca_old"]);
    expect(accounts.find((a) => a.id === "ca_old")!.disconnectedAt).toBeInstanceOf(Date);
  });
});

describe("a boosted PARTNER account is never superseded (Gannan, Folk, 2026-10-05)", () => {
  // Production 2026-10-06T01:41:52Z: a passive /api/accounts/sync-from-pfm
  // reconciled his Post-for-Me Instagram @lockinwithragz on the BOOSTED Folk
  // deal, matched the admin-set PARTNER Instagram with the same handle as a
  // "cross-provider reconnect", retired it, and re-pointed its scheduled
  // boosted target onto the API account. The two rails are separate slots by
  // design (lib/connected-account/rails.ts sameRailWhere): same handle, two
  // accounts, both live.
  const PARTNER_IG: Account = {
    id: "ca_partner",
    userId: "u1",
    platform: "INSTAGRAM",
    username: "lockinwithragz",
    provider: "PARTNER",
    platformUserId: "partner:swello:718",
    campaignId: "camp_boosted",
    disconnectedAt: null,
    accessToken: "",
  };
  const API_IG: Account = {
    id: "ca_api",
    userId: "u1",
    platform: "INSTAGRAM",
    username: "lockinwithragz",
    provider: "POST_FOR_ME",
    platformUserId: "17841425407560231",
    campaignId: "camp_boosted",
    disconnectedAt: null,
  };

  it("an API reconnect leaves the PARTNER account live and its boosted targets in place", async () => {
    const accounts = [{ ...PARTNER_IG }, { ...API_IG }];
    const targets: Target[] = [
      { id: "t_boost", scheduledPostId: "p1", connectedAccountId: "ca_partner", status: "SCHEDULED", publishedAt: null, platformPostId: null },
    ];
    const db = makeDb(accounts, targets, [{ id: "p1", status: "SCHEDULED" }]);

    expect(await findSupersededAccounts(survivorOf(API_IG), db)).toEqual([]);
    const result = await retireSupersededAccounts(survivorOf(API_IG), db);

    expect(result.retiredAccountIds).toEqual([]);
    expect(accounts.find((a) => a.id === "ca_partner")!.disconnectedAt).toBeNull();
    expect(targets[0].connectedAccountId).toBe("ca_partner");
  });

  it("a PARTNER survivor never retires the creator's API account", async () => {
    const accounts = [{ ...PARTNER_IG }, { ...API_IG }];
    const db = makeDb(accounts, [], []);
    expect(await findSupersededAccounts(survivorOf(PARTNER_IG), db)).toEqual([]);
  });
});

describe("normalizeHandle", () => {
  it("ignores case, whitespace and a leading @", () => {
    expect(normalizeHandle("  @FTC.Develops ")).toBe("ftc.develops");
    expect(normalizeHandle(null)).toBe("");
  });
});

describe("retireSupersededAccounts", () => {
  it("leaves exactly ONE live account after a cross-provider reconnect", async () => {
    const accounts = [{ ...OLD_OUTSTAND }, { ...NEW_PFM }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual(["ca_old"]);
    const live = accounts.filter((a) => a.disconnectedAt === null);
    expect(live.map((a) => a.id)).toEqual(["ca_new"]);
    // Soft, never destructive — the row is still there to hold its history.
    expect(accounts).toHaveLength(2);
  });

  it("re-points a pending target and refuses to touch a published one", async () => {
    const accounts = [{ ...OLD_OUTSTAND }, { ...NEW_PFM }];
    const targets: Target[] = [
      {
        id: "t_pending",
        scheduledPostId: "sp_1",
        connectedAccountId: "ca_old",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
      {
        id: "t_published",
        scheduledPostId: "sp_2",
        connectedAccountId: "ca_old",
        status: "PUBLISHED",
        publishedAt: new Date("2026-07-01"),
        platformPostId: "ig_abc",
      },
      {
        id: "t_failed",
        scheduledPostId: "sp_3",
        connectedAccountId: "ca_old",
        status: "FAILED",
        publishedAt: null,
        platformPostId: null,
      },
    ];
    const posts: Post[] = [
      { id: "sp_1", status: "SCHEDULED" },
      { id: "sp_2", status: "PUBLISHED" },
      { id: "sp_3", status: "FAILED" },
    ];
    const db = makeDb(accounts, targets, posts);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.repointedTargetIds).toEqual(["t_pending"]);
    expect(targets[0].connectedAccountId).toBe("ca_new");
    // History and earnings attribution stay exactly where they were.
    expect(targets[1].connectedAccountId).toBe("ca_old");
    expect(targets[2].connectedAccountId).toBe("ca_old");
  });

  it("skips a pending target whose post already targets the survivor", async () => {
    const accounts = [{ ...OLD_OUTSTAND }, { ...NEW_PFM }];
    const targets: Target[] = [
      {
        id: "t_old",
        scheduledPostId: "sp_1",
        connectedAccountId: "ca_old",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
      {
        id: "t_new",
        scheduledPostId: "sp_1",
        connectedAccountId: "ca_new",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
    ];
    const db = makeDb(accounts, targets, [{ id: "sp_1", status: "SCHEDULED" }]);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    // Moving it would violate @@unique([scheduledPostId, connectedAccountId]).
    expect(result.repointedTargetIds).toEqual([]);
    expect(result.duplicateTargetIds).toEqual(["t_old"]);
    expect(targets[0].connectedAccountId).toBe("ca_old");
  });

  it("NEVER merges two genuinely different accounts on one platform", async () => {
    // The production 119-pair case: one creator, two real Instagram accounts,
    // both connected through the SAME provider.
    const accounts: Account[] = [
      { ...NEW_PFM, id: "ca_a", username: "brand.main", platformUserId: "111" },
      { ...NEW_PFM, id: "ca_b", username: "brand.alt", platformUserId: "222" },
    ];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual([]);
    expect(accounts.every((a) => a.disconnectedAt === null)).toBe(true);
  });

  it("NEVER retires a same-provider row even when the handles match", async () => {
    const accounts: Account[] = [
      { ...NEW_PFM, id: "ca_a", platformUserId: "111" },
      { ...NEW_PFM, id: "ca_b", platformUserId: "222" },
    ];
    const db = makeDb(accounts, [], []);
    expect(
      (await findSupersededAccounts(survivorOf(accounts[1]), db)).length,
    ).toBe(0);
  });

  it("makes no match when the callback fell back to the provider id as a handle", async () => {
    // The survivor's "handle" IS its own provider id, so there is nothing
    // honest to compare against.
    const accounts: Account[] = [
      { ...OLD_OUTSTAND, username: "17841426004801" },
      { ...NEW_PFM, username: "17841426004801" },
    ];
    const db = makeDb(accounts, [], []);
    expect(
      (await findSupersededAccounts(survivorOf(accounts[1]), db)).length,
    ).toBe(0);
  });

  it("does nothing at all on a first-time connect with no prior row", async () => {
    const accounts = [{ ...NEW_PFM, campaignId: null }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[0]), db);

    expect(result).toEqual({
      retiredAccountIds: [],
      repointedTargetIds: [],
      duplicateTargetIds: [],
      adoptedCampaignId: null,
    });
    expect(accounts[0].disconnectedAt).toBeNull();
  });

  it("carries the campaign link across when the new row has none", async () => {
    const accounts = [{ ...OLD_OUTSTAND }, { ...NEW_PFM, campaignId: null }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.adoptedCampaignId).toBe("camp_1");
    expect(accounts[1].campaignId).toBe("camp_1");
    // The retired row KEEPS its link (2026-08-20 money fix). Both pay paths
    // scope the earnings basis by `connectedAccount.campaign.brandId`, so
    // nulling it here erased every video this row published from the open
    // cycle. Retirement hides the row via `disconnectedAt`; it must not touch
    // the row's history. See lib/__tests__/retire-superseded-earnings-basis
    // .integration.test.ts for the end-to-end money assertion.
    expect(accounts[0].campaignId).toBe("camp_1");
  });

  it("keeps the campaign the creator picked during THIS connect", async () => {
    const accounts = [
      { ...OLD_OUTSTAND, campaignId: "camp_old" },
      { ...NEW_PFM, campaignId: "camp_chosen" },
    ];
    const db = makeDb(accounts, [], []);

    await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(accounts[1].campaignId).toBe("camp_chosen");
  });
});

/**
 * Cases the first pass left open. Each one is reachable in production:
 * a creator who moved through BOTH old providers, a handle stored with the
 * @ and the original casing the platform showed, a callback that sent an
 * empty username, and the write ORDER the module's own header says matters.
 */
describe("retireSupersededAccounts — the rest of the surface", () => {
  it("retires EVERY superseded provider row, not just the first", async () => {
    // A creator who went META_DIRECT → POST_FOR_ME → OUTSTAND has two dead
    // rows. Retiring one of them leaves the card duplicated all the same.
    const accounts: Account[] = [
      { ...OLD_OUTSTAND, id: "ca_meta", provider: "META_DIRECT", platformUserId: "1" },
      { ...OLD_OUTSTAND, id: "ca_outstand", platformUserId: "2" },
      { ...NEW_PFM },
    ];
    const targets: Target[] = [
      {
        id: "t_meta",
        scheduledPostId: "sp_1",
        connectedAccountId: "ca_meta",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
      {
        id: "t_pfm",
        scheduledPostId: "sp_2",
        connectedAccountId: "ca_outstand",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
    ];
    const db = makeDb(accounts, targets, [
      { id: "sp_1", status: "SCHEDULED" },
      { id: "sp_2", status: "SCHEDULED" },
    ]);

    const result = await retireSupersededAccounts(survivorOf(accounts[2]), db);

    expect(result.retiredAccountIds.sort()).toEqual(["ca_meta", "ca_outstand"]);
    expect(result.repointedTargetIds.sort()).toEqual(["t_meta", "t_pfm"]);
    expect(accounts.filter((a) => a.disconnectedAt === null).map((a) => a.id)).toEqual(
      ["ca_new"],
    );
    expect(targets.every((t) => t.connectedAccountId === "ca_new")).toBe(true);
  });

  it("matches a stored handle that differs only by @, case and whitespace", async () => {
    // Post for Me stored the handle as the platform rendered it; Outstand
    // sends it back bare and lowercased. A raw string compare misses this.
    const accounts = [
      { ...OLD_OUTSTAND, username: " @FTC.Develops " },
      { ...NEW_PFM, username: "ftc.develops" },
    ];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual(["ca_old"]);
  });

  it("makes no match when the callback sent an empty handle", async () => {
    const accounts = [
      { ...OLD_OUTSTAND, username: "" },
      { ...NEW_PFM, username: "" },
    ];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual([]);
    expect(accounts[0].disconnectedAt).toBeNull();
  });

  it("re-points the targets BEFORE stamping the old row", async () => {
    // The module header promises this order: a publish worker reading
    // mid-transaction must never see a retired account still holding
    // scheduled work, which would cancel a post that had somewhere to go.
    const accounts = [{ ...OLD_OUTSTAND }, { ...NEW_PFM }];
    const targets: Target[] = [
      {
        id: "t_pending",
        scheduledPostId: "sp_1",
        connectedAccountId: "ca_old",
        status: "SCHEDULED",
        publishedAt: null,
        platformPostId: null,
      },
    ];
    const base = makeDb(accounts, targets, [{ id: "sp_1", status: "SCHEDULED" }]);
    const order: string[] = [];
    const db = {
      ...base,
      connectedAccount: {
        ...base.connectedAccount,
        updateMany: async (args: any) => {
          order.push("retire");
          return base.connectedAccount.updateMany(args);
        },
      },
      postTarget: {
        ...base.postTarget,
        updateMany: async (args: any) => {
          order.push("repoint");
          return base.postTarget.updateMany(args);
        },
      },
    } as any;

    await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(order).toEqual(["repoint", "retire"]);
  });

  it("keeps the retired row's campaign link — it does NOT occupy a live slot", async () => {
    // This test asserted the OPPOSITE until 2026-08-20, on the stated grounds
    // that a retired row would occupy the "one account per platform per
    // campaign" slot behind the 409 in app/api/accounts/[id]/route.ts PATCH.
    // That justification was simply wrong: the guard's own query is
    //
    //     where: { campaignId, platform, disconnectedAt: null, id: { not: id } }
    //
    // so it has never been able to see a retired row. Clearing `campaignId`
    // bought nothing — and it cost creators money, because both pay paths
    // scope the earnings basis by `connectedAccount.campaign.brandId`.
    const accounts = [
      { ...OLD_OUTSTAND, campaignId: "camp_old" },
      { ...NEW_PFM, campaignId: "camp_chosen" },
    ];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    // The link survives, so the row's published history stays attributable.
    expect(accounts[0].campaignId).toBe("camp_old");
    // `disconnectedAt` is the ONLY thing retirement writes — and it is what
    // every live-account read (the 409 guard included) filters on.
    expect(accounts[0].disconnectedAt).toBeInstanceOf(Date);
    // The survivor adopted nothing, so the caller is told nothing was adopted.
    expect(result.adoptedCampaignId).toBeNull();
  });
});


describe("YouTube canonical channel identity", () => {
  it.each(["POST_FOR_ME", "YOUTUBE_DIRECT"])("%s never retires another channel with the same title", async (provider) => {
    const direct: Account = { ...NEW_PFM, id: "direct", platform: "YOUTUBE", provider: "YOUTUBE_DIRECT", platformUserId: "UCaaaaaaaaaaaaaaaaaaaaaa", username: "Shared title" };
    const other: Account = { ...direct, id: "other", provider: "POST_FOR_ME", platformUserId: "UCbbbbbbbbbbbbbbbbbbbbbb", campaignId: null };
    const survivor = provider === "POST_FOR_ME" ? other : direct;
    const accounts = [direct, other];
    const targets: Target[] = [{ id: "pending", scheduledPostId: "post", connectedAccountId: direct.id, status: "SCHEDULED", publishedAt: null, platformPostId: null }];
    const result = await retireSupersededAccounts(survivorOf(survivor), makeDb(accounts, targets, []));
    expect(result.retiredAccountIds).toEqual([]);
    expect(result.repointedTargetIds).toEqual([]);
    expect(accounts.every((a) => a.disconnectedAt === null)).toBe(true);
    expect(direct.campaignId).toBe("camp_1");
    expect(other.campaignId).toBeNull();
    expect(targets[0].connectedAccountId).toBe(direct.id);
  });

  it("does no read or write for YouTube, even if the caller's survivor is stale", async () => {
    const unexpected = async () => { throw new Error("YouTube must not enter handle cleanup"); };
    const result = await retireSupersededAccounts({ ...survivorOf(NEW_PFM), platform: "YOUTUBE" }, {
      connectedAccount: { findMany: unexpected, updateMany: unexpected },
      postTarget: { findMany: unexpected, updateMany: unexpected },
    } as any);
    expect(result.retiredAccountIds).toEqual([]);
  });
});
