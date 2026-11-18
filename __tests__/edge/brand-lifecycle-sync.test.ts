/**
 * End-to-end lifecycle scenarios for brand↔creator inspiration sync.
 * Uses an in-memory Prisma mock so multiple lifecycle events can interact
 * and drift can be observed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

interface CampaignRow {
  id: string;
  userId: string;
  brandId: string | null;
}
interface AccountRow {
  userId: string;
  /** Campaign the account is attached to — campaign USAGE is what qualifies
   *  an account for the Same-Campaign Creators sync (not mere ownership). */
  campaignId: string | null;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
  disconnectedAt: Date | null;
}
interface RefreshLinkRow {
  id: string;
  campaignId: string;
  publicCreatorId: string | null;
  platform: "INSTAGRAM" | "TIKTOK" | null;
  username: string | null;
  origin: "MANUAL" | "CAMPAIGN";
}
interface PublicCreatorRow {
  id: string;
  platform: "INSTAGRAM" | "TIKTOK";
  username: string;
}
interface PayoutInfoRow {
  id: string;
  brandId: string;
  creatorId: string;
  method: string;
  details: string;
}

const store = vi.hoisted(() => ({
  campaigns: new Map<string, CampaignRow>(),
  memberships: [] as { brandId: string; creatorId: string }[],
  accounts: [] as AccountRow[],
  publicCreators: new Map<string, PublicCreatorRow>(),
  refreshLinks: new Map<string, RefreshLinkRow>(),
  payoutInfos: [] as PayoutInfoRow[],
  seq: 0,
}));

