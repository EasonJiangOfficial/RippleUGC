/**
 * Concurrent un-boost: flip once, detach once, never touch attribution.
 *
 * ⚠️ RE-AIMED 2026-09-06 (boosted-rail-02). This file used to assert that
 * un-boost touched `ConnectedAccount` NOT AT ALL, and it passed because the
 * detach was handed the locked BOOSTED snapshot and returned 0 on every call.
 * The rule the route docblock has stated since 2026-08-15 is the opposite:
 * "BOOSTED → NORMAL detaches token-less partner rows only". So the claim under
 * stress moved with it, and the parts that were always the point are unchanged:
 *
 *   · the fulfilment flips EXACTLY ONCE under 20 overlapping requests;
 *   · the partner handles are detached EXACTLY ONCE — an `alreadyNormal`
 *     request must not reach the detach at all;
 *   · the creator's OWN has-token account is never moved (the second set);
 *   · the ATTRIBUTION row is never touched, in any wave. It is a historical
 *     fact ("admin X bound this on date Y"), not a live claim.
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
  /** Serialises `$transaction` — see the note on it below. */
  let txQueue: Promise<unknown> = Promise.resolve();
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
        where: { id: string; userId?: string };
      }) => {
        // `userId` is absent on the connect-mode probe inside the detach
        // helper and present on the ownership-fenced read. Both must work.
        if (where.id !== args.campaignId) return null;
        if (where.userId !== undefined && where.userId !== args.userId) return null;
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
      findMany: async ({ where }: { where: { campaignId: string } }) =>
        handles
          .filter((h) => h.campaignId === where.campaignId)
          .map((h) => ({ id: h.id, accessToken: h.accessToken })),
      update: async () => {
        writes.push("connectedAccount.update");
        throw new Error("un-boost detaches in bulk, never row-by-row");
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: { in: string[] } };
        data: { campaignId: null };
      }) => {
        writes.push(`connectedAccount.updateMany:${[...where.id.in].sort().join(",")}`);
        let count = 0;
        for (const h of handles) {
          if (where.id.in.includes(h.id)) {
            h.campaignId = data.campaignId as unknown as string;
            count += 1;
          }
        }
        return { count };
      },
      delete: async () => {
        writes.push("connectedAccount.delete");
        throw new Error("un-boost must never DELETE a ConnectedAccount");
      },
      deleteMany: async () => {
        writes.push("connectedAccount.deleteMany");
        throw new Error("un-boost must never DELETE a ConnectedAccount");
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
    // ⛳ THE FAKE NOW SERIALISES TRANSACTIONS, AND THAT IS THE POINT OF THIS
    // FILE (2026-09-06). `unboostCampaign` takes `acquireBoostedCampaignLock`
    // (a per-user advisory lock) and then `lockCampaignRowForUpdate` (SELECT …
    // FOR UPDATE) before it reads `fulfilment`, so in Postgres exactly ONE of
    // twenty overlapping requests sees BOOSTED and the other nineteen read
    // NORMAL and return `alreadyNormal`. This fake used to run all twenty
    // callbacks concurrently against one mutable object — which modelled a
    // database with no locking at all, and let "flip once" pass while twenty
    // flips were issued. A queue is what the two locks amount to here.
    async $transaction(fn: (tx: unknown) => unknown) {
      const run = txQueue.then(
        () => fn(client),
        () => fn(client),
      );
      txQueue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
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
  // The SECOND account set (owner 2026-08-29). A has-token row on the same
  // deal, which no fulfilment transition may move in either direction.
  {
    id: "own-yt",
    campaignId: "camp-1",
    provider: "GOOGLE",
    accessToken: "enc:token",
    username: "coffee.creator",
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

  it("20 overlapping un-boosts flip once, detach the partner rows once, keep the creator's own", async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
      ),
    );

    expect(results.every((r) => r.ok)).toBe(true);
    expect(db.fulfilmentOf()).toBe("NORMAL");
    // ONE flip and ONE detach out of twenty requests, and nineteen
    // `alreadyNormal`s. The detach names exactly the two token-less rows; a
    // second one would mean an `alreadyNormal` request reached it.
    expect(results.filter((r) => r.alreadyNormal === false)).toHaveLength(1);
    expect(db.writes).toEqual([
      "campaign.update:camp-1",
      "connectedAccount.updateMany:h-ig,h-tt",
    ]);
    expect(db.writes.some((w) => w.startsWith("adminAccountConnection"))).toBe(false);
    expect(db.handles.find((h) => h.id === "h-ig")!.campaignId).toBeNull();
    expect(db.handles.find((h) => h.id === "h-tt")!.campaignId).toBeNull();
    expect(db.handles.find((h) => h.id === "own-yt")!.campaignId).toBe("camp-1");
    // The audit record is a historical fact and survives every wave.
    expect(db.attributions).toEqual(ATTR);
  });

  it("a second wave after already-normal touches nothing at all", async () => {
    await unboostCampaign({ userId: "u1", campaignId: "camp-1" });
    const writesAfterFirst = [...db.writes];

    const again = await Promise.all([
      unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
      unboostCampaign({ userId: "u1", campaignId: "camp-1" }),
    ]);
    expect(again.every((r) => r.ok && "alreadyNormal" in r && r.alreadyNormal)).toBe(true);
    // Not one extra write: `alreadyNormal` returns before the flip and before
    // the detach, so a handle re-attached in between could not be stripped.
    expect(db.writes).toEqual(writesAfterFirst);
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
