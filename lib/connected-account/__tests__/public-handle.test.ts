/**
 * upsertPublicHandleAccount / disconnectPublicHandleAccount against an
 * in-memory transaction that honours the where shapes the module sends.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import {
  disconnectPublicHandleAccount,
  HANDLE_KEY_TAKEN_MESSAGE,
  TRACKING_ONLY_BRAND_DEAL_MESSAGE,
  upsertPublicHandleAccount,
} from "@/lib/connected-account/public-handle";
import { PUBLIC_HANDLE_PROVIDER } from "@/lib/connected-account/rails";

interface Row {
  id: string;
  userId: string;
  platform: string;
  platformUserId: string;
  username: string;
  provider: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: Date | null;
  providerAccountId: string | null;
  needsReauthAt: Date | null;
  campaignId: string | null;
  disconnectedAt: Date | null;
  syncFailCount?: number;
  syncErrorAt?: Date | null;
  syncErrorKind?: string | null;
  syncFailingSince?: Date | null;
}

interface Campaign {
  id: string;
  userId: string;
  fulfilment: string;
  archivedAt: Date | null;
  masterCampaignId: null;
  brandId?: string | null;
  brand?: { orgType: string } | null;
}

let rows: Row[];
let campaigns: Campaign[];
let seq: number;

function row(over: Partial<Row> & { id: string; userId: string }): Row {
  return {
    platform: "INSTAGRAM",
    platformUserId: `real-${over.id}`,
    username: "someone",
    provider: "META_DIRECT",
    accessToken: "ciphertext",
    refreshToken: null,
    tokenExpiresAt: null,
    providerAccountId: null,
    needsReauthAt: null,
    campaignId: null,
    disconnectedAt: null,
    ...over,
  };
}

type Where = Record<string, unknown>;

function matches(r: Row, where: Where): boolean {
  for (const [key, want] of Object.entries(where)) {
    if (key === "OR") {
      const alts = want as Where[];
      if (!alts.some((alt) => matches(r, alt))) return false;
      continue;
    }
    const have = (r as unknown as Record<string, unknown>)[key];
    if (want && typeof want === "object" && "equals" in (want as Where)) {
      const { equals, mode } = want as { equals: string; mode?: string };
      // Prisma sends `equals` + `insensitive` as an unescaped ILIKE, where `_`
      // matches any one character; the fake does the same.
      const ilike = new RegExp(`^${equals.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/_/g, ".")}$`, "i");
      const ok = mode === "insensitive" ? ilike.test(String(have)) : have === equals;
      if (!ok) return false;
      continue;
    }
    if (have !== want) return false;
  }
  return true;
}

function byKey(where: Where): Row | undefined {
  const key = where.userId_platform_platformUserId as
    | { userId: string; platform: string; platformUserId: string }
    | undefined;
  if (key) {
    return rows.find(
      (r) =>
        r.userId === key.userId &&
        r.platform === key.platform &&
        r.platformUserId === key.platformUserId,
    );
  }
  return rows.find((r) => r.id === where.id);
}

const pick = (r: Row) => ({
  id: r.id,
  platform: r.platform,
  username: r.username,
  campaignId: r.campaignId,
});

const executeRaw = vi.fn();

const tx = {
  $executeRaw: executeRaw,
  campaign: {
    findFirst: vi.fn(async ({ where }: { where: Where }) =>
      campaigns.find(
        (c) =>
          c.id === where.id &&
          c.userId === where.userId &&
          (!("archivedAt" in where) || c.archivedAt === where.archivedAt),
      ) ?? null,
    ),
    findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      campaigns.filter((c) => where.id.in.includes(c.id)),
    ),
  },
  connectedAccount: {
    findMany: vi.fn(async ({ where }: { where: Where }) =>
      rows.filter((r) => matches(r, where)),
    ),
    findFirst: vi.fn(async ({ where }: { where: Where }) =>
      rows.find((r) => matches(r, where)) ?? null,
    ),
    findUnique: vi.fn(async ({ where }: { where: Where }) => byKey(where) ?? null),
    upsert: vi.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: Where;
        create: Partial<Row>;
        update: Partial<Row>;
      }) => {
        const existing = byKey(where);
        if (existing) {
          Object.assign(existing, update);
          return pick(existing);
        }
        const created = row({ ...(create as Row), id: `new-${++seq}` });
        Object.assign(created, create);
        rows.push(created);
        return pick(created);
      },
    ),
    updateMany: vi.fn(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      const hit = rows.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    }),
  },
} as unknown as Prisma.TransactionClient;

beforeEach(() => {
  vi.clearAllMocks();
  seq = 0;
  rows = [];
  campaigns = [
    { id: "deal-1", userId: "student", fulfilment: "NORMAL", archivedAt: null, masterCampaignId: null },
    { id: "deal-other", userId: "someone-else", fulfilment: "NORMAL", archivedAt: null, masterCampaignId: null },
    { id: "deal-boosted", userId: "student", fulfilment: "BOOSTED", archivedAt: null, masterCampaignId: null },
    {
      id: "deal-brand",
      userId: "student",
      fulfilment: "NORMAL",
      archivedAt: null,
      masterCampaignId: null,
      brandId: "brand-1",
      brand: { orgType: "BRAND" },
    },
    {
      id: "deal-community",
      userId: "student",
      fulfilment: "NORMAL",
      archivedAt: null,
      masterCampaignId: null,
      brandId: "community-1",
      brand: { orgType: "COMMUNITY" },
    },
    {
      id: "deal-archived",
      userId: "student",
      fulfilment: "NORMAL",
      archivedAt: new Date("2026-10-01T00:00:00Z"),
      masterCampaignId: null,
    },
  ];
});

describe("upsertPublicHandleAccount", () => {
  it("writes the D7 row: token-less, no expiry, synthetic id, handle as typed", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "https://instagram.com/Maya.Posts/",
      campaignId: "deal-1",
    });

    expect(out).toEqual({
      kind: "ok",
      revived: false,
      account: { id: "new-1", platform: "INSTAGRAM", username: "Maya.Posts", campaignId: "deal-1" },
    });
    expect(rows[0]).toMatchObject({
      userId: "student",
      platform: "INSTAGRAM",
      platformUserId: "handle:maya.posts",
      username: "Maya.Posts",
      provider: PUBLIC_HANDLE_PROVIDER,
      accessToken: "",
      refreshToken: null,
      tokenExpiresAt: null,
      providerAccountId: null,
      needsReauthAt: null,
      campaignId: "deal-1",
      disconnectedAt: null,
    });
  });

  it("takes a handle-scoped advisory lock first", async () => {
    await upsertPublicHandleAccount(tx, { userId: "student", platform: "TIKTOK", handle: "@Maya" });
    const [strings, ...values] = executeRaw.mock.calls[0];
    expect((strings as string[]).join("?")).toContain("pg_advisory_xact_lock");
    expect(values).toContain("TIKTOK:maya");
  });

  it("allows no deal at all (campaignId null)", async () => {
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "YOUTUBE", handle: "maya-yt" });
    expect(out).toMatchObject({ kind: "ok", account: { campaignId: null } });
  });

  it.each([
    ["FACEBOOK", "maya"],
    ["SNAPCHAT", "maya"],
    ["INSTAGRAM", "maya posts"],
    ["INSTAGRAM", ""],
  ])("refuses %s %j as invalid and writes nothing", async (platform, handle) => {
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform, handle });
    expect(out.kind).toBe("invalid");
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("already-connected: the student holds it live on ANY provider, any case", async () => {
    rows.push(row({ id: "login", userId: "student", username: "MAYA.posts", provider: "POST_FOR_ME" }));
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "maya.posts" });
    expect(out).toEqual({ kind: "already-connected" });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("already-connected: a stored leading @ still matches", async () => {
    rows.push(row({ id: "login", userId: "student", username: "@maya.posts" }));
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "maya.posts" });
    expect(out).toEqual({ kind: "already-connected" });
  });

  it("held-by-other-user: another Ripple user holds it live", async () => {
    rows.push(row({ id: "theirs", userId: "someone-else", username: "maya.posts" }));
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "Maya.Posts" });
    expect(out).toEqual({ kind: "held-by-other-user" });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("does not count disconnected rows or other platforms", async () => {
    rows.push(row({ id: "gone", userId: "someone-else", username: "maya.posts", disconnectedAt: new Date() }));
    rows.push(row({ id: "tt", userId: "someone-else", username: "maya.posts", platform: "TIKTOK" }));
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "maya.posts" });
    expect(out.kind).toBe("ok");
  });

  it("revives a disconnected PUBLIC_HANDLE row instead of duplicating it", async () => {
    rows.push(
      row({
        id: "old-handle",
        userId: "student",
        platformUserId: "handle:maya.posts",
        username: "maya.posts",
        provider: PUBLIC_HANDLE_PROVIDER,
        accessToken: "",
        disconnectedAt: new Date("2026-10-01T00:00:00Z"),
        // The old run's failures: 3+ in a row backs the tick off 24 h.
        syncFailCount: 5,
        syncErrorAt: new Date("2026-10-01T00:00:00Z"),
        syncErrorKind: "payload",
        syncFailingSince: new Date("2026-09-28T00:00:00Z"),
      }),
    );
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "Maya.Posts",
      campaignId: "deal-1",
    });
    expect(out).toEqual({
      kind: "ok",
      revived: true,
      account: { id: "old-handle", platform: "INSTAGRAM", username: "Maya.Posts", campaignId: "deal-1" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].disconnectedAt).toBeNull();
    // A revive starts a new run: the old failures (and their back-off) are gone.
    expect(rows[0]).toMatchObject({ syncFailCount: 0, syncErrorAt: null, syncErrorKind: null, syncFailingSince: null });
  });

  it("refuses a UGC deal the student does not own", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "maya.posts",
      campaignId: "deal-other",
    });
    expect(out).toEqual({ kind: "invalid", error: "UGC deal not found." });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("refuses a brand-sponsored deal: an unverified username never reaches brand pay", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "maya.posts",
      campaignId: "deal-brand",
    });
    expect(out).toEqual({ kind: "invalid", error: TRACKING_ONLY_BRAND_DEAL_MESSAGE });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("allows a community replica", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "maya.posts",
      campaignId: "deal-community",
    });
    expect(out).toMatchObject({ kind: "ok", account: { campaignId: "deal-community" } });
  });

  it("refuses an archived deal", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "maya.posts",
      campaignId: "deal-archived",
    });
    expect(out).toEqual({ kind: "invalid", error: "UGC deal not found." });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });

  it("an underscore handle is not held by a dotted one (ILIKE wildcard)", async () => {
    rows.push(row({ id: "theirs", userId: "someone-else", username: "john.doe" }));
    rows.push(row({ id: "mine", userId: "student", username: "johnXdoe" }));
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "john_doe" });
    expect(out.kind).toBe("ok");
  });

  it("never revives a retired legacy PARTNER row that holds the same key", async () => {
    rows.push(
      row({
        id: "old-partner",
        userId: "student",
        platformUserId: "handle:maya.posts",
        username: "maya.posts",
        provider: "PARTNER",
        accessToken: "",
        disconnectedAt: new Date("2026-09-01T00:00:00Z"),
      }),
    );
    const out = await upsertPublicHandleAccount(tx, { userId: "student", platform: "INSTAGRAM", handle: "maya.posts" });
    expect(out).toEqual({ kind: "invalid", error: HANDLE_KEY_TAKEN_MESSAGE });
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ provider: "PARTNER", disconnectedAt: new Date("2026-09-01T00:00:00Z") });
  });

  it("routes the campaign write through the admin-controlled guard", async () => {
    const out = await upsertPublicHandleAccount(tx, {
      userId: "student",
      platform: "INSTAGRAM",
      handle: "maya.posts",
      campaignId: "deal-boosted",
    });
    expect(out.kind).toBe("invalid");
    expect(tx.campaign.findMany).toHaveBeenCalled();
    expect(tx.connectedAccount.upsert).not.toHaveBeenCalled();
  });
});

describe("disconnectPublicHandleAccount", () => {
  const handleRow = () =>
    row({
      id: "handle-1",
      userId: "student",
      platformUserId: "handle:maya.posts",
      username: "maya.posts",
      provider: PUBLIC_HANDLE_PROVIDER,
      accessToken: "",
      campaignId: "deal-1",
    });

  it("soft-disconnects: disconnectedAt set, campaignId cleared, row kept", async () => {
    rows.push(handleRow());
    const now = new Date("2026-11-03T12:00:00Z");
    const out = await disconnectPublicHandleAccount(tx, { userId: "student", accountId: "handle-1", now });
    expect(out).toEqual({ kind: "ok" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ disconnectedAt: now, campaignId: null });
  });

  it("never touches a login account", async () => {
    rows.push(row({ id: "login", userId: "student", campaignId: "deal-1" }));
    const out = await disconnectPublicHandleAccount(tx, { userId: "student", accountId: "login" });
    expect(out).toEqual({ kind: "not-found" });
    expect(rows[0]).toMatchObject({ disconnectedAt: null, campaignId: "deal-1" });
  });

  it("never touches another user's tracking account", async () => {
    rows.push(handleRow());
    const out = await disconnectPublicHandleAccount(tx, { userId: "someone-else", accountId: "handle-1" });
    expect(out).toEqual({ kind: "not-found" });
    expect(rows[0].disconnectedAt).toBeNull();
  });

  it("is not-found for an already-disconnected row", async () => {
    rows.push({ ...handleRow(), disconnectedAt: new Date() });
    const out = await disconnectPublicHandleAccount(tx, { userId: "student", accountId: "handle-1" });
    expect(out).toEqual({ kind: "not-found" });
  });
});
