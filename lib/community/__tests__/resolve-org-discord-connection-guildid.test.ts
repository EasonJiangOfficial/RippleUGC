/**
 * `resolveOrgDiscordConnection` gained a `guildId` field on its return value
 * (lib/discord/trending/deliver.ts's U5 work, tmp/PLAN-discord-trending-drops.md
 * §9.1/§9.3): the Discord trending-feed channel-validation route needs the
 * guild to scope `fetchChannels` and defend against cross-guild IDOR, and the
 * value was ALREADY selected from the DB (`select: { guildId: true }`) but
 * silently discarded before this change.
 *
 * This is a narrow, additive-only regression guard — not a re-test of the
 * function's existing connection-resolution behaviour (already covered by
 * worker/__tests__/daily-discord-digest.test.ts, which exercises the digest
 * caller end-to-end).
 */
import { describe, it, expect, vi } from "vitest";

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    campaignMessaging: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/encrypt", () => ({ decrypt: vi.fn((v: string) => `decrypted:${v}`) }));

import { resolveOrgDiscordConnection } from "@/lib/community/discord-digest";

describe("resolveOrgDiscordConnection — guildId", () => {
  it("returns the connection's guildId (previously selected, but discarded)", async () => {
    prismaMock.campaignMessaging.findFirst.mockResolvedValue({
      id: "msg-1",
      botAccessToken: "enc-token",
      guildId: "guild-123",
    });
    prismaMock.user.findUnique.mockResolvedValue({
      brandName: "Acme",
      name: null,
      orgType: "BRAND",
    });

    const conn = await resolveOrgDiscordConnection("brand-1");
    expect(conn).not.toBeNull();
    expect(conn!.guildId).toBe("guild-123");
    expect(conn!.messagingId).toBe("msg-1");
  });

  it("still returns null (never a connection with a missing guild) when guildId is absent", async () => {
    prismaMock.campaignMessaging.findFirst.mockResolvedValue({
      id: "msg-1",
      botAccessToken: "enc-token",
      guildId: null,
    });
    prismaMock.user.findUnique.mockResolvedValue({ brandName: "Acme", name: null, orgType: "BRAND" });

    const conn = await resolveOrgDiscordConnection("brand-1");
    expect(conn).toBeNull();
  });
});
