/**
 * Facebook Page switch — POST /api/campaigns/[id]/accounts `{ replace: true }`
 * against REAL Postgres (the lane database), so the serializable transaction,
 * the pending-target count and the row writes are production's.
 *
 * Owner 2026-10-22: "for facebook when I approve it approves multiple accounts
 * so there should be a selector of which one for each ugc deal".
 *
 * DB-BACKED: runs only through the sealed stack:
 *   QA_LANE=<lane> scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts <this file>
 * Everything it writes is keyed `fbsw-test-*` and removed in afterAll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

const U1 = "fbsw-test-user-1";
const U2 = "fbsw-test-user-2";
const DEAL_A = "fbsw-test-deal-a";
const DEAL_B = "fbsw-test-deal-b";
const POST = "fbsw-test-post";
const FOLDER_A = "fbsw-test-folder-a";
const FOLDER_B = "fbsw-test-folder-b";

const session = vi.hoisted(() => ({ userId: "fbsw-test-user-1" }));
vi.mock("@/lib/session", () => ({
  requireSession: async () => ({ userId: session.userId, error: null }),
}));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: async () => null }));
// Side effects after the commit — not what this file proves.
vi.mock("@/lib/matching/trigger", () => ({ triggerMatchIfCampaignCrossPlatform: async () => {} }));
vi.mock("@/lib/brand-inspiration", () => ({
  reconcileBrandInspiration: async () => ({ ok: true }),
  reconcileGroupInspiration: async () => ({ ok: true }),
  syncBrandInspirationForCreator: async () => ({ ok: true }),
  syncGroupInspirationForCreator: async () => ({ ok: true }),
}));

import { POST as assign } from "@/app/api/campaigns/[id]/accounts/route";

async function cleanup() {
  await prisma.driveWatchFolder.deleteMany({ where: { id: { in: [FOLDER_A, FOLDER_B] } } });
  await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
  await prisma.scheduledPost.deleteMany({ where: { id: POST } });
  await prisma.connectedAccount.deleteMany({ where: { userId: { in: [U1, U2] } } });
  await prisma.campaign.deleteMany({ where: { id: { in: [DEAL_A, DEAL_B] } } });
  await prisma.user.deleteMany({ where: { id: { in: [U1, U2] } } });
}

function page(id: string, campaignId: string | null, userId = U1) {
  return {
    id,
    userId,
    campaignId,
    platform: "FACEBOOK" as const,
    platformUserId: `${id}-puid`,
    username: id,
    provider: "POST_FOR_ME" as const,
    providerAccountId: `sa_${id}`,
    accessToken: "gcm:00:00:00",
  };
}

async function switchTo(accountId: string, deal = DEAL_B) {
  const res = await assign(
    new NextRequest(`http://test/api/campaigns/${deal}/accounts`, {
      method: "POST",
      body: JSON.stringify({ accountId, replace: true }),
    }),
    { params: Promise.resolve({ id: deal }) },
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const campaignOf = async (id: string) =>
  (await prisma.connectedAccount.findUniqueOrThrow({ where: { id } })).campaignId;
const fbOnDealB = () =>
  prisma.connectedAccount.count({
    where: { campaignId: DEAL_B, platform: "FACEBOOK", disconnectedAt: null },
  });

describe("Facebook Page switch on real Postgres", () => {
  beforeAll(async () => {
    await cleanup();
    await prisma.user.createMany({
      data: [U1, U2].map((id) => ({ id, email: `${id}@example.test` })),
    });
    await prisma.campaign.createMany({
      data: [
        { id: DEAL_A, userId: U1, name: "Summer Drop" },
        { id: DEAL_B, userId: U1, name: "Silqé" },
      ],
    });
  });

  beforeEach(async () => {
    session.userId = U1;
    await prisma.driveWatchFolder.deleteMany({ where: { id: { in: [FOLDER_A, FOLDER_B] } } });
    await prisma.postTarget.deleteMany({ where: { scheduledPostId: POST } });
    await prisma.scheduledPost.deleteMany({ where: { id: POST } });
    await prisma.connectedAccount.deleteMany({ where: { userId: { in: [U1, U2] } } });
    await prisma.connectedAccount.createMany({
      data: [
        page("fbsw-test-p1", DEAL_B),
        page("fbsw-test-p2", null),
        page("fbsw-test-p3", DEAL_A),
        page("fbsw-test-p4", null),
        page("fbsw-test-p9", null, U2),
      ],
    });
  });

  afterAll(async () => {
    await cleanup();
    await prisma.$disconnect();
  });

  it("switches the deal's Page; the old Page stays connected and unassigned", async () => {
    const r = await switchTo("fbsw-test-p2");

    expect(r.status).toBe(200);
    expect(await campaignOf("fbsw-test-p2")).toBe(DEAL_B);
    const old = await prisma.connectedAccount.findUniqueOrThrow({ where: { id: "fbsw-test-p1" } });
    expect(old.campaignId).toBeNull();
    expect(old.disconnectedAt).toBeNull();
    expect(await fbOnDealB()).toBe(1);
  });

  it("re-asking for the current Page is a no-op", async () => {
    const r = await switchTo("fbsw-test-p1");

    expect(r.status).toBe(200);
    expect(await campaignOf("fbsw-test-p1")).toBe(DEAL_B);
    expect(await fbOnDealB()).toBe(1);
  });

  it("refuses a Page on another deal and never moves it", async () => {
    const r = await switchTo("fbsw-test-p3");

    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "bound_elsewhere", campaignName: "Summer Drop" });
    expect(await campaignOf("fbsw-test-p3")).toBe(DEAL_A);
    expect(await campaignOf("fbsw-test-p1")).toBe(DEAL_B);
  });

  it("refuses while a post on this deal still waits to go out on the current Page", async () => {
    await prisma.scheduledPost.create({
      data: {
        id: POST,
        userId: U1,
        campaignId: DEAL_B,
        description: "fbsw",
        scheduledAt: new Date(Date.now() + 86_400_000),
        status: "SCHEDULED",
      },
    });
    await prisma.postTarget.create({
      data: { scheduledPostId: POST, connectedAccountId: "fbsw-test-p1", status: "SCHEDULED" },
    });

    const r = await switchTo("fbsw-test-p2");

    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "pending_posts", pendingCount: 1 });
    expect(await campaignOf("fbsw-test-p1")).toBe(DEAL_B);
    expect(await campaignOf("fbsw-test-p2")).toBeNull();
    // The pending target was not re-routed.
    const t = await prisma.postTarget.findFirstOrThrow({ where: { scheduledPostId: POST } });
    expect(t.connectedAccountId).toBe("fbsw-test-p1");
  });

  it("a published post on the current Page does not block the switch", async () => {
    await prisma.scheduledPost.create({
      data: {
        id: POST,
        userId: U1,
        campaignId: DEAL_B,
        description: "fbsw",
        scheduledAt: new Date(Date.now() - 86_400_000),
        status: "PUBLISHED",
      },
    });
    await prisma.postTarget.create({
      data: { scheduledPostId: POST, connectedAccountId: "fbsw-test-p1", status: "PUBLISHED" },
    });

    const r = await switchTo("fbsw-test-p2");

    expect(r.status).toBe(200);
    // Published history stays on the old Page.
    const t = await prisma.postTarget.findFirstOrThrow({ where: { scheduledPostId: POST } });
    expect(t.connectedAccountId).toBe("fbsw-test-p1");
  });

  it("refuses another creator's Page", async () => {
    const r = await switchTo("fbsw-test-p9");

    expect(r.status).toBe(404);
    expect(await campaignOf("fbsw-test-p9")).toBeNull();
    expect(await campaignOf("fbsw-test-p1")).toBe(DEAL_B);
  });

  it("refuses a deal the session does not own", async () => {
    session.userId = U2;
    const r = await switchTo("fbsw-test-p9");

    expect(r.status).toBe(404);
    expect(await campaignOf("fbsw-test-p9")).toBeNull();
  });

  it("two concurrent switches leave exactly one Page on the deal", async () => {
    const results = await Promise.all([switchTo("fbsw-test-p2"), switchTo("fbsw-test-p4")]);

    expect(results.map((r) => r.status).sort()).toContain(200);
    expect(await fbOnDealB()).toBe(1);
    expect(await campaignOf("fbsw-test-p1")).toBeNull();
  });

  it("repoints this deal's Drive folder from the old Page to the new one, and no other deal's", async () => {
    await prisma.driveWatchFolder.createMany({
      data: [
        { id: FOLDER_B, userId: U1, campaignId: DEAL_B, folderId: "fbsw-b", folderName: "B", postToAccountIds: ["fbsw-test-ig", "fbsw-test-p1"] },
        { id: FOLDER_A, userId: U1, campaignId: DEAL_A, folderId: "fbsw-a", folderName: "A", postToAccountIds: ["fbsw-test-p1"] },
      ],
    });

    const r = await switchTo("fbsw-test-p2");

    expect(r.status).toBe(200);
    const folders = await prisma.driveWatchFolder.findMany({
      where: { id: { in: [FOLDER_A, FOLDER_B] } },
      orderBy: { id: "asc" },
      select: { id: true, postToAccountIds: true },
    });
    expect(folders).toEqual([
      { id: FOLDER_A, postToAccountIds: ["fbsw-test-p1"] },
      { id: FOLDER_B, postToAccountIds: ["fbsw-test-ig", "fbsw-test-p2"] },
    ]);
  });

  it("a refused switch leaves the Drive folder alone", async () => {
    await prisma.driveWatchFolder.create({
      data: { id: FOLDER_B, userId: U1, campaignId: DEAL_B, folderId: "fbsw-b", folderName: "B", postToAccountIds: ["fbsw-test-p1"] },
    });

    const r = await switchTo("fbsw-test-p3");

    expect(r.status).toBe(409);
    const f = await prisma.driveWatchFolder.findUniqueOrThrow({ where: { id: FOLDER_B } });
    expect(f.postToAccountIds).toEqual(["fbsw-test-p1"]);
  });

  it("a post being scheduled on the current Page while the switch runs still blocks it", async () => {
    await prisma.scheduledPost.create({
      data: {
        id: POST,
        userId: U1,
        campaignId: DEAL_B,
        description: "fbsw",
        scheduledAt: new Date(Date.now() + 86_400_000),
        status: "SCHEDULED",
      },
    });
    // The composer's write, at Read Committed like production's: its target is
    // in, not yet committed, when the switch starts.
    let inserted!: () => void;
    const insertedP = new Promise<void>((r) => (inserted = r));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const composer = prisma.$transaction(
      async (tx) => {
        await tx.postTarget.create({
          data: { scheduledPostId: POST, connectedAccountId: "fbsw-test-p1", status: "SCHEDULED" },
        });
        inserted();
        await gate;
      },
      { timeout: 20_000 },
    );
    await insertedP;
    const sw = switchTo("fbsw-test-p2");
    await new Promise((r) => setTimeout(r, 400));
    release();
    await composer;
    const r = await sw;

    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "pending_posts", pendingCount: 1 });
    expect(await campaignOf("fbsw-test-p1")).toBe(DEAL_B);
    expect(await campaignOf("fbsw-test-p2")).toBeNull();
  });
});
