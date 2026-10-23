/**
 * Manual Discord server setup route tests.
 *
 * Runs the REAL saveDiscordConnection (prisma/encrypt/brand-campaign mocked) so
 * the happy path asserts the actual upsert args: token ENCRYPTED, row keyed to
 * the session brand's master campaign, guildName + fallback channelId stored.
 *
 * Matrix: authz (creator 403), snowflake validation (+ trim/quote tolerance),
 * bot-not-in-guild 422 + inviteUrl preselect, wrong-guild / non-text /
 * invisible channel 422s, Discord-unreachable 502, no-env 500s, save-failure
 * 500, GET inviteUrl shape, and token never echoed in any error body.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const requireBrandSession = vi.fn();
vi.mock("@/lib/brand-auth", () => ({
  requireBrandSession: () => requireBrandSession(),
}));

const findFirst = vi.fn();
const findUnique = vi.fn();
const upsert = vi.fn();
const deleteMany = vi.fn();
const $transaction = vi.fn();
const userFindUnique = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignMessaging: {
      findFirst: (...a: unknown[]) => findFirst(...a),
      findUnique: (...a: unknown[]) => findUnique(...a),
      upsert: (...a: unknown[]) => upsert(...a),
    },
    creatorApprovalChannel: {
      deleteMany: (...a: unknown[]) => deleteMany(...a),
    },
    // A guild switch also switches the org's trending/inspo feed off.
    discordTrendingFeedConfig: {
      updateMany: () => Promise.resolve({ count: 0 }),
    },
    user: {
      findUnique: (...a: unknown[]) => userFindUnique(...a),
    },
    $transaction: (...a: unknown[]) => $transaction(...a),
  },
}));

const getOrCreateBrandCampaign = vi.fn();
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (...a: unknown[]) => getOrCreateBrandCampaign(...a),
}));

// Deterministic marker — asserts "was encrypted" without a real ENCRYPTION_KEY.
vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => `enc(${s})`,
}));

// Mirror the real MessagingApiError (status-carrying) so the route's
// `instanceof` checks work against what the tests throw. Declared INSIDE the
// hoisted factory (TDZ-safe); tests reach it via the mocked-module import.
const httpRequest = vi.fn();
vi.mock("@/lib/messaging/http", () => {
  class MessagingApiError extends Error {
    readonly status?: number;
    constructor(message: string, status?: number) {
      super(message);
      this.name = "MessagingApiError";
      this.status = status;
    }
  }
  return {
    httpRequest: (...a: unknown[]) => httpRequest(...a),
    MessagingApiError,
  };
});

import { MessagingApiError } from "@/lib/messaging/http";
import { GET, POST } from "../route";

const GUILD = "123456789012345678";
const CHANNEL = "987654321098765432";
const BOT_TOKEN = "static-bot-token";
/** The Discord snowflake that OWNS `GUILD`, and the caller's linked account. */
const GUILD_OWNER_SNOWFLAKE = "555555555555555555";
/** Somebody else's Discord account — an ordinary authenticated brand user. */
const OUTSIDER_SNOWFLAKE = "666666666666666666";

