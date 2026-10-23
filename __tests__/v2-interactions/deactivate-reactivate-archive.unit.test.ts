/**
 * Deactivate / reactivate on the campaign title row.
 *
 * POST   /api/campaigns/[id]/archive — owner-only soft-archive
 * DELETE /api/campaigns/[id]/archive — owner-only restore (plan-cap 409)
 *
 * Calls the real handlers and the real archiveCampaign / restoreCampaign
 * service. Prisma is a stateful fake so owner vs stranger and already-
 * archived are real where-clause misses, not mocked service returns.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

type Camp = {
  id: string;
  userId: string;
  archivedAt: Date | null;
  archiveReason: string | null;
  masterCampaignId: string | null;
  isMaster: boolean;
  isJoinable: boolean;
  brand: { orgType: string } | null;
};

const store = vi.hoisted(() => ({
  campaigns: new Map<string, Camp>(),
  folders: new Map<string, { campaignId: string; userId: string; isActive: boolean }>(),
  users: new Map<string, { plan: string; trialEndsAt: Date | null; stripeSubscriptionId: string | null; trialDecisionMade: boolean }>(),
  writes: [] as string[],
}));

const mockResolve = vi.hoisted(() => vi.fn());

function matchesArchivedAt(
  row: Camp,
  pred: Date | null | { not: null } | undefined,
): boolean {
  if (pred === undefined) return true;
  if (pred === null) return row.archivedAt === null;
  if (typeof pred === "object" && pred !== null && "not" in pred) {
    return row.archivedAt !== pred.not;
  }
  return row.archivedAt === pred;
}

const prismaMock = vi.hoisted(() => {
  const client = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        store.users.get(where.id) ?? null,
    },
    campaign: {
      findFirst: async ({
        where,
      }: {
        where: {
          id: string;
          userId: string;
          archivedAt?: Date | null | { not: null };
        };
      }) => {
        const row = store.campaigns.get(where.id);
        if (!row || row.userId !== where.userId) return null;
        if (!matchesArchivedAt(row, where.archivedAt)) return null;
        return {
          archiveReason: row.archiveReason,
          masterCampaignId: row.masterCampaignId,
          isMaster: row.isMaster,
          isJoinable: row.isJoinable,
          brand: row.brand,
        };
      },
      count: async ({
        where,
      }: {
        where: { userId: string; archivedAt: null };
      }) =>
        [...store.campaigns.values()].filter(
          (c) => c.userId === where.userId && c.archivedAt === null,
        ).length,
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id: string;
          userId: string;
          archivedAt?: Date | null | { not: null };
        };
        data: { archivedAt: Date | null; archiveReason: string | null };
      }) => {
        const row = store.campaigns.get(where.id);
        if (!row || row.userId !== where.userId) return { count: 0 };
        if (!matchesArchivedAt(row, where.archivedAt)) return { count: 0 };
        row.archivedAt = data.archivedAt;
        row.archiveReason = data.archiveReason;
        store.writes.push(`campaign.updateMany:${where.id}:${where.userId}`);
        return { count: 1 };
      },
    },
    driveWatchFolder: {
      updateMany: async ({
        where,
        data,
      }: {
        where: { userId: string; campaignId: { in: string[] }; isActive: true };
        data: { isActive: boolean };
      }) => {
        let count = 0;
        for (const folder of store.folders.values()) {
          if (
            folder.userId === where.userId &&
            where.campaignId.in.includes(folder.campaignId) &&
            folder.isActive
          ) {
            folder.isActive = data.isActive;
            count += 1;
            store.writes.push(`driveWatchFolder.pause:${folder.campaignId}`);
          }
        }
        return { count };
      },
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(client),
  };
  return client;
});

vi.mock("@/lib/community", () => ({
  resolveActingUserId: () => mockResolve(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { POST, DELETE } from "@/app/api/campaigns/[id]/archive/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const req = () => new Request("http://localhost/api/campaigns/c1/archive");

function seedCamp(over: Partial<Camp> & { id: string; userId: string }): Camp {
  const row: Camp = {
    archivedAt: null,
    archiveReason: null,
    masterCampaignId: null,
    isMaster: false,
    isJoinable: false,
    brand: null,
    ...over,
  };
  store.campaigns.set(row.id, row);
  return row;
}

beforeEach(() => {
  store.campaigns.clear();
  store.folders.clear();
  store.users.clear();
  store.writes.length = 0;
  mockResolve.mockResolvedValue({ actingUserId: "u1", error: null });
  store.users.set("u1", {
    plan: "PRO",
    trialEndsAt: null,
    stripeSubscriptionId: "sub_1",
    trialDecisionMade: true,
  });
  seedCamp({ id: "c-mine", userId: "u1" });
  seedCamp({ id: "c-other", userId: "u2" });
  seedCamp({
    id: "c-archived",
    userId: "u1",
    archivedAt: new Date("2026-08-01T00:00:00.000Z"),
    archiveReason: "MANUAL",
  });
  store.folders.set("f-mine", {
    campaignId: "c-mine",
    userId: "u1",
    isActive: true,
  });
});

describe("POST /api/campaigns/[id]/archive — deactivate, owner-only", () => {
  it("the owner deactivates their active campaign and pauses its Drive folder", async () => {
    const res = await POST(req(), params("c-mine"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, deactivated: true });
    expect(store.campaigns.get("c-mine")!.archivedAt).toBeInstanceOf(Date);
    expect(store.campaigns.get("c-mine")!.archiveReason).toBe("MANUAL");
    expect(store.folders.get("f-mine")!.isActive).toBe(false);
  });

  it("another user's campaign id is 404 and does not write their row", async () => {
    const res = await POST(req(), params("c-other"));
    expect(res.status).toBe(404);
    expect((await res.json()).error).toMatch(/not found or already deactivated/i);
    expect(store.campaigns.get("c-other")!.archivedAt).toBeNull();
    expect(store.writes.some((w) => w.includes("c-other"))).toBe(false);
  });

  it("already deactivated is the same 404 as not-owned — no second write", async () => {
    const res = await POST(req(), params("c-archived"));
    expect(res.status).toBe(404);
    expect(store.writes).toEqual([]);
  });

  it("auth failure never reaches the archive write", async () => {
    mockResolve.mockResolvedValue({
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await POST(req(), params("c-mine"));
    expect(res.status).toBe(401);
    expect(store.campaigns.get("c-mine")!.archivedAt).toBeNull();
    expect(store.writes).toEqual([]);
  });
});

describe("DELETE /api/campaigns/[id]/archive — reactivate, owner-only", () => {
  it("the owner reactivates their archived campaign and does not resume Drive", async () => {
    store.folders.set("f-archived", {
      campaignId: "c-archived",
      userId: "u1",
      isActive: false,
    });
    const res = await DELETE(req(), params("c-archived"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, reactivated: true });
    expect(store.campaigns.get("c-archived")!.archivedAt).toBeNull();
    expect(store.folders.get("f-archived")!.isActive).toBe(false);
  });

  it("another user's archived id is 404", async () => {
    seedCamp({
      id: "c-other-archived",
      userId: "u2",
      archivedAt: new Date("2026-08-01T00:00:00.000Z"),
      archiveReason: "MANUAL",
    });
    const res = await DELETE(req(), params("c-other-archived"));
    expect(res.status).toBe(404);
    expect(store.campaigns.get("c-other-archived")!.archivedAt).toBeInstanceOf(Date);
  });

  it("already active is 404 — not a second restore write", async () => {
    const res = await DELETE(req(), params("c-mine"));
    expect(res.status).toBe(404);
    expect(store.writes).toEqual([]);
  });

  it("FREE at the 1-campaign cap is 409 and the archived row stays archived", async () => {
    store.users.set("u1", {
      plan: "FREE",
      trialEndsAt: null,
      stripeSubscriptionId: null,
      trialDecisionMade: true,
    });
    const res = await DELETE(req(), params("c-archived"));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/plan limit of 1/i);
    expect(store.campaigns.get("c-archived")!.archivedAt).toBeInstanceOf(Date);
  });
});
