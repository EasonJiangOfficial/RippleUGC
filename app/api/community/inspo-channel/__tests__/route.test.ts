/**
 * GET/PUT/DELETE /api/community/inspo-channel — the community "Inspo channel"
 * card (handoffs/2026-10-22-community-discord-inspo-channel.md).
 *
 * Guard matrix (D4): every verb resolves a COMMUNITY leader seat
 * (requireCommunityLeader); writes are refused from every read-only preview
 * cookie and from an admin act-as, with nothing written. Then: the channel
 * list carries a per-channel permission check, the chip, and a re-save that
 * clears a Missing-permission stop. Discord is mocked; nothing leaves the box.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const {
  requireCommunityLeader,
  guardAdminImpersonation,
  resolveOrgDiscordConnection,
  rest,
  getTrendingDropsEnabled,
  enqueueTrendDelivery,
  removeDiscordConnection,
  checkRateLimit,
  db,
} = vi.hoisted(() => ({
  requireCommunityLeader: vi.fn(),
  guardAdminImpersonation: vi.fn(),
  resolveOrgDiscordConnection: vi.fn(),
  rest: {
    listGuildChannels: vi.fn(),
    fetchCurrentUser: vi.fn(),
    fetchGuildRoles: vi.fn(),
    fetchGuildMember: vi.fn(),
  },
  getTrendingDropsEnabled: vi.fn(),
  enqueueTrendDelivery: vi.fn(),
  removeDiscordConnection: vi.fn(),
  checkRateLimit: vi.fn(),
  db: {
    campaignMessaging: { findUnique: vi.fn() },
    discordTrendingFeedConfig: { findUnique: vi.fn(), upsert: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
    discordTrendDelivery: { findMany: vi.fn(), updateMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation }));
vi.mock("@/lib/community/discord-digest", () => ({ resolveOrgDiscordConnection }));
vi.mock("@/lib/discord/rest", () => rest);
vi.mock("@/lib/site-settings", () => ({ getTrendingDropsEnabled }));
vi.mock("@/lib/queue", () => ({ enqueueTrendDelivery }));
vi.mock("@/lib/messaging/connect", () => ({ removeDiscordConnection }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit }));

import { GET, PUT, DELETE } from "../route";
import { READ_ONLY_PREVIEW_COOKIES } from "@/lib/community/clear-preview-cookies";
import { INSPO_REQUIRED_PERMISSIONS, PERM_CREATE_PUBLIC_THREADS } from "@/lib/community/inspo-install";

const COMMUNITY = "community-1";
const GUILD = "100000000000000001";
const BOT = "200000000000000002";
const BOT_ROLE = "300000000000000003";
const CHAN = "400000000000000004";
const NO_THREADS_CHAN = "400000000000000005";
const HIDDEN_CHAN = "400000000000000006";
const OTHER_GUILD_CHAN = "999000000000000009";

const LEADER = {
  userId: "leader-1",
  communityId: COMMUNITY,
  communityName: "Crew",
  teamRole: "OWNER",
  opportunitiesEnabled: true,
  error: null,
};

function req(method: string, body?: unknown, cookie?: string): NextRequest {
  return new NextRequest("http://localhost/api/community/inspo-channel", {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(cookie ? { headers: { cookie } } : {}),
  });
}

function feed(over: Record<string, unknown> = {}) {
  return {
    id: "feed-1",
    brandId: COMMUNITY,
    channelId: CHAN,
    channelName: "inspo",
    enabled: true,
    blockedAt: null,
    blockedReason: null,
    blockedCode: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  requireCommunityLeader.mockResolvedValue(LEADER);
  guardAdminImpersonation.mockResolvedValue(null);
  resolveOrgDiscordConnection.mockResolvedValue({ messagingId: "cm-1", botToken: "bot-tok", guildId: GUILD });
  db.campaignMessaging.findUnique.mockResolvedValue({ guildName: "Crew HQ" });
  db.discordTrendingFeedConfig.findUnique.mockResolvedValue(null);
  db.discordTrendingFeedConfig.count.mockResolvedValue(1);
  db.discordTrendingFeedConfig.upsert.mockImplementation(async ({ create, update }: { create: object; update: object }) =>
    feed({ ...create, ...update }),
  );
  db.discordTrendDelivery.findMany.mockResolvedValue([]);
  db.discordTrendDelivery.updateMany.mockResolvedValue({ count: 0 });
  db.$transaction.mockImplementation((ops: Promise<unknown>[]) => Promise.all(ops));
  getTrendingDropsEnabled.mockResolvedValue(true);
  removeDiscordConnection.mockResolvedValue({ removed: true });
  checkRateLimit.mockResolvedValue({ allowed: true, remaining: 19, retryAfterSec: 0 });
  db.discordTrendingFeedConfig.deleteMany.mockResolvedValue({ count: 1 });

  rest.listGuildChannels.mockResolvedValue({
    ok: true,
    value: [
      { id: CHAN, name: "inspo", type: 0, permission_overwrites: [] },
      {
        id: NO_THREADS_CHAN,
        name: "no-threads",
        type: 0,
        permission_overwrites: [
          { id: BOT_ROLE, type: 0, allow: "0", deny: PERM_CREATE_PUBLIC_THREADS.toString() },
        ],
      },
      {
        id: HIDDEN_CHAN,
        name: "staff",
        type: 0,
        permission_overwrites: [{ id: GUILD, type: 0, allow: "0", deny: String(1 << 10) }],
      },
      { id: "500000000000000007", name: "Voice", type: 2, permission_overwrites: [] },
    ],
  });
  rest.fetchCurrentUser.mockResolvedValue({ ok: true, value: { id: BOT } });
  rest.fetchGuildRoles.mockResolvedValue({
    ok: true,
    value: [
      { id: GUILD, name: "@everyone", position: 0, permissions: "0" },
      { id: BOT_ROLE, name: "Ripple", position: 1, permissions: INSPO_REQUIRED_PERMISSIONS.toString() },
    ],
  });
  rest.fetchGuildMember.mockResolvedValue({ ok: true, value: { roles: [BOT_ROLE] } });
});

// ─── D4 guard matrix ───────────────────────────────────────────────────────

describe("guards", () => {
  const refusal = NextResponse.json({ error: "Community access required" }, { status: 403 });

  it.each([
    ["GET", () => GET()],
    ["PUT", () => PUT(req("PUT", { channelId: CHAN }))],
    ["DELETE", () => DELETE(req("DELETE"))],
  ])("%s: a caller who is not this community's leader seat gets requireCommunityLeader's refusal", async (_v, call) => {
    requireCommunityLeader.mockResolvedValue({ ...LEADER, userId: null, communityId: null, error: refusal });
    expect(await call()).toBe(refusal);
    expect(rest.listGuildChannels).not.toHaveBeenCalled();
    expect(db.discordTrendingFeedConfig.upsert).not.toHaveBeenCalled();
    expect(removeDiscordConnection).not.toHaveBeenCalled();
  });

  it.each(READ_ONLY_PREVIEW_COOKIES)("PUT and DELETE are refused with the %s preview cookie, nothing written", async (name) => {
    const put = await PUT(req("PUT", { channelId: CHAN }, `${name}=x`));
    const del = await DELETE(req("DELETE", undefined, `${name}=x`));
    for (const res of [put, del]) {
      expect(res.status).toBe(403);
      expect((await res.json()).code).toBe("read_only_session");
    }
    expect(db.discordTrendingFeedConfig.upsert).not.toHaveBeenCalled();
    expect(removeDiscordConnection).not.toHaveBeenCalled();
  });

  it("PUT and DELETE are refused during an admin act-as, nothing written", async () => {
    const actAs = NextResponse.json({ error: "disabled while logged in as another user" }, { status: 403 });
    guardAdminImpersonation.mockResolvedValue(actAs);
    expect(await PUT(req("PUT", { channelId: CHAN }))).toBe(actAs);
    expect(await DELETE(req("DELETE"))).toBe(actAs);
    expect(db.discordTrendingFeedConfig.upsert).not.toHaveBeenCalled();
    expect(removeDiscordConnection).not.toHaveBeenCalled();
  });

  it("GET (a read) still works in a preview", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
  });
});

// ─── GET: channels + chip ──────────────────────────────────────────────────

describe("GET", () => {
  it("lists the text channels the bot can see, each with whether it can post a drop", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed());
    const json = await (await GET()).json();
    expect(json).toEqual({
      connected: true,
      guildName: "Crew HQ",
      channels: [
        { id: CHAN, name: "inspo", canPost: true },
        { id: NO_THREADS_CHAN, name: "no-threads", canPost: false },
      ],
      channelId: CHAN,
      channelName: "inspo",
      enabled: true,
      status: "posting",
      recovery: null,
    });
    // Scoped to THIS community's connection and guild only.
    expect(resolveOrgDiscordConnection).toHaveBeenCalledWith(COMMUNITY);
    expect(rest.listGuildChannels).toHaveBeenCalledWith("bot-tok", GUILD);
    expect(db.discordTrendingFeedConfig.findUnique).toHaveBeenCalledWith({ where: { brandId: COMMUNITY } });
  });

  it("missing_permission when the linked channel denies the bot a thread permission", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed({ channelId: NO_THREADS_CHAN }));
    expect((await (await GET()).json()).status).toBe("missing_permission");
  });

  it("missing_permission after the worker stopped the feed on a 403; the fix offered is Retry", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(
      feed({ blockedAt: new Date(), blockedCode: 403 }),
    );
    expect(await (await GET()).json()).toMatchObject({ status: "missing_permission", recovery: "retry" });
  });

  it("the fix offered is Reconnect when the install itself lacks the thread permissions (an Alerts-page install)", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed());
    rest.fetchGuildRoles.mockResolvedValue({
      ok: true,
      value: [
        { id: GUILD, name: "@everyone", position: 0, permissions: "0" },
        { id: BOT_ROLE, name: "Ripple", position: 1, permissions: "19456" },
      ],
    });
    expect(await (await GET()).json()).toMatchObject({ status: "missing_permission", recovery: "reconnect" });
  });

  it("Retry for a channel overwrite: the install is fine, the leader fixes the channel in Discord, then re-checks", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed({ channelId: NO_THREADS_CHAN }));
    expect(await (await GET()).json()).toMatchObject({ status: "missing_permission", recovery: "retry" });
  });

  it("unknown, never posting, when Discord does not answer the listing; the saved channel keeps its name", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed());
    rest.listGuildChannels.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "x" } });
    expect(await (await GET()).json()).toMatchObject({
      status: "unknown",
      recovery: null,
      channels: [],
      channelId: CHAN,
      channelName: "inspo",
    });
  });

  it("429 past the per-community limit, before any Discord call (the bot token's global limit is shared)", async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, remaining: 0, retryAfterSec: 12 });
    const res = await GET();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("12");
    expect(checkRateLimit).toHaveBeenCalledWith(`community-inspo-channel:${COMMUNITY}`, { maxRequests: 20, windowSec: 60 });
    expect(rest.listGuildChannels).not.toHaveBeenCalled();
    expect(resolveOrgDiscordConnection).not.toHaveBeenCalled();
  });

  it("disconnected with no connection, and no Discord call at all", async () => {
    resolveOrgDiscordConnection.mockResolvedValue(null);
    const json = await (await GET()).json();
    expect(json).toMatchObject({ connected: false, channels: [], status: "disconnected" });
    expect(rest.listGuildChannels).not.toHaveBeenCalled();
  });

  it("disconnected when the bot was removed from the server (Discord 403 on the listing)", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed());
    rest.listGuildChannels.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "x" } });
    expect((await (await GET()).json()).status).toBe("disconnected");
  });

  it("Couldn't load (unknown + Retry), never disconnected, when Discord rejects the bot token (401)", async () => {
    // The token is Ripple's one shared bot: reconnecting re-stores the same
    // token, so a 401 is a load failure, not a lost server (2026-10-22).
    for (const f of [feed(), null]) {
      db.discordTrendingFeedConfig.findUnique.mockResolvedValue(f);
      rest.listGuildChannels.mockResolvedValue({ ok: false, failure: { kind: "unauthorized", message: "x" } });
      const json = await (await GET()).json();
      expect(json).toMatchObject({ connected: true, status: "unknown", recovery: null });
    }
  });

  it("paused when Ripple's own drops are off (the platform kill switch)", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue(feed());
    getTrendingDropsEnabled.mockResolvedValue(false);
    expect((await (await GET()).json()).status).toBe("paused");
  });
});

// ─── PUT: link, re-save, revive ────────────────────────────────────────────

describe("PUT", () => {
  it("refuses a channel id that is not a snowflake", async () => {
    for (const channelId of [undefined, "", "../x", "123"]) {
      expect((await PUT(req("PUT", { channelId }))).status).toBe(400);
    }
    expect(db.discordTrendingFeedConfig.upsert).not.toHaveBeenCalled();
  });

  it("refuses before Discord is connected", async () => {
    resolveOrgDiscordConnection.mockResolvedValue(null);
    expect((await PUT(req("PUT", { channelId: CHAN }))).status).toBe(400);
  });

  it("refuses a channel that is not in THIS community's server (cross-guild IDOR), or that the bot cannot see", async () => {
    for (const channelId of [OTHER_GUILD_CHAN, HIDDEN_CHAN]) {
      expect((await PUT(req("PUT", { channelId }))).status).toBe(400);
    }
    expect(db.discordTrendingFeedConfig.upsert).not.toHaveBeenCalled();
  });

  it("links the channel on the community's own feed row, switched on, and returns the chip", async () => {
    const res = await PUT(req("PUT", { channelId: CHAN }));
    expect(res.status).toBe(200);
    expect(db.discordTrendingFeedConfig.upsert).toHaveBeenCalledWith({
      where: { brandId: COMMUNITY },
      create: { brandId: COMMUNITY, channelId: CHAN, channelName: "inspo", enabled: true, createdByUserId: "leader-1" },
      update: {
        channelId: CHAN,
        channelName: "inspo",
        enabled: true,
        blockedAt: null,
        blockedReason: null,
        blockedCode: null,
      },
    });
    expect((await res.json()).status).toBe("posting");
  });

  it("a re-save after a Missing-permission stop clears it and revives every refused delivery (same channel)", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", channelId: CHAN, enabled: true });
    db.discordTrendDelivery.findMany.mockResolvedValue([{ id: "d1" }, { id: "d2" }]);

    const res = await PUT(req("PUT", { channelId: CHAN }));
    expect(res.status).toBe(200);
    expect(db.discordTrendingFeedConfig.upsert.mock.calls[0][0].update).toMatchObject({
      blockedAt: null,
      blockedCode: null,
    });
    expect(db.discordTrendDelivery.findMany).toHaveBeenCalledWith({
      where: {
        feedConfigId: "feed-1",
        status: "BLOCKED_PERMISSION",
        claimedAt: { gte: expect.any(Date) },
        OR: [
          { lastErrorKind: { in: ["forbidden", "unauthorized"] } },
          { lastErrorKind: "not_found", failedPhase: "EMBED" },
        ],
      },
      select: { id: true },
    });
    expect(db.discordTrendDelivery.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["d1", "d2"] } },
      data: { status: "RETRYABLE", nextAttemptAt: null },
    });
    expect(enqueueTrendDelivery).toHaveBeenCalledWith("d1", { force: true });
    expect(enqueueTrendDelivery).toHaveBeenCalledWith("d2", { force: true });
  });

  it("a NEW channel revives only never-posted deliveries (a posted one's thread is in the old channel)", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", channelId: NO_THREADS_CHAN, enabled: true });
    await PUT(req("PUT", { channelId: CHAN }));
    expect(db.discordTrendDelivery.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ feedConfigId: "feed-1", status: "BLOCKED_PERMISSION", discordMessageId: null }),
      select: { id: true },
    });
  });

  it("a NEW channel closes, in the same transaction, every unfinished delivery already posted in the OLD one", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", channelId: NO_THREADS_CHAN, enabled: true });
    expect((await PUT(req("PUT", { channelId: CHAN }))).status).toBe(200);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.discordTrendDelivery.updateMany).toHaveBeenCalledWith({
      where: {
        feedConfigId: "feed-1",
        discordMessageId: { not: null },
        status: { notIn: ["COMPLETE", "FAILED_TERMINAL"] },
      },
      data: { status: "FAILED_TERMINAL", nextAttemptAt: null, lastErrorKind: "channel_changed" },
    });
  });

  it("the SAME channel closes nothing", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", channelId: CHAN, enabled: true });
    await PUT(req("PUT", { channelId: CHAN }));
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.discordTrendDelivery.updateMany).not.toHaveBeenCalled();
  });

  it("switching it off revives nothing", async () => {
    db.discordTrendingFeedConfig.findUnique.mockResolvedValue({ id: "feed-1", channelId: CHAN, enabled: true });
    const res = await PUT(req("PUT", { channelId: CHAN, enabled: false }));
    expect((await res.json()).status).toBe("off");
    expect(db.discordTrendDelivery.findMany).not.toHaveBeenCalled();
    expect(enqueueTrendDelivery).not.toHaveBeenCalled();
  });

  it("409 when another feed already posts into that channel", async () => {
    db.discordTrendingFeedConfig.upsert.mockRejectedValue(Object.assign(new Error("dup"), { code: "P2002" }));
    expect((await PUT(req("PUT", { channelId: CHAN }))).status).toBe(409);
  });

  it.each([
    ["column list", ["brandId"]],
    ["index name", "DiscordTrendingFeedConfig_brandId_key"],
  ])("two racing first saves (P2002 on brandId, %s): the loser saves as an update, not a 409", async (_shape, target) => {
    db.discordTrendingFeedConfig.upsert
      .mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002", meta: { target } }))
      .mockImplementationOnce(async ({ update }: { update: Record<string, unknown> }) => feed(update));
    const res = await PUT(req("PUT", { channelId: CHAN }));
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe("posting");
    expect(db.discordTrendingFeedConfig.upsert).toHaveBeenCalledTimes(2);
  });

  it("a P2002 on channelId is still the 409, and is not retried", async () => {
    db.discordTrendingFeedConfig.upsert.mockRejectedValue(
      Object.assign(new Error("dup"), { code: "P2002", meta: { target: ["channelId"] } }),
    );
    const res = await PUT(req("PUT", { channelId: CHAN }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("That channel is already linked to another feed");
    expect(db.discordTrendingFeedConfig.upsert).toHaveBeenCalledTimes(1);
  });

  describe("a channel still named by another org's switched-off feed", () => {
    function rows(holder: Record<string, unknown> | null) {
      db.discordTrendingFeedConfig.findUnique.mockImplementation(async ({ where }: { where: Record<string, string> }) =>
        where.channelId === CHAN ? holder : null,
      );
    }

    it("is released in the same transaction: that org disconnected, and this server is THIS community's now", async () => {
      rows({ id: "feed-old", brandId: "other-org", enabled: false });
      const res = await PUT(req("PUT", { channelId: CHAN }));
      expect(res.status).toBe(200);
      expect(db.discordTrendingFeedConfig.deleteMany).toHaveBeenCalledWith({ where: { id: "feed-old", enabled: false } });
      expect(db.$transaction).toHaveBeenCalledTimes(1);
      const [ops] = db.$transaction.mock.calls[0] as [unknown[]];
      expect(ops).toHaveLength(2); // the release, then the upsert
      expect((await res.json()).channelId).toBe(CHAN);
    });

    it.each([
      ["a LIVE feed of another org", { id: "feed-live", brandId: "other-org", enabled: true }],
      ["Ripple's own feed", { id: "feed-ripple", brandId: null, enabled: false }],
      ["this community's own feed", { id: "feed-1", brandId: COMMUNITY, enabled: false }],
    ])("is never released from %s", async (_label, holder) => {
      rows(holder);
      await PUT(req("PUT", { channelId: CHAN }));
      expect(db.discordTrendingFeedConfig.deleteMany).not.toHaveBeenCalled();
    });
  });
});

// ─── DELETE ────────────────────────────────────────────────────────────────

describe("DELETE", () => {
  it("disconnects THIS community's Discord (which also switches its feed off)", async () => {
    const res = await DELETE(req("DELETE"));
    expect(res.status).toBe(200);
    expect(removeDiscordConnection).toHaveBeenCalledWith(COMMUNITY);
  });
});
