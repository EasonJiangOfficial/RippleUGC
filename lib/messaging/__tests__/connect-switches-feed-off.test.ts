/**
 * An org's trending/inspo feed posts into a channel of its Discord connection's
 * server. Disconnecting, or switching to a DIFFERENT server, must switch that
 * feed off in the same transaction: otherwise the static bot keeps posting into
 * the old server (still a member there), or the feed is claimed daily and
 * re-enqueued every 5 minutes with no connection to send through.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const upsert = vi.fn();
const findUnique = vi.fn();
const messagingDeleteMany = vi.fn();
const mappingDeleteMany = vi.fn();
const feedUpdateMany = vi.fn();
const $transaction = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaignMessaging: {
      upsert: (...a: unknown[]) => upsert(...a),
      findUnique: (...a: unknown[]) => findUnique(...a),
      deleteMany: (...a: unknown[]) => messagingDeleteMany(...a),
    },
    creatorApprovalChannel: { deleteMany: (...a: unknown[]) => mappingDeleteMany(...a) },
    discordTrendingFeedConfig: { updateMany: (...a: unknown[]) => feedUpdateMany(...a) },
    $transaction: (...a: unknown[]) => $transaction(...a),
  },
}));
vi.mock("@/lib/brand-campaign", () => ({
  getOrCreateBrandCampaign: () => Promise.resolve({ id: "camp-1" }),
}));
vi.mock("@/lib/encrypt", () => ({ encrypt: (s: string) => `enc(${s})` }));

import { removeDiscordConnection, saveDiscordConnection } from "../connect";

const FEED_OFF = { where: { brandId: "org-1" }, data: { enabled: false } };

beforeEach(() => {
  vi.clearAllMocks();
  upsert.mockReturnValue("UPSERT_OP");
  messagingDeleteMany.mockReturnValue("DELETE_OP");
  mappingDeleteMany.mockReturnValue("MAPPINGS_OP");
  feedUpdateMany.mockReturnValue("FEED_OFF_OP");
  $transaction.mockImplementation(async (ops: unknown[]) =>
    ops.map((op) => (op === "DELETE_OP" ? { count: 1 } : op === "UPSERT_OP" ? { id: "cm-1", campaignId: "camp-1" } : { count: 0 })),
  );
});

describe("saveDiscordConnection", () => {
  it("a DIFFERENT server switches the org's feed off, atomically with the switch", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-old" });
    await saveDiscordConnection({ brandId: "org-1", guildId: "g-new", guildName: null, botToken: "tok" });
    expect(feedUpdateMany).toHaveBeenCalledWith(FEED_OFF);
    expect(upsert.mock.calls[0][0].update).toMatchObject({
      leaderboardGuildId: null,
      leaderboardChannelId: null,
      leaderboardChannelName: null,
      leaderboardConfiguredAt: null,
    });
    expect(upsert.mock.calls[0][0].update).not.toHaveProperty("leaderboardDeliverySlot");
    expect($transaction).toHaveBeenCalledWith(["UPSERT_OP", "MAPPINGS_OP", "FEED_OFF_OP"]);
  });

  it("the SAME server (a re-authorize) leaves the feed alone", async () => {
    findUnique.mockResolvedValue({ id: "cm-1", guildId: "g-1" });
    await saveDiscordConnection({ brandId: "org-1", guildId: "g-1", guildName: null, botToken: "tok" });
    expect(feedUpdateMany).not.toHaveBeenCalled();
    expect(upsert.mock.calls[0][0].update).not.toHaveProperty("leaderboardChannelId");
  });
});

describe("removeDiscordConnection", () => {
  it("switches the org's feed off in the same transaction as the delete", async () => {
    const out = await removeDiscordConnection("org-1");
    expect(messagingDeleteMany).toHaveBeenCalledWith({ where: { campaignId: "camp-1", platform: "DISCORD" } });
    expect(feedUpdateMany).toHaveBeenCalledWith(FEED_OFF);
    expect($transaction).toHaveBeenCalledWith(["DELETE_OP", "FEED_OFF_OP"]);
    expect(out).toEqual({ removed: true });
  });
});
