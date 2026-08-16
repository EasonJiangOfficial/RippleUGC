/**
 * Concurrent un-boost must not strip admin partner handles.
 *
 * `unboostCampaign` writes `{ fulfilment: NORMAL, boostedAt: null }` and
 * nothing else. Twenty overlapping un-boosts of the same campaign must leave
 * every partner handle and every attribution row untouched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({
  current: null as unknown,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: new Proxy(
    {},
    { get: (_t, prop) => (holder.current as Record<string, unknown>)[prop as string] },
  ),
}));

import { unboostCampaign } from "@/lib/plan/boosted-campaign-billing";

type Handle = {
  id: string;
  campaignId: string;
  provider: string;
  accessToken: string;
  username: string;
};

type Attribution = {
  connectedAccountId: string;
  campaignId: string;
  boundByAdminId: string;
};

function makeDb(args: {
  userId: string;
  campaignId: string;
  fulfilment: "NORMAL" | "BOOSTED";
  handles: Handle[];
  attributions: Attribution[];
}) {
  const writes: string[] = [];
  let fulfilment = args.fulfilment;
  const handles = args.handles.map((h) => ({ ...h }));
  const attributions = args.attributions.map((a) => ({ ...a }));

  const client = {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === args.userId ? { id: args.userId, createdAt: new Date("2025-03-15") } : null,
    },
    campaign: {
      findFirst: async ({
        where,
      }: {
        where: { id: string; userId: string };
      }) => {
        if (where.id !== args.campaignId || where.userId !== args.userId) return null;
        return {
          id: args.campaignId,
          userId: args.userId,
          name: "Boosted",
          fulfilment,
          boostedAt: fulfilment === "BOOSTED" ? new Date("2026-07-20") : null,
          archivedAt: null,
          masterCampaignId: null,
          partnerCallBookedAt: null,
        };
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: { fulfilment?: "NORMAL" | "BOOSTED"; boostedAt?: Date | null };
      }) => {
        writes.push(`campaign.update:${where.id}`);
        if (data.fulfilment) fulfilment = data.fulfilment;
        return { id: where.id, fulfilment };
      },
    },
    connectedAccount: {
      update: async () => {
        writes.push("connectedAccount.update");
        throw new Error("un-boost must not touch ConnectedAccount");
      },
      updateMany: async () => {
        writes.push("connectedAccount.updateMany");
        throw new Error("un-boost must not touch ConnectedAccount");
      },
      delete: async () => {
        writes.push("connectedAccount.delete");
        throw new Error("un-boost must not touch ConnectedAccount");
      },
      deleteMany: async () => {
        writes.push("connectedAccount.deleteMany");
        throw new Error("un-boost must not touch ConnectedAccount");
      },
    },
    adminAccountConnection: {
      update: async () => {
        writes.push("adminAccountConnection.update");
        throw new Error("un-boost must not touch attribution");
      },
      deleteMany: async () => {
        writes.push("adminAccountConnection.deleteMany");
        throw new Error("un-boost must not touch attribution");
      },
    },
    writes,
    handles,
    attributions,
    fulfilmentOf: () => fulfilment,
    scheduledPost: {
      findMany: async () => [],
    },
    async $transaction(fn: (tx: unknown) => unknown) {
      return fn(client);
    },
  };
  return client;
}

const HANDLES: Handle[] = [
  {
    id: "h-ig",
    campaignId: "camp-1",
    provider: "PARTNER",
    accessToken: "",
    username: "coffee.brand",
  },
  {
    id: "h-tt",
    campaignId: "camp-1",
    provider: "PARTNER",
    accessToken: "",
    username: "coffee.tiktok",
  },
];

const ATTR: Attribution[] = [
  { connectedAccountId: "h-ig", campaignId: "camp-1", boundByAdminId: "admin-1" },
  { connectedAccountId: "h-tt", campaignId: "camp-1", boundByAdminId: "admin-1" },
];

describe("concurrent un-boost leaves partner handles in place", () => {
  let db: ReturnType<typeof makeDb>;

  beforeEach(() => {
    db = makeDb({
      userId: "u1",
      campaignId: "camp-1",
      fulfilment: "BOOSTED",
      handles: HANDLES,
      attributions: ATTR,
    });
    holder.current = db;
  });

  it("20 overlapping un-boosts flip fulfilment once and never touch handles", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
      ),
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(db.fulfilmentOf()).toBe("NORMAL");
    expect(db.writes.every((w) => w.startsWith("campaign.update:"))).toBe(true);
    expect(db.writes.some((w) => w.startsWith("connectedAccount"))).toBe(false);
    expect(db.writes.some((w) => w.startsWith("adminAccountConnection"))).toBe(false);
    expect(db.handles).toEqual(HANDLES);
    expect(db.attributions).toEqual(ATTR);
  });

  it("a second wave after already-normal still leaves handles alone", async () => {
    await unboostCampaign({ userId: "u1", campaignId: "camp-1" });
    const again = await Promise.all([
      unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
      unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
    ]);
    expect(again.every((r) => r.ok && "alreadyNormal" in r && r.alreadyNormal)).toBe(true);
    expect(db.handles).toEqual(HANDLES);
    expect(db.attributions).toEqual(ATTR);
  });

  it("another user's campaign id does not rewrite this campaign's handles", async () => {
    const res = await unboostCampaign({ userId: "u-other", campaignId: "camp-1" });
    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("narrow");
    expect(res.reason).toBe("NOT_FOUND");
    expect(db.fulfilmentOf()).toBe("BOOSTED");
    expect(db.handles).toEqual(HANDLES);
  });
});
