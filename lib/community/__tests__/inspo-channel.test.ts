/**
 * Community "Inspo channel" — the pure rules: the bot's effective permissions
 * in a channel, the install permission integer, and the status chip.
 * No Discord, no database.
 */
import { describe, it, expect, vi } from "vitest";

// inspo-install pulls the session guards; nothing here calls them.
vi.mock("@/lib/community/auth", () => ({ requireCommunityLeader: vi.fn() }));
vi.mock("@/lib/admin/impersonation", () => ({ guardAdminImpersonation: vi.fn() }));
vi.mock("@/lib/community/clear-preview-cookies", () => ({ READ_ONLY_PREVIEW_COOKIES: [] }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/queue", () => ({ enqueueTrendDelivery: vi.fn() }));

import {
  botChannelPermissions,
  botGuildPermissions,
  deriveInspoChannelStatus,
  inspoRecoveryFor,
} from "@/lib/community/inspo-channel";
import {
  INSPO_REQUIRED_PERMISSIONS,
  PERM_CREATE_PUBLIC_THREADS,
  PERM_SEND_MESSAGES_IN_THREADS,
  PERM_VIEW_CHANNEL,
} from "@/lib/community/inspo-install";

const GUILD = "100000000000000001";
const BOT = "200000000000000002";
const BOT_ROLE = "300000000000000003";
const ALL_NEEDED = INSPO_REQUIRED_PERMISSIONS.toString();

describe("INSPO_REQUIRED_PERMISSIONS", () => {
  it("is exactly View Channel + Send Messages + Embed Links + Create Public Threads + Send Messages in Threads", () => {
    expect(INSPO_REQUIRED_PERMISSIONS.toString()).toBe("309237664768");
  });
});

describe("botChannelPermissions", () => {
  const base = {
    guildId: GUILD,
    botUserId: BOT,
    botRoleIds: [BOT_ROLE],
  };

  it("grants what @everyone plus the bot's own role grant, when the channel has no overwrites", () => {
    const perms = botChannelPermissions({
      ...base,
      roles: [
        { id: GUILD, permissions: PERM_VIEW_CHANNEL.toString() },
        { id: BOT_ROLE, permissions: ALL_NEEDED },
      ],
      overwrites: [],
    });
    expect((perms & INSPO_REQUIRED_PERMISSIONS) === INSPO_REQUIRED_PERMISSIONS).toBe(true);
  });

  it("ignores roles the bot does not hold", () => {
    const perms = botChannelPermissions({
      ...base,
      roles: [
        { id: GUILD, permissions: "0" },
        { id: "999", permissions: ALL_NEEDED },
      ],
      overwrites: [],
    });
    expect(perms).toBe(BigInt(0));
  });

  it("a channel overwrite denying the bot's role Send Messages in Threads takes the thread away", () => {
    const perms = botChannelPermissions({
      ...base,
      roles: [{ id: GUILD, permissions: "0" }, { id: BOT_ROLE, permissions: ALL_NEEDED }],
      overwrites: [
        { id: BOT_ROLE, type: 0, allow: "0", deny: PERM_SEND_MESSAGES_IN_THREADS.toString() },
      ],
    });
    expect((perms & PERM_SEND_MESSAGES_IN_THREADS) === BigInt(0)).toBe(true);
    expect((perms & INSPO_REQUIRED_PERMISSIONS) === INSPO_REQUIRED_PERMISSIONS).toBe(false);
  });

  it("an @everyone deny of View Channel hides the channel unless a role overwrite allows it back", () => {
    const hidden = botChannelPermissions({
      ...base,
      roles: [{ id: GUILD, permissions: ALL_NEEDED }],
      overwrites: [{ id: GUILD, type: 0, allow: "0", deny: PERM_VIEW_CHANNEL.toString() }],
    });
    expect((hidden & PERM_VIEW_CHANNEL) === BigInt(0)).toBe(true);

    const allowedBack = botChannelPermissions({
      ...base,
      roles: [{ id: GUILD, permissions: ALL_NEEDED }],
      overwrites: [
        { id: GUILD, type: 0, allow: "0", deny: PERM_VIEW_CHANNEL.toString() },
        { id: BOT_ROLE, type: 0, allow: PERM_VIEW_CHANNEL.toString(), deny: "0" },
      ],
    });
    expect((allowedBack & PERM_VIEW_CHANNEL) !== BigInt(0)).toBe(true);
  });

  it("the member overwrite wins over the role overwrites", () => {
    const perms = botChannelPermissions({
      ...base,
      roles: [{ id: GUILD, permissions: "0" }, { id: BOT_ROLE, permissions: ALL_NEEDED }],
      overwrites: [
        { id: BOT_ROLE, type: 0, allow: "0", deny: PERM_CREATE_PUBLIC_THREADS.toString() },
        { id: BOT, type: 1, allow: PERM_CREATE_PUBLIC_THREADS.toString(), deny: "0" },
      ],
    });
    expect((perms & PERM_CREATE_PUBLIC_THREADS) !== BigInt(0)).toBe(true);
  });

  it("Administrator on any of the bot's roles grants everything, overwrites or not", () => {
    const perms = botChannelPermissions({
      ...base,
      roles: [{ id: GUILD, permissions: "0" }, { id: BOT_ROLE, permissions: "8" }],
      overwrites: [{ id: BOT_ROLE, type: 0, allow: "0", deny: ALL_NEEDED }],
    });
    expect((perms & INSPO_REQUIRED_PERMISSIONS) === INSPO_REQUIRED_PERMISSIONS).toBe(true);
  });

  it("a malformed bitfield grants nothing instead of throwing", () => {
    expect(
      botChannelPermissions({ ...base, roles: [{ id: GUILD, permissions: "not-a-number" }], overwrites: [] }),
    ).toBe(BigInt(0));
  });
});

describe("deriveInspoChannelStatus — the chip", () => {
  const feed = { channelId: "c1", enabled: true, blockedAt: null, blockedCode: null };
  const ok = { connected: true, access: "ok" as const, feed, channel: { id: "c1", name: "inspo", canPost: true }, platformLive: true };

  it("posting: connected, linked, switched on, the bot can post, Ripple's drops are on", () => {
    expect(deriveInspoChannelStatus(ok)).toBe("posting");
  });

  it("disconnected: no Discord connection, or the bot can no longer reach the server", () => {
    expect(deriveInspoChannelStatus({ ...ok, connected: false })).toBe("disconnected");
    expect(deriveInspoChannelStatus({ ...ok, access: "lost" })).toBe("disconnected");
  });

  it("missing_permission: the worker stopped the feed on a 403/404", () => {
    for (const blockedCode of [403, 404]) {
      expect(
        deriveInspoChannelStatus({ ...ok, feed: { ...feed, blockedAt: new Date(), blockedCode } }),
      ).toBe("missing_permission");
    }
  });

  it("disconnected: the worker stopped the feed on a 401 (or a block from before blockedCode existed)", () => {
    for (const blockedCode of [401, null]) {
      expect(
        deriveInspoChannelStatus({ ...ok, feed: { ...feed, blockedAt: new Date(), blockedCode } }),
      ).toBe("disconnected");
    }
  });

  it("missing_permission before the first drop: the saved channel cannot be posted to, or is no longer listed", () => {
    expect(deriveInspoChannelStatus({ ...ok, channel: { id: "c1", name: "inspo", canPost: false } })).toBe(
      "missing_permission",
    );
    expect(deriveInspoChannelStatus({ ...ok, channel: undefined })).toBe("missing_permission");
  });

  it("does not claim a permission problem it could not check", () => {
    expect(deriveInspoChannelStatus({ ...ok, channel: { id: "c1", name: "inspo", canPost: null } })).toBe("posting");
  });

  it("unknown, never posting, when Discord did not answer the listing", () => {
    expect(deriveInspoChannelStatus({ ...ok, access: "unknown", channel: undefined })).toBe("unknown");
    // A stop is in OUR database, so it still shows while Discord is away.
    expect(
      deriveInspoChannelStatus({ ...ok, access: "unknown", channel: undefined, feed: { ...feed, blockedAt: new Date(), blockedCode: 403 } }),
    ).toBe("missing_permission");
  });

  it("unknown, not off, when the listing failed and no channel is linked yet (never a silent empty picker)", () => {
    expect(deriveInspoChannelStatus({ ...ok, access: "unknown", feed: null, channel: undefined })).toBe("unknown");
    expect(
      deriveInspoChannelStatus({ ...ok, access: "unknown", feed: { ...feed, enabled: false }, channel: undefined }),
    ).toBe("unknown");
  });

  it("off: no channel linked yet, or the switch is off", () => {
    expect(deriveInspoChannelStatus({ ...ok, feed: null, channel: undefined })).toBe("off");
    expect(deriveInspoChannelStatus({ ...ok, feed: { ...feed, enabled: false } })).toBe("off");
  });

  it("off, not Missing permission, for a switched-off feed whose channel is in a previous server", () => {
    // Disconnect, then connect a different server: the off feed still names the old channel.
    expect(deriveInspoChannelStatus({ ...ok, feed: { ...feed, enabled: false }, channel: undefined })).toBe("off");
    expect(
      deriveInspoChannelStatus({ ...ok, feed: { ...feed, enabled: false, blockedAt: new Date(), blockedCode: 403 } }),
    ).toBe("off");
  });

  it("paused: everything is set, but Ripple's own drops are off, so nothing will post", () => {
    expect(deriveInspoChannelStatus({ ...ok, platformLive: false })).toBe("paused");
  });
});

describe("botGuildPermissions — what the install grants", () => {
  it("is @everyone plus the bot's roles, before any channel overwrite; Administrator is everything", () => {
    const roles = [{ id: GUILD, permissions: PERM_VIEW_CHANNEL.toString() }, { id: BOT_ROLE, permissions: "2048" }];
    expect(botGuildPermissions({ guildId: GUILD, botRoleIds: [BOT_ROLE], roles })).toBe(PERM_VIEW_CHANNEL | BigInt(2048));
    expect(
      (botGuildPermissions({ guildId: GUILD, botRoleIds: [BOT_ROLE], roles: [{ id: BOT_ROLE, permissions: "8" }] }) &
        INSPO_REQUIRED_PERMISSIONS) === INSPO_REQUIRED_PERMISSIONS,
    ).toBe(true);
  });
});

describe("inspoRecoveryFor — ONE fix per cause", () => {
  it("Reconnect for disconnected, and whenever the install itself lacks a drop permission", () => {
    expect(inspoRecoveryFor("disconnected", null)).toBe("reconnect");
    expect(inspoRecoveryFor("missing_permission", false)).toBe("reconnect");
  });

  it("Retry for every other Missing permission: a stop, or a channel overwrite fixed in Discord", () => {
    // The re-save re-reads the channel and lifts a stop, so it is also how the
    // leader checks an overwrite fix without reloading the page.
    expect(inspoRecoveryFor("missing_permission", true)).toBe("retry");
    expect(inspoRecoveryFor("missing_permission", null)).toBe("retry");
  });

  it("nothing for a healthy, switched-off or paused feed, or an unreadable listing (the card reloads that)", () => {
    for (const status of ["posting", "off", "paused", "unknown"] as const) {
      expect(inspoRecoveryFor(status, false)).toBeNull();
    }
  });
});