vi.mock("@/lib/prisma", () => {
  const genId = () => `id-${++store.seq}`;

  const prisma = {
    campaign: {
      findUnique: async ({ where }: any) => store.campaigns.get(where.id) ?? null,
      findMany: async ({ where, select, distinct }: any = {}) => {
        let list = [...store.campaigns.values()];
        if (where?.brandId !== undefined) {
          if (where.brandId === null) list = list.filter((c) => c.brandId === null);
          else if (where.brandId?.not === null)
            list = list.filter((c) => c.brandId !== null);
          else list = list.filter((c) => c.brandId === where.brandId);
        }
        if (where?.userId !== undefined) {
          if (typeof where.userId === "object" && "not" in where.userId) {
            list = list.filter((c) => c.userId !== where.userId.not);
          } else if (typeof where.userId === "object" && "in" in where.userId) {
            list = list.filter((c) => where.userId.in.includes(c.userId));
          } else {
            list = list.filter((c) => c.userId === where.userId);
          }
        }
        if (distinct?.includes("brandId")) {
          const seen = new Set<string | null>();
          list = list.filter((c) => {
            if (seen.has(c.brandId)) return false;
            seen.add(c.brandId);
            return true;
          });
        }
        return list.map((c) => {
          if (!select) return c;
          const out: any = {};
          for (const k of Object.keys(select)) out[k] = (c as any)[k];
          return out;
        });
      },
    },
    brandMembership: {
      findMany: async ({ where }: any = {}) => {
        let list = [...store.memberships];
        if (where?.brandId) list = list.filter((m) => m.brandId === where.brandId);
        if (where?.creatorId) list = list.filter((m) => m.creatorId === where.creatorId);
        return list.map((m) => ({ ...m }));
      },
    },
    connectedAccount: {
      findMany: async ({ where }: any = {}) => {
        let list = [...store.accounts];
        if (where?.userId !== undefined) {
          if (typeof where.userId === "object" && "in" in where.userId) {
            list = list.filter((a) => where.userId.in.includes(a.userId));
          } else {
            list = list.filter((a) => a.userId === where.userId);
          }
        }
        if (where?.campaignId?.in) {
          list = list.filter(
            (a) => a.campaignId !== null && where.campaignId.in.includes(a.campaignId),
          );
        }
        if (where?.platform?.in) {
          list = list.filter((a) => where.platform.in.includes(a.platform));
        }
        if (where?.disconnectedAt === null)
          list = list.filter((a) => a.disconnectedAt === null);
        return list.map((a) => ({ ...a }));
      },
    },
    postTarget: {
      // Campaign usage in this suite comes from account ATTACHMENT only — no
      // scheduled-post targets are modeled, so the posting-activity leg of
      // loadAccountsUsedByCampaigns always resolves empty.
      findMany: async () => [],
    },
    refreshTarget: {
      // No RefreshTarget rows are modeled — identity resolution always falls
      // through to the publicCreator upsert path.
      findMany: async () => [],
    },
    publicCreatorVideo: {
      // No videos are modeled, so the view-signal lookup finds none (as it did
      // when this read was a relation count on rows this store never returned).
      groupBy: async () => [],
    },
    publicCreator: {
      upsert: async ({ where, create }: any) => {
        const key = `${where.platform_username.platform}:${where.platform_username.username}`;
        const existing = store.publicCreators.get(key);
        if (existing) return existing;
        const rec: PublicCreatorRow = {
          id: genId(),
          platform: create.platform,
          username: create.username,
        };
        store.publicCreators.set(key, rec);
        return rec;
      },
      findMany: async ({ where }: any) => {
        const out: PublicCreatorRow[] = [];
        if (where?.OR) {
          for (const cond of where.OR) {
            // The scoped-removal path queries case-insensitively:
            // username: { equals, mode: "insensitive" }. Plain strings are
            // matched exactly.
            const raw =
              typeof cond.username === "string" ? cond.username : cond.username?.equals;
            for (const pc of store.publicCreators.values()) {
              if (pc.platform !== cond.platform) continue;
              const matches =
                typeof cond.username === "string"
                  ? pc.username === raw
                  : pc.username.toLowerCase() === String(raw).toLowerCase();
              if (matches) out.push(pc);
            }
          }
        }
        return out;
      },
      // lib/brand-inspiration.ts:693 ADOPTS an existing target-less
      // PublicCreator by lower(username) before forking a lowercase row:
      //   where: { platform, username: { equals, mode: "insensitive" } }
      // Return the first case-insensitively-matching stored row (or null) so
      // the adopt-vs-fork branch is exercised for real. A plain-string username
      // is matched exactly, mirroring the findMany above.
      findFirst: async ({
        where,
      }: {
        where?: {
          platform?: PublicCreatorRow["platform"];
          username?: string | { equals?: string; mode?: string };
        };
      }): Promise<PublicCreatorRow | null> => {
        const platform = where?.platform;
        const cond = where?.username;
        const uname = typeof cond === "string" ? cond : cond?.equals;
        const insensitive =
          typeof cond === "object" && cond?.mode === "insensitive";
        if (platform === undefined || uname === undefined) return null;
        for (const pc of store.publicCreators.values()) {
          if (pc.platform !== platform) continue;
          const matches = insensitive
            ? pc.username.toLowerCase() === uname.toLowerCase()
            : pc.username === uname;
          if (matches) return { ...pc };
        }
        return null;
      },
    },
    campaignRefreshLink: {
      findMany: async ({ where }: any = {}) => {
        let list = [...store.refreshLinks.values()];
        if (where?.campaignId?.in)
          list = list.filter((r) => where.campaignId.in.includes(r.campaignId));
        return list.map((r) => ({
          id: r.id,
          campaignId: r.campaignId,
          origin: r.origin,
          target: { publicCreatorId: r.publicCreatorId },
        }));
      },
      deleteMany: async ({ where }: any) => {
        const toDelete: string[] = [];
        for (const [key, row] of store.refreshLinks.entries()) {
          let match = true;
          if (where.campaignId?.in && !where.campaignId.in.includes(row.campaignId))
            match = false;
          if (where.target?.publicCreatorId?.in) {
            const pcIn = where.target.publicCreatorId.in as string[];
            if (!row.publicCreatorId || !pcIn.includes(row.publicCreatorId)) match = false;
          }
          if (where.id?.in && !where.id.in.includes(row.id)) match = false;
          if (match) toDelete.push(key);
        }
        for (const k of toDelete) store.refreshLinks.delete(k);
        return { count: toDelete.length };
      },
    },
    creatorPayoutInfo: {
      deleteMany: async ({ where }: any) => {
        const before = store.payoutInfos.length;
        store.payoutInfos = store.payoutInfos.filter(
          (p) => !(p.brandId === where.brandId && p.creatorId === where.creatorId),
        );
        return { count: before - store.payoutInfos.length };
      },
    },
    $transaction: async (fnOrArr: any) => {
      if (typeof fnOrArr === "function") return fnOrArr(prisma);
      return Promise.all(fnOrArr);
    },
  };

  return { prisma };
});