function postReq(body: unknown): NextRequest {
  return new NextRequest("https://app/api/brand/messaging/discord/manual", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Default upstream behavior: bot is in GUILD; CHANNEL is a text channel of it. */
function mockDiscordHappy() {
  httpRequest.mockImplementation(async (url: unknown) => {
    const u = String(url);
    if (u === `https://discord.com/api/v10/guilds/${GUILD}`) {
      return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
    }
    if (u === `https://discord.com/api/v10/channels/${CHANNEL}`) {
      return { id: CHANNEL, guild_id: GUILD, type: 0, name: "general" };
    }
    throw new Error(`unexpected url: ${u}`);
  });
}

beforeEach(() => {
  process.env.DISCORD_BOT_TOKEN = BOT_TOKEN;
  process.env.DISCORD_CLIENT_ID = "cid";
  delete process.env.DISCORD_APP_ID;
  requireBrandSession
    .mockReset()
    .mockResolvedValue({ brandId: "brand-1", error: null });
  findFirst.mockReset().mockResolvedValue(null);
  findUnique.mockReset().mockResolvedValue(null); // default: no existing connection
  upsert.mockReset().mockResolvedValue({ id: "cm-1", campaignId: "camp-brand-1" });
  deleteMany.mockReset().mockResolvedValue({ count: 0 });
  $transaction
    .mockReset()
    .mockImplementation((ops: unknown) => Promise.all(ops as Promise<unknown>[]));
  getOrCreateBrandCampaign.mockReset().mockResolvedValue({ id: "camp-brand-1" });
  // The default world: the brand's Ripple login is linked to the Discord
  // account that OWNS the guild they are pasting.
  userFindUnique
    .mockReset()
    .mockResolvedValue({ discordUserId: GUILD_OWNER_SNOWFLAKE });
  httpRequest.mockReset();
  mockDiscordHappy();
});

afterEach(() => {
  delete process.env.DISCORD_BOT_TOKEN;
  delete process.env.DISCORD_CLIENT_ID;
  delete process.env.DISCORD_APP_ID;
});

describe("GET /api/brand/messaging/discord/manual", () => {
  it("returns the invite URL shape + configured:true when env is present", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(true);
    expect(body.inviteUrl).toBe(
      "https://discord.com/oauth2/authorize?client_id=cid&permissions=19456&scope=bot%20applications.commands",
    );
    expect(body.connection).toBeNull();
  });

  // GUARD: `bot` alone joins the guild but registers no slash commands — the
  // 2026-08-10 bug where /remind and /note never appeared in the command
  // picker for any newly-connected brand. Assert the SCOPE, not just that
  // some URL string changed, so a future edit that drops the scope again
  // fails here rather than shipping silently for months like it did before.
  it("guard: the invite scope always includes applications.commands, not just bot", async () => {
    const body = await (await GET()).json();
    const scope = new URL(body.inviteUrl as string).searchParams.get("scope");
    expect(scope).toContain("bot");
    expect(scope).toContain("applications.commands");
  });

  it("includes the brand's current connection when one exists", async () => {
    findFirst.mockResolvedValue({
      guildId: GUILD,
      guildName: "My Guild",
      channelId: CHANNEL,
    });
    const body = await (await GET()).json();
    expect(body.connection).toEqual({
      guildId: GUILD,
      guildName: "My Guild",
      channelId: CHANNEL,
    });
    // Brand-scoped lookup — master campaign of THIS brand only.
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          campaign: { brandId: "brand-1", userId: "brand-1" },
        }),
      }),
    );
  });

  it("greys out gracefully (configured:false, no inviteUrl) when env is missing", async () => {
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_BOT_TOKEN;
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.configured).toBe(false);
    expect(body.inviteUrl).toBeNull();
  });

  it("configured:false when only the bot token is missing (client id present)", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    const body = await (await GET()).json();
    expect(body.configured).toBe(false);
    expect(body.inviteUrl).toContain("client_id=cid"); // invite still buildable
  });

  it("returns the brand-auth error for a non-brand caller (403)", async () => {
    requireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await GET();
    expect(res.status).toBe(403);
    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe("POST /api/brand/messaging/discord/manual — authz + validation", () => {
  it("returns the brand-auth error for a creator (403), touching nothing", async () => {
    requireBrandSession.mockResolvedValue({
      brandId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(403);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("400s on invalid JSON", async () => {
    const res = await POST(postReq("not-json{{"));
    expect(res.status).toBe(400);
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["missing", undefined],
    ["non-string", 123456789012345678],
    ["non-numeric", "my-cool-server"],
    ["too short", "1234567890123456"], // 16 digits
    ["too long", "123456789012345678901"], // 21 digits
  ])("400s on a %s guildId (no Discord call, no save)", async (_label, guildId) => {
    const res = await POST(postReq({ guildId }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Server ID/);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("400s on an invalid defaultChannelId (no Discord call, no save)", async () => {
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: "nope" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/channel ID/i);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("tolerates pasted whitespace and quotes around both ids", async () => {
    const res = await POST(
      postReq({ guildId: `  "${GUILD}" `, defaultChannelId: ` '${CHANNEL}' ` }),
    );
    expect(res.status).toBe(200);
    expect(httpRequest).toHaveBeenCalledWith(
      `https://discord.com/api/v10/guilds/${GUILD}`,
      expect.anything(),
    );
    expect(httpRequest).toHaveBeenCalledWith(
      `https://discord.com/api/v10/channels/${CHANNEL}`,
      expect.anything(),
    );
    expect(upsert.mock.calls[0][0].create.guildId).toBe(GUILD);
    expect(upsert.mock.calls[0][0].create.channelId).toBe(CHANNEL);
  });

  it("treats a blank / whitespace defaultChannelId as absent", async () => {
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: "  " }));
    expect(res.status).toBe(200);
    expect(httpRequest).toHaveBeenCalledTimes(1); // guild check only
    expect(upsert.mock.calls[0][0].create.channelId).toBeNull();
  });
});

describe("POST /api/brand/messaging/discord/manual — Discord verification", () => {
  it("422 + inviteUrl (guild preselected) when the bot isn't in the guild (404)", async () => {
    httpRequest.mockRejectedValue(new MessagingApiError("Unknown Guild", 404));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.error).toMatch(/bot isn't in that server/i);
    expect(body.inviteUrl).toContain("client_id=cid");
    expect(body.inviteUrl).toContain(`guild_id=${GUILD}`);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("422 + inviteUrl when Discord answers 403 (Missing Access)", async () => {
    httpRequest.mockRejectedValue(new MessagingApiError("Missing Access", 403));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(422);
    expect((await res.json()).inviteUrl).toContain(`guild_id=${GUILD}`);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("502 when Discord is unreachable for the guild check (network error)", async () => {
    httpRequest.mockRejectedValue(new MessagingApiError("Request failed: ECONNRESET"));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(502);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("500 when Discord rejects the bot token (401) — config problem, not the user's", async () => {
    httpRequest.mockRejectedValue(new MessagingApiError("401: Unauthorized", 401));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(500);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("422 when the channel belongs to a DIFFERENT guild", async () => {
    httpRequest.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/guilds/"))
        return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
      return { id: CHANNEL, guild_id: "111111111111111111", type: 0, name: "general" };
    });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/different server/i);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("422 when the channel isn't text-capable (e.g. voice, type 2)", async () => {
    httpRequest.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/guilds/"))
        return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
      return { id: CHANNEL, guild_id: GUILD, type: 2, name: "voice-chat" };
    });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/text channel/i);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("accepts an announcement channel (type 5)", async () => {
    httpRequest.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/guilds/"))
        return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
      return { id: CHANNEL, guild_id: GUILD, type: 5, name: "announcements" };
    });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].create.channelName).toBe("announcements");
  });

  it("422 when the bot can't see the channel (404)", async () => {
    httpRequest.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/guilds/"))
        return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
      throw new MessagingApiError("Unknown Channel", 404);
    });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/channel/i);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("502 when Discord is unreachable for the channel check", async () => {
    httpRequest.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/guilds/"))
        return { id: GUILD, name: "My Guild", owner_id: GUILD_OWNER_SNOWFLAKE };
      throw new MessagingApiError("Request failed: timeout");
    });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(502);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("never echoes the bot token in any error body", async () => {
    httpRequest.mockRejectedValue(
      new MessagingApiError(`secret leak attempt ${BOT_TOKEN}`, 404),
    );
    const res = await POST(postReq({ guildId: GUILD }));
    expect(JSON.stringify(await res.json())).not.toContain(BOT_TOKEN);
  });
});

describe("POST /api/brand/messaging/discord/manual — persistence", () => {
  it("happy path: persists the ENCRYPTED env token + guildName + fallback channel on the brand's master campaign", async () => {
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      guildId: GUILD,
      guildName: "My Guild",
      channelId: CHANNEL,
    });

    expect(getOrCreateBrandCampaign).toHaveBeenCalledWith("brand-1");
    const arg = upsert.mock.calls[0][0];
    expect(arg.where.campaignId_platform).toEqual({
      campaignId: "camp-brand-1",
      platform: "DISCORD",
    });
    // Token is encrypted, never the bare env value.
    expect(arg.create.botAccessToken).toBe(`enc(${BOT_TOKEN})`);
    expect(arg.update.botAccessToken).toBe(`enc(${BOT_TOKEN})`);
    expect(arg.create.guildId).toBe(GUILD);
    expect(arg.create.guildName).toBe("My Guild");
    expect(arg.create.channelId).toBe(CHANNEL);
    expect(arg.create.channelName).toBe("general");
    expect(arg.update.channelId).toBe(CHANNEL);
  });

  it("happy path without a channel: stores guild only and CLEARS any stale fallback", async () => {
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      guildId: GUILD,
      guildName: "My Guild",
      channelId: null,
    });
    const arg = upsert.mock.calls[0][0];
    expect(arg.create.channelId).toBeNull();
    expect(arg.update.channelId).toBeNull(); // stale fallback can't outlive a server change
    expect(arg.update.channelName).toBeNull();
  });

  it("switching to a DIFFERENT server wipes the old per-creator mappings (new channel kept)", async () => {
    // Existing connection points at another guild — its channel ids are stale.
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "111111111111111111" });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(200);
    const arg = upsert.mock.calls[0][0];
    expect(arg.update.guildId).toBe(GUILD);
    expect(arg.update.channelId).toBe(CHANNEL); // validated against the NEW guild
    expect(deleteMany).toHaveBeenCalledWith({
      where: { campaignMessagingId: "cm-1" },
    });
  });

  it("re-saving the SAME server leaves the per-creator mappings alone", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: GUILD });
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(200);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("500s with a clear message when DISCORD_BOT_TOKEN is unset (no Discord call, no save)", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/not configured|isn't configured/i);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("500s when persistence fails (clear message, token not echoed)", async () => {
    upsert.mockRejectedValue(new Error("db down"));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toMatch(/save/i);
    expect(JSON.stringify(body)).not.toContain(BOT_TOKEN);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ "THE BOT IS IN THAT SERVER" PROVES NOTHING ABOUT WHO OWNS IT.
 *
 * ONE static bot serves EVERY guild (see saveDiscordConnection's header), so
 * `GET /guilds/{id}` answering 200 is true for every guild the bot has ever
 * been invited to — including the Ripple community server itself. Anyone who
 * can read a server id off Discord's UI could paste it here and take the
 * binding. The consequence is not cosmetic: the binding is what
 * lib/discord/commands/guild-org.ts reads to decide WHOSE roster a command
 * writes to, and what lib/community/discord-digest.ts reads to decide which
 * channel a creator's private digest is posted into.
 *
 * The proof that IS available from a bot token is `owner_id` on the guild
 * object. So the caller must have linked the Discord account that owns the
 * server. Cannot check ⇒ REFUSE (fail closed) — this decides whether one user
 * may address another user's private channels.
 */
describe("⛔ pasting a server id is a CLAIM, and a claim must be proven", () => {
  it("*** REFUSES a guild owned by somebody else (cross-tenant takeover) ***", async () => {
    // An ordinary authenticated brand user, whose Discord account owns nothing.
    userFindUnique.mockResolvedValue({ discordUserId: OUTSIDER_SNOWFLAKE });
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("*** REFUSES the RIPPLE community guild to a brand that does not own it ***", async () => {
    // The worst case the audit named: claiming this binding makes every
    // creator's private support/editor channel addressable by the claimant.
    userFindUnique.mockResolvedValue({ discordUserId: OUTSIDER_SNOWFLAKE });
    httpRequest.mockImplementation(async () => ({
      id: GUILD,
      name: "Ripple UGC",
      owner_id: GUILD_OWNER_SNOWFLAKE,
    }));
    const res = await POST(postReq({ guildId: GUILD, defaultChannelId: CHANNEL }));
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
    expect($transaction).not.toHaveBeenCalled();
  });

  it("REFUSES when the caller has no linked Discord account (unverifiable ⇒ closed)", async () => {
    userFindUnique.mockResolvedValue({ discordUserId: null });
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("REFUSES when Discord's guild object carries no owner_id to check against", async () => {
    httpRequest.mockImplementation(async () => ({ id: GUILD, name: "My Guild" }));
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("409s when the guild is already bound to ANOTHER org (the DB unique index)", async () => {
    upsert.mockRejectedValue(
      Object.assign(new Error("Unique constraint failed on the fields: (`guildId`)"), {
        code: "P2002",
        meta: { target: ["guildId"] },
      }),
    );
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already/i);
  });

  it("still lets the real owner connect their own server", async () => {
    const res = await POST(postReq({ guildId: GUILD }));
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalled();
  });
});
