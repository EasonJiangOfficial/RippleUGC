/**
 * Facebook connect → which Page takes the deal, against REAL Postgres (the
 * lane database): `reconcilePfmAccounts` with only PFM's HTTP list stubbed, so
 * `facebookAttachPlan`'s row read, the eviction and the pending-post count are
 * production's queries.
 *
 * Owner 2026-10-22: "for facebook when I approve it approves multiple accounts
 * so there should be a selector of which one for each ugc deal".
 *
 * DB-BACKED: runs only through the sealed stack:
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts <this file>
 * Everything it writes is keyed `fbap-test-*` and removed in afterAll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";

const pfm = vi.hoisted(() => ({ list: [] as Array<{ id: string; platform: string; user_id: string }> }));
vi.mock("axios", () => ({
  default: {
    get: async () => ({
      data: { data: pfm.list.map((p) => ({ ...p, username: p.user_id, status: "connected" })) },
    }),
  },
  isAxiosError: () => false,
}));
vi.mock("next/server", async () => {
  const actual = await vi.importActual<typeof import("next/server")>("next/server");
  return { ...actual, after: () => {} };
});

import { reconcilePfmAccounts } from "@/lib/providers/pfm-reconcile";

const U1 = "fbap-test-user-1";
const U2 = "fbap-test-user-2";
const DEAL = "fbap-test-deal";
const POST = "fbap-test-post";
const OLD = new Date("2026-09-01T00:00:00Z");

async function cleanup() {
  await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
  await prisma.scheduledPost.deleteMany({ where: { id: POST } });
  await prisma.connectedAccount.deleteMany({ where: { userId: { in: [U1, U2] } } });
  await prisma.campaign.deleteMany({ where: { id: DEAL } });
  await prisma.user.deleteMany({ where: { id: { in: [U1, U2] } } });
}

/** A Page row as the webhook / an earlier connect left it. */
function page(name: string, campaignId: string | null, createdAt: Date, userId = U1) {
  return {
    id: `fbap-test-${name}`,
    userId,
    campaignId,
    platform: "FACEBOOK" as const,
    platformUserId: `fbap-${name}`,
    username: name,
    provider: "POST_FOR_ME" as const,
    providerAccountId: `sa_fbap_${name}`,
    accessToken: "gcm:00:00:00",
    createdAt,
  };
}
const listed = (...names: string[]) =>
  names.map((n) => ({ id: `sa_fbap_${n}`, platform: "facebook", user_id: `fbap-${n}` }));

const connect = () =>
  reconcilePfmAccounts({ userId: U1, attachCampaignId: DEAL, connectedPlatform: "FACEBOOK" });
const dealOf = async (name: string) =>
  (await prisma.connectedAccount.findUniqueOrThrow({
    where: {
      userId_platform_platformUserId: {
        userId: U1,
        platform: "FACEBOOK",
        platformUserId: `fbap-${name}`,
      },
    },
  })).campaignId;
const pagesOnDeal = () =>
  prisma.connectedAccount.count({
    where: { campaignId: DEAL, platform: "FACEBOOK", disconnectedAt: null },
  });

