/**
 * Brand connection persistence — verifies the bot token is ENCRYPTED before it
 * touches the DB and the row is scoped to the brand's master campaign
 * (IDOR-safe: the campaignId comes from getOrCreateBrandCampaign(brandId), never
 * the request).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const upsert = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: { campaignMessaging: { upsert: (...a: unknown[]) => upsert(...a) } },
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
  });

  it("throws when the bot token is empty (no silent write)", async () => {
    await expect(
      saveDiscordConnection({ brandId: "b", guildId: "g", guildName: null, botToken: "" }),
    ).rejects.toThrow(/botToken is required/);
    expect(upsert).not.toHaveBeenCalled();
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
