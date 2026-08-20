/**
 * Retiring the row a cross-provider reconnect superseded.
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
              a.provider !== where.provider.not,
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

const OLD_PFM: Account = {
  id: "ca_old",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "POST_FOR_ME",
  platformUserId: "17841426004801",
  campaignId: "camp_1",
  disconnectedAt: null,
};

const NEW_OUTSTAND: Account = {
  id: "ca_new",
  userId: "u1",
  platform: "INSTAGRAM",
  username: "ftc.develops",
  provider: "OUTSTAND",
  platformUserId: "28233288879639",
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

describe("normalizeHandle", () => {
  it("ignores case, whitespace and a leading @", () => {
    expect(normalizeHandle("  @FTC.Develops ")).toBe("ftc.develops");
    expect(normalizeHandle(null)).toBe("");
  });
});

describe("retireSupersededAccounts", () => {
  it("leaves exactly ONE live account after a cross-provider reconnect", async () => {
    const accounts = [{ ...OLD_PFM }, { ...NEW_OUTSTAND }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual(["ca_old"]);
    const live = accounts.filter((a) => a.disconnectedAt === null);
    expect(live.map((a) => a.id)).toEqual(["ca_new"]);
    // Soft, never destructive — the row is still there to hold its history.
    expect(accounts).toHaveLength(2);
  });

  it("re-points a pending target and refuses to touch a published one", async () => {
    const accounts = [{ ...OLD_PFM }, { ...NEW_OUTSTAND }];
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
    const accounts = [{ ...OLD_PFM }, { ...NEW_OUTSTAND }];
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
      { ...OLD_PFM, id: "ca_a", username: "brand.main", platformUserId: "111" },
      { ...OLD_PFM, id: "ca_b", username: "brand.alt", platformUserId: "222" },
    ];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.retiredAccountIds).toEqual([]);
    expect(accounts.every((a) => a.disconnectedAt === null)).toBe(true);
  });

  it("NEVER retires a same-provider row even when the handles match", async () => {
    const accounts: Account[] = [
      { ...OLD_PFM, id: "ca_a", platformUserId: "111" },
      { ...OLD_PFM, id: "ca_b", platformUserId: "222" },
    ];
    const db = makeDb(accounts, [], []);
    expect(
      (await findSupersededAccounts(survivorOf(accounts[1]), db)).length,
    ).toBe(0);
  });

  it("makes no match when the callback fell back to the provider id as a handle", async () => {
    const accounts: Account[] = [
      { ...OLD_PFM, username: "28233288879639" },
      { ...NEW_OUTSTAND, username: "28233288879639" },
    ];
    const db = makeDb(accounts, [], []);
    expect(
      (await findSupersededAccounts(survivorOf(accounts[1]), db)).length,
    ).toBe(0);
  });

  it("does nothing at all on a first-time connect with no prior row", async () => {
    const accounts = [{ ...NEW_OUTSTAND, campaignId: null }];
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
    const accounts = [{ ...OLD_PFM }, { ...NEW_OUTSTAND, campaignId: null }];
    const db = makeDb(accounts, [], []);

    const result = await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(result.adoptedCampaignId).toBe("camp_1");
    expect(accounts[1].campaignId).toBe("camp_1");
    // and the retired row lets go of the slot
    expect(accounts[0].campaignId).toBeNull();
  });

  it("keeps the campaign the creator picked during THIS connect", async () => {
    const accounts = [
      { ...OLD_PFM, campaignId: "camp_old" },
      { ...NEW_OUTSTAND, campaignId: "camp_chosen" },
    ];
    const db = makeDb(accounts, [], []);

    await retireSupersededAccounts(survivorOf(accounts[1]), db);

    expect(accounts[1].campaignId).toBe("camp_chosen");
  });
});