vi.mock("@/lib/refresh/targets", () => ({
  linkPublicCreatorToCampaign: async (input: {
    campaignId: string;
    publicCreatorId: string;
    platform: string;
    username: string;
    origin: "MANUAL" | "CAMPAIGN";
  }) => {
    const key = `${input.campaignId}:${input.publicCreatorId}`;
    // Origin is create-only for the sync path (see linkTargetToCampaign).
    if (store.refreshLinks.has(key)) return store.refreshLinks.get(key)!.id;
    const rec: RefreshLinkRow = {
      id: `id-${++store.seq}`,
      campaignId: input.campaignId,
      publicCreatorId: input.publicCreatorId,
      platform: input.platform as "INSTAGRAM" | "TIKTOK",
      username: input.username,
      origin: input.origin,
    };
    store.refreshLinks.set(key, rec);
    return rec.id;
  },
  deleteCampaignRefreshLinks: async (where: any) => {
    const toDelete: string[] = [];
    for (const [key, row] of store.refreshLinks.entries()) {
      let match = true;
      if (where.campaignId?.in && !where.campaignId.in.includes(row.campaignId)) match = false;
      if (where.origin && row.origin !== where.origin) match = false;
      if (where.target?.publicCreatorId?.in) {
        const pcIn = where.target.publicCreatorId.in as string[];
        if (!row.publicCreatorId || !pcIn.includes(row.publicCreatorId)) match = false;
      }
      if (match) toDelete.push(key);
    }
    for (const k of toDelete) store.refreshLinks.delete(k);
    return toDelete.length;
  },
}));

vi.mock("@/lib/campaign/niche-stamp", () => ({
  stampInspirationCreatorNicheFromCampaign: vi.fn(async () => undefined),
}));

import {
  syncBrandInspirationForCreator,
  removeCreatorFromBrandInspiration,
  clearBrandInspirationForCreator,
} from "@/lib/brand-inspiration";

function reset() {
  store.campaigns.clear();
  store.memberships.length = 0;
  store.accounts.length = 0;
  store.publicCreators.clear();
  store.refreshLinks.clear();
  store.payoutInfos.length = 0;
  store.seq = 0;
}

function addCampaign(id: string, userId: string, brandId: string | null) {
  store.campaigns.set(id, { id, userId, brandId });
}

function addMembership(brandId: string, creatorId: string) {
  store.memberships.push({ brandId, creatorId });
}

/**
 * `campaignId` attaches the account to a campaign — under the campaign-usage
 * scoping (PR #707) only attached (or posting) accounts sync as inspiration.
 */
function addAccount(
  userId: string,
  platform: "INSTAGRAM" | "TIKTOK",
  username: string,
  campaignId: string | null = null,
  disconnectedAt: Date | null = null,
) {
  store.accounts.push({ userId, campaignId, platform, username, disconnectedAt });
}

function disconnectAccount(userId: string, platform: string, username: string) {
  const found = store.accounts.find(
    (a) => a.userId === userId && a.platform === platform && a.username === username,
  );
  if (found) found.disconnectedAt = new Date();
}

function refreshLinkUsernames(campaignId: string): string[] {
  return [...store.refreshLinks.values()]
    .filter((r) => r.campaignId === campaignId)
    .map((r) => r.username ?? "")
    .sort();
}