describe("Facebook connect → the deal's Page, on real Postgres", () => {
  const ORIGINAL_KEY = process.env.POST_FOR_ME_API_KEY;

  beforeAll(async () => {
    process.env.POST_FOR_ME_API_KEY = "pfm_test_fbap";
    await cleanup();
    await prisma.user.createMany({
      data: [U1, U2].map((id) => ({ id, email: `${id}@example.test` })),
    });
    await prisma.campaign.create({ data: { id: DEAL, userId: U1, name: "Silqé" } });
  });

  beforeEach(async () => {
    await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
    await prisma.scheduledPost.deleteMany({ where: { id: POST } });
    await prisma.connectedAccount.deleteMany({ where: { userId: { in: [U1, U2] } } });
  });

  afterAll(async () => {
    process.env.POST_FOR_ME_API_KEY = ORIGINAL_KEY;
    await cleanup();
    await prisma.$disconnect();
  });

  it("an old unassigned Page does not make a one-new-Page connect ask: the new Page takes the deal", async () => {
    await prisma.connectedAccount.create({ data: page("old", null, OLD) });
    pfm.list = listed("old", "new");

    const result = await connect();

    expect(result.facebookPagePick).toBe(false);
    expect(await dealOf("new")).toBe(DEAL);
    expect(await dealOf("old")).toBeNull();
  });

  it("a Page the webhook minted that PFM's list does not show yet makes the connect ask", async () => {
    await prisma.connectedAccount.create({ data: page("minted", null, new Date()) });
    // Another creator's fresh Page is never counted.
    await prisma.connectedAccount.create({ data: page("theirs", null, new Date(), U2) });
    pfm.list = listed("new");

    const result = await connect();

    expect(result.facebookPagePick).toBe(true);
    expect(await dealOf("new")).toBeNull();
    expect(await dealOf("minted")).toBeNull();
    expect(await pagesOnDeal()).toBe(0);
  });

  it("another creator's fresh Page does not make the connect ask", async () => {
    await prisma.connectedAccount.create({ data: page("theirs", null, new Date(), U2) });
    pfm.list = listed("new");

    const result = await connect();

    expect(result.facebookPagePick).toBe(false);
    expect(await dealOf("new")).toBe(DEAL);
  });

  it("the one new Page the webhook minted takes the slot; the deal's old Page stays connected, unassigned", async () => {
    await prisma.connectedAccount.createMany({
      data: [page("current", DEAL, OLD), page("minted", null, new Date())],
    });
    pfm.list = listed("current", "minted");

    const result = await connect();

    expect(result.facebookPagePick).toBe(false);
    expect(await dealOf("minted")).toBe(DEAL);
    expect(await dealOf("current")).toBeNull();
    expect(await pagesOnDeal()).toBe(1);
  });

  it("a post still waiting on the deal's Page keeps it there; the new Page stays unassigned", async () => {
    await prisma.connectedAccount.createMany({
      data: [page("current", DEAL, OLD), page("minted", null, new Date())],
    });
    await prisma.scheduledPost.create({
      data: {
        id: POST,
        userId: U1,
        campaignId: DEAL,
        description: "fbap",
        scheduledAt: new Date(Date.now() + 86_400_000),
        status: "SCHEDULED",
      },
    });
    await prisma.postTarget.create({
      data: { scheduledPostId: POST, connectedAccountId: "fbap-test-current", status: "SCHEDULED" },
    });
    pfm.list = listed("current", "minted");

    await connect();

    expect(await dealOf("current")).toBe(DEAL);
    expect(await dealOf("minted")).toBeNull();
    const t = await prisma.postTarget.findFirstOrThrow({ where: { scheduledPostId: POST } });
    expect(t.connectedAccountId).toBe("fbap-test-current");
  });

  it("a Page this approval already put on the deal is not swapped for the next Page PFM surfaces", async () => {
    await prisma.connectedAccount.create({ data: page("first", DEAL, new Date()) });
    pfm.list = listed("first", "second");

    const result = await connect();

    expect(result.facebookPagePick).toBe(true);
    expect(await dealOf("first")).toBe(DEAL);
    expect(await dealOf("second")).toBeNull();
    expect(await pagesOnDeal()).toBe(1);
  });

  it("a later look after the approval's one Page took the deal does not ask over older unassigned Pages", async () => {
    // The callback attached the only new Page; the deal page keeps looking for
    // late Pages. Two Pages left unassigned by an earlier connect are not this
    // approval's, so they must not turn it into a pick.
    await prisma.connectedAccount.createMany({
      data: [page("first", DEAL, new Date()), page("old1", null, OLD), page("old2", null, OLD)],
    });
    pfm.list = listed("first", "old1", "old2");

    const result = await connect();

    expect(result.facebookPagePick).toBe(false);
    expect(await dealOf("first")).toBe(DEAL);
    expect(await dealOf("old1")).toBeNull();
    expect(await dealOf("old2")).toBeNull();
  });
});
