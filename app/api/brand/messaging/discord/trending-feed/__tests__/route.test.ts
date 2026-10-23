/**
 * GET/PUT /api/brand/messaging/discord/trending-feed (U9 of
 * tmp/PLAN-discord-trending-drops.md, §9.1).
 *
 * Matrix: non-authority seat refused (requireBrandSession propagates),
 * a channel outside the org's own guild refused (absent from
 * discord.fetchChannels — the SAME mechanism a forum/media channel is
 * refused by, since fetchChannels already filters to postable types), and a
 * channel already claimed by another org's config -> 409 (P2002).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSession(),
}));

const findFirstMessaging = vi.fn();
const findFirstConfig = vi.fn();
const updateConfig = vi.fn();
const createConfig = vi.fn();
const countDelivery = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignMessaging: { findFirst: (...a: unknown[]) => findFirstMessaging(...a) },
    discordTrendingFeedConfig: {
      findFirst: (...a: unknown[]) => findFirstConfig(...a),
      update: (...a: unknown[]) => updateConfig(...a),
      create: (...a: unknown[]) => createConfig(...a),
    },
    discordTrendDelivery: {
      count: (...a: unknown[]) => countDelivery(...a),
    },
  },
}));

vi.mock("@/lib/encrypt", () => ({ decrypt: (s: string) => s.replace("enc(", "").replace(")", "") }));

const assertCommunityAllowed = vi.fn();
vi.mock("@/lib/community/gating", () => ({
  assertCommunityAllowed: (...a: unknown[]) => assertCommunityAllowed(...a),
}));

const fetchChannels = vi.fn();
vi.mock("@/lib/messaging/discord", () => ({ fetchChannels: (...a: unknown[]) => fetchChannels(...a) }));

import { GET, PUT } from "@/app/api/brand/messaging/discord/trending-feed/route";

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/brand/messaging/discord/trending-feed", {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  requireBrandSession.mockResolvedValue({ brandId: "brand1", userId: "brand1", teamRole: "OWNER", error: null });
  findFirstMessaging.mockResolvedValue({ id: "m1", guildId: "guild1", botAccessToken: "enc(tok)" });
  findFirstConfig.mockResolvedValue(null);
  fetchChannels.mockResolvedValue([{ id: "chan1", name: "general" }]);
  countDelivery.mockResolvedValue(0);
  assertCommunityAllowed.mockResolvedValue(null);
});

describe("GET", () => {
  it("propagates a non-authority-seat refusal from requireBrandSession", async () => {
    const err = new Response(JSON.stringify({ error: "Owner or manager access required" }), { status: 403 });
    requireBrandSession.mockResolvedValue({ brandId: null, userId: null, teamRole: null, error: err });
    const res = await GET();
    expect(res).toBe(err as unknown as Response);
  });

  it("surfaces blockedDeliveryCount for a plain 403 even when blockedAt (the 401 org circuit breaker) is null — inventory-leak fix, codex stop-gate 2026-08-14", async () => {
    findFirstConfig.mockResolvedValue({
      id: "cfg1",
      channelId: "chan1",
      channelName: "general",
      enabled: true,
      cadence: "DAILY",
      maxPerDrop: 3,
      recencyDays: 14,
      blockedAt: null,
      blockedReason: null,
    });
    countDelivery.mockResolvedValue(2);

    const res = await GET();
    const json = await res.json();

    expect(countDelivery).toHaveBeenCalledWith({
      where: { feedConfigId: "cfg1", status: "BLOCKED_PERMISSION" },
    });
    expect(json.config.blockedAt).toBeNull();
    expect(json.config.blockedDeliveryCount).toBe(2);
  });

  it("connected: false when Discord isn't connected", async () => {
    findFirstMessaging.mockResolvedValue(null);
    const res = await GET();
    const json = await res.json();
    expect(json.connected).toBe(false);
    expect(json.channels).toEqual([]);
  });
});

describe("PUT", () => {
  it("refuses a channel that is not in the org's OWN guild (absent from fetchChannels — same guard as a forum/media channel)", async () => {
    fetchChannels.mockResolvedValue([{ id: "chan-other", name: "other" }]);
    const res = await PUT(putReq({ channelId: "chan-outside-guild" }));
    expect(res.status).toBe(400);
    expect(createConfig).not.toHaveBeenCalled();
  });

  it("409s when the channel already belongs to a DIFFERENT config", async () => {
    const p2002 = Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
    createConfig.mockRejectedValue(p2002);
    const res = await PUT(putReq({ channelId: "chan1", enabled: true }));
    expect(res.status).toBe(409);
  });

  it("creates a config for a valid, unclaimed channel", async () => {
    createConfig.mockResolvedValue({
      id: "cfg1",
      channelId: "chan1",
      channelName: "general",
      enabled: true,
      cadence: "DAILY",
      maxPerDrop: 3,
      recencyDays: 14,
      blockedAt: null,
      blockedReason: null,
    });
    const res = await PUT(putReq({ channelId: "chan1", enabled: true }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.config.channelId).toBe("chan1");
  });

  it("rejects a channelId that is missing", async () => {
    const res = await PUT(putReq({}));
    expect(res.status).toBe(400);
  });

  it("rejects an invalid cadence", async () => {
    const res = await PUT(putReq({ channelId: "chan1", cadence: "HOURLY" }));
    expect(res.status).toBe(400);
  });
});

describe("PUT — a COMMUNITY org", () => {
  it("is refused: its feed is the Inspo channel, written only through /api/community/inspo-channel", async () => {
    const refusal = new Response(JSON.stringify({ error: "Not available for communities" }), { status: 403 });
    assertCommunityAllowed.mockResolvedValue(refusal);
    const res = await PUT(putReq({ channelId: "chan1", enabled: true }));
    expect(res).toBe(refusal as unknown as Response);
    expect(assertCommunityAllowed).toHaveBeenCalledWith("brand1");
    expect(createConfig).not.toHaveBeenCalled();
    expect(updateConfig).not.toHaveBeenCalled();
    expect(fetchChannels).not.toHaveBeenCalled();
  });
});

// 2026-10-22, owner: "It doesn't show the channel." The stored bot-token copy
// went stale on a rotation, Discord answered 401, and GET hid it behind an
// empty picker. Now the live env token wins and a failed list says why.
describe("GET — live bot token and listError", () => {
  it("lists with the live env token, not the stale stored copy", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "live-tok");
    try {
      const json = await (await GET()).json();
      expect(fetchChannels).toHaveBeenCalledWith("live-tok", "guild1");
      expect(json).toMatchObject({ connected: true, channels: [{ id: "chan1", name: "general" }] });
      expect(json.listError).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [500, "unavailable"],
  ])("a %s on the listing is listError %s, still connected", async (status, listError) => {
    const err = Object.assign(new Error(`responded ${status}`), { name: "MessagingApiError", status });
    fetchChannels.mockRejectedValue(err);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const json = await (await GET()).json();
    expect(json).toMatchObject({ connected: true, channels: [], listError });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