describe("Brand lifecycle: bidirectional inspiration sync", () => {
  beforeEach(reset);

  it("brand with 3 creators → 4th creator joins → all 4 see each other as inspiration", async () => {
    const brand = "brand-acme";
    // 3 existing creators + campaigns + accounts. Accounts are attached to
    // each creator's brand campaign — under campaign-usage scoping (PR #707)
    // ownership alone no longer qualifies an account for the sync.
    addCampaign("camp-1", "c1", brand);
    addCampaign("camp-2", "c2", brand);
    addCampaign("camp-3", "c3", brand);
    addMembership(brand, "c1");
    addMembership(brand, "c2");
    addMembership(brand, "c3");
    addAccount("c1", "INSTAGRAM", "c1_ig", "camp-1");
    addAccount("c2", "TIKTOK", "c2_tt", "camp-2");
    addAccount("c3", "INSTAGRAM", "c3_ig", "camp-3");

    // Initial sync: c1, c2, c3 cross-linked
    await syncBrandInspirationForCreator(brand, "c1");
    await syncBrandInspirationForCreator(brand, "c2");
    await syncBrandInspirationForCreator(brand, "c3");

    // 4th creator joins and attaches their account to their campaign
    addCampaign("camp-4", "c4", brand);
    addMembership(brand, "c4");
    addAccount("c4", "INSTAGRAM", "c4_ig", "camp-4");

    await syncBrandInspirationForCreator(brand, "c4");

    // c4 sees c1, c2, c3
    expect(refreshLinkUsernames("camp-4")).toEqual(["c1_ig", "c2_tt", "c3_ig"]);
    // c1, c2, c3 each see c4
    expect(refreshLinkUsernames("camp-1")).toContain("c4_ig");
    expect(refreshLinkUsernames("camp-2")).toContain("c4_ig");
    expect(refreshLinkUsernames("camp-3")).toContain("c4_ig");
  });

  it("creator with IG only later connects TT → the new account is a real candidate but the most-viral-per-creator selection keeps just one (owner ruling 2026-07-23)", async () => {
    const brand = "brand-B";
    addCampaign("camp-a", "a", brand);
    addCampaign("camp-b", "b", brand);
    addMembership(brand, "a");
    addMembership(brand, "b");
    addAccount("a", "INSTAGRAM", "a_ig", "camp-a");
    addAccount("b", "INSTAGRAM", "b_ig", "camp-b");

    await syncBrandInspirationForCreator(brand, "a");

    expect(refreshLinkUsernames("camp-a")).toEqual(["b_ig"]);
    expect(refreshLinkUsernames("camp-b")).toEqual(["a_ig"]);

    // Creator A connects a new TikTok and attaches it to their campaign —
    // under campaign-usage scoping a connect alone doesn't qualify; the real
    // connect+attach flow fires this sync after attachment.
    addAccount("a", "TIKTOK", "a_tt", "camp-a");
    await syncBrandInspirationForCreator(brand, "a");

    // Both a_ig and a_tt are real candidates for camp-b, but "a" is ONE
    // creator — the sync now keeps only the most viral of a creator's
    // accounts (lib/inspiration/campaign-scope.ts::pickMostViralAccountPerCreator,
    // exercised directly in lib/inspiration/__tests__/campaign-scope.test.ts
    // and end-to-end in lib/__tests__/brand-inspiration-scope.test.ts's
    // "scope (xi)" suite). Neither account has scrape data in this fixture,
    // so the stable tie-break keeps the one already present (a_ig) — this
    // test's remaining job is confirming the SECOND sync doesn't fork a
    // second link for the same creator.
    expect(refreshLinkUsernames("camp-b")).toEqual(["a_ig"]);
    expect(store.refreshLinks.size).toBe(2); // a_ig→camp-b, b_ig→camp-a — no third link
  });

  it("creator disconnects IG → scoped removal only touches the specified handle (independent of which account the sync had selected)", async () => {
    const brand = "brand-D";
    addCampaign("camp-a", "a", brand);
    addCampaign("camp-b", "b", brand);
    addMembership(brand, "a");
    addMembership(brand, "b");
    addAccount("b", "INSTAGRAM", "b_ig", "camp-b");

    // Seed BOTH of "a"'s CAMPAIGN links directly (as if an earlier sync —
    // pre-dating the most-viral-per-creator selection — had linked both),
    // so this test verifies removeCreatorFromBrandInspiration's `scope`
    // param in isolation: it deletes by (platform, username) directly and
    // never re-runs the sync's account-selection helpers.
    const igPc = { id: "pc-a-ig", platform: "INSTAGRAM" as const, username: "a_ig" };
    const ttPc = { id: "pc-a-tt", platform: "TIKTOK" as const, username: "a_tt" };
    store.publicCreators.set("INSTAGRAM:a_ig", igPc);
    store.publicCreators.set("TIKTOK:a_tt", ttPc);
    store.refreshLinks.set("camp-b:pc-a-ig", {
      id: "link-a-ig",
      campaignId: "camp-b",
      publicCreatorId: igPc.id,
      platform: "INSTAGRAM",
      username: "a_ig",
      origin: "CAMPAIGN",
    });
    store.refreshLinks.set("camp-b:pc-a-tt", {
      id: "link-a-tt",
      campaignId: "camp-b",
      publicCreatorId: ttPc.id,
      platform: "TIKTOK",
      username: "a_tt",
      origin: "CAMPAIGN",
    });
    expect(refreshLinkUsernames("camp-b")).toEqual(["a_ig", "a_tt"]);

    // A disconnects IG → scoped removal
    await removeCreatorFromBrandInspiration(brand, "a", {
      platform: "INSTAGRAM",
      username: "a_ig",
    });

    expect(refreshLinkUsernames("camp-b")).toEqual(["a_tt"]);
  });

  it("creator leaves brand → all bidirectional links removed + payout info cleaned up", async () => {
    const brand = "brand-E";
    addCampaign("camp-a", "a", brand);
    addCampaign("camp-b", "b", brand);
    addMembership(brand, "a");
    addMembership(brand, "b");
    addAccount("a", "INSTAGRAM", "a_ig", "camp-a");
    addAccount("b", "INSTAGRAM", "b_ig", "camp-b");
    store.payoutInfos.push({
      id: "po-1",
      brandId: brand,
      creatorId: "a",
      method: "PAYPAL",
      details: "enc",
    });

    await syncBrandInspirationForCreator(brand, "a");
    expect(refreshLinkUsernames("camp-a")).toEqual(["b_ig"]);
    expect(refreshLinkUsernames("camp-b")).toEqual(["a_ig"]);

    // Creator A leaves the brand
    await removeCreatorFromBrandInspiration(brand, "a");
    await clearBrandInspirationForCreator(brand, "a");

    // Simulate the payout cleanup the DELETE route does
    const prismaMod = await import("@/lib/prisma");
    await prismaMod.prisma.creatorPayoutInfo.deleteMany({
      where: { brandId: brand, creatorId: "a" },
    });

    expect(refreshLinkUsernames("camp-a")).toEqual([]);
    expect(refreshLinkUsernames("camp-b")).toEqual([]);
    expect(store.payoutInfos).toHaveLength(0);
  });

  it("brand member events don't affect personal (non-brand) campaigns", async () => {
    const brand = "brand-F";
    addCampaign("camp-a-brand", "a", brand);
    addCampaign("camp-a-personal", "a", null); // a's personal campaign
    addCampaign("camp-b-brand", "b", brand);
    addMembership(brand, "a");
    addMembership(brand, "b");
    addAccount("a", "INSTAGRAM", "a_ig", "camp-a-brand");
    addAccount("b", "INSTAGRAM", "b_ig", "camp-b-brand");

    // Add a manually-created inspiration on a's personal campaign
    const manualPc = { id: "pc-manual", platform: "INSTAGRAM" as const, username: "random_user" };
    store.publicCreators.set("INSTAGRAM:random_user", manualPc);
    store.refreshLinks.set("camp-a-personal:pc-manual", {
      id: "manual-1",
      campaignId: "camp-a-personal",
      publicCreatorId: "pc-manual",
      platform: "INSTAGRAM",
      username: "random_user",
      origin: "MANUAL",
    });

    await syncBrandInspirationForCreator(brand, "a");
    await removeCreatorFromBrandInspiration(brand, "a");

    // Personal campaign's manually-added inspiration is untouched
    expect(refreshLinkUsernames("camp-a-personal")).toEqual(["random_user"]);
  });
});
