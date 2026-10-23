/**
 * Brand connection persistence — verifies the bot token is ENCRYPTED before it
 * touches the DB and the row is scoped to the brand's master campaign
 * (IDOR-safe: the campaignId comes from getOrCreateBrandCampaign(brandId), never
 * the request).
 *
 * Also pins the guild-change semantics: connecting a DIFFERENT guild clears the
 * stale fallback channel and wipes the per-creator channel mappings (atomically
 * with the switch); reconnecting the SAME guild leaves both untouched.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const upsert = vi.fn();
const findUnique = vi.fn();
const deleteMany = vi.fn();
const $transaction = vi.fn();
const feedUpdateMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignMessaging: {
      upsert: (...a: unknown[]) => upsert(...a),
      findUnique: (...a: unknown[]) => findUnique(...a),
    },
    creatorApprovalChannel: {
      deleteMany: (...a: unknown[]) => deleteMany(...a),
    },
    discordTrendingFeedConfig: {
      updateMany: (...a: unknown[]) => feedUpdateMany(...a),
    },
    $transaction: (...a: unknown[]) => $transaction(...a),
  },
}));

const getOrCreateBrandCampaign = vi.fn();
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: (...a: unknown[]) => getOrCreateBrandCampaign(...a),
}));

// Encrypt is mocked to a deterministic marker so we can assert "was encrypted"
// without needing a real ENCRYPTION_KEY in the test env.
vi.mock("@/lib/encrypt", () => ({
  encrypt: (s: string) => `enc(${s})`,
}));

import { saveDiscordConnection, saveSlackConnection } from "../connect";

describe("saveDiscordConnection", () => {
  beforeEach(() => {
    upsert.mockReset().mockResolvedValue({ id: "cm-1", campaignId: "camp-brand-1" });
    findUnique.mockReset().mockResolvedValue(null); // default: no existing row
    deleteMany.mockReset().mockResolvedValue({ count: 0 });
    feedUpdateMany.mockReset().mockResolvedValue({ count: 0 });
    $transaction
      .mockReset()
      .mockImplementation((ops: unknown) => Promise.all(ops as Promise<unknown>[]));
    getOrCreateBrandCampaign.mockReset().mockResolvedValue({ id: "camp-brand-1" });
  });

  it("encrypts the bot token and scopes the row to the brand master campaign", async () => {
    await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-1",
      guildName: "My Guild",
      botToken: "raw-bot-token",
    });

    expect(getOrCreateBrandCampaign).toHaveBeenCalledWith("brand-1");
    const arg = upsert.mock.calls[0][0];
    // Keyed on the brand's OWN master campaign + platform (IDOR-safe).
    expect(arg.where.campaignId_platform).toEqual({
      campaignId: "camp-brand-1",
      platform: "DISCORD",
    });
    // Token is encrypted (wrapped by the mocked encrypt), never the bare value.
    expect(arg.create.botAccessToken).toBe("enc(raw-bot-token)");
    expect(arg.update.botAccessToken).toBe("enc(raw-bot-token)");
    expect(arg.create.botAccessToken).not.toBe("raw-bot-token");
    expect(arg.create.guildId).toBe("g-1");
    // First-time connect: nothing stale to wipe.
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it("throws when the bot token is empty (no silent write)", async () => {
    await expect(
      saveDiscordConnection({ brandId: "b", guildId: "g", guildName: null, botToken: "" }),
    ).rejects.toThrow(/botToken is required/);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("stores the fallback channel when channelId/channelName are provided (manual setup)", async () => {
    await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-1",
      guildName: "My Guild",
      botToken: "raw-bot-token",
      channelId: "chan-9",
      channelName: "general",
    });
    const arg = upsert.mock.calls[0][0];
    expect(arg.create.channelId).toBe("chan-9");
    expect(arg.create.channelName).toBe("general");
    expect(arg.update.channelId).toBe("chan-9");
    expect(arg.update.channelName).toBe("general");
  });

  it("OAuth reconnect to the SAME guild leaves the fallback channel and mappings untouched", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-1" });
    await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-1",
      guildName: "My Guild",
      botToken: "raw-bot-token",
    });
    const arg = upsert.mock.calls[0][0];
    expect(arg.update).not.toHaveProperty("channelId");
    expect(arg.update).not.toHaveProperty("channelName");
    expect(arg.create.channelId).toBeNull(); // a fresh row starts without a fallback
    expect(deleteMany).not.toHaveBeenCalled();
    expect($transaction).not.toHaveBeenCalled();
  });

  it("OAuth connect to a DIFFERENT guild clears the stale fallback channel and per-creator mappings", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-old" });
    const row = await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-new",
      guildName: "New Guild",
      botToken: "raw-bot-token",
      // channelId/channelName omitted — the OAuth callback path
    });
    const arg = upsert.mock.calls[0][0];
    // "Leave untouched" would keep an old-guild channel — must clear instead.
    expect(arg.update.channelId).toBeNull();
    expect(arg.update.channelName).toBeNull();
    expect(arg.update.guildId).toBe("g-new");
    // Old-guild per-creator mappings are wiped, atomically with the switch.
    expect(deleteMany).toHaveBeenCalledWith({
      where: { campaignMessagingId: "cm-1" },
    });
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(row).toEqual({ id: "cm-1", campaignId: "camp-brand-1" });
  });

  it("manual switch to a DIFFERENT guild keeps the explicit new channel but still wipes old mappings", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-old" });
    await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-new",
      guildName: "New Guild",
      botToken: "raw-bot-token",
      channelId: "chan-new", // validated against the NEW guild by the route
      channelName: "approvals",
    });
    const arg = upsert.mock.calls[0][0];
    expect(arg.update.channelId).toBe("chan-new"); // explicit value wins
    expect(arg.update.channelName).toBe("approvals");
    expect(deleteMany).toHaveBeenCalledWith({
      where: { campaignMessagingId: "cm-1" },
    });
  });

  it("clears the fallback channel when channelId is explicitly null (same guild — mappings kept)", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-1" });
    await saveDiscordConnection({
      brandId: "brand-1",
      guildId: "g-1",
      guildName: "My Guild",
      botToken: "raw-bot-token",
      channelId: null,
      channelName: null,
    });
    const arg = upsert.mock.calls[0][0];
    expect(arg.update.channelId).toBeNull();
    expect(arg.update.channelName).toBeNull();
    // Same guild — the per-creator mappings are still valid.
    expect(deleteMany).not.toHaveBeenCalled();
  });
});

describe("saveSlackConnection", () => {
  beforeEach(() => {
    upsert.mockReset().mockResolvedValue({ id: "cm-2", campaignId: "camp-brand-2" });
    getOrCreateBrandCampaign.mockReset().mockResolvedValue({ id: "camp-brand-2" });
  });

  it("encrypts the bot token and scopes the row to the brand master campaign", async () => {
    await saveSlackConnection({
      brandId: "brand-2",
      teamId: "T-2",
      teamName: "Acme",
      botToken: "xoxb-raw",
    });

    expect(getOrCreateBrandCampaign).toHaveBeenCalledWith("brand-2");
    const arg = upsert.mock.calls[0][0];
    expect(arg.where.campaignId_platform).toEqual({
      campaignId: "camp-brand-2",
      platform: "SLACK",
    });
    expect(arg.create.slackBotToken).toBe("enc(xoxb-raw)");
    expect(arg.create.slackBotToken).not.toBe("xoxb-raw");
    expect(arg.create.slackTeamId).toBe("T-2");
  });
});
