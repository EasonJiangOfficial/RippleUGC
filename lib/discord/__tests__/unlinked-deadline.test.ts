/**
 * lib/discord/unlinked-deadline — the deadline, the member shape, the kill
 * switch, and the locked re-check before one unlinked removal.
 * NO real Discord or DB calls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const f = vi.hoisted(() => ({
  findUnique: vi.fn(), identityLock: vi.fn(), lockFails: { value: false },
  member: vi.fn(), roles: vi.fn(), guild: vi.fn(), kick: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: f.findUnique } } }));
vi.mock("@/lib/discord/identity-lock", () => ({
  withDiscordIdentityLock: async (id: string, fn: () => Promise<unknown>) => {
    f.identityLock(id);
    if (f.lockFails.value) throw new Error("lock_timeout");
    return fn();
  },
  withDiscordRequestDeadline: async (_ms: number, fn: () => Promise<unknown>) => fn(),
  discordIdentitySignal: () => undefined,
}));
vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  fetchGuildMember: f.member, fetchGuildRoles: f.roles, fetchGuild: f.guild, removeGuildMember: f.kick,
}));

import {
  DEFAULT_DISCORD_LINK_DEADLINE,
  UNLINKED_JOIN_GRACE_MS,
  discordLinkDeadline,
  isUnlinkedRemovalShape,
  unlinkedDeadlinePassed,
} from "../unlinked-deadline";
import { removeIfStillUnlinked, UNLINKED_AUDIT_LOG_REASON } from "../free-tier-access";
import { discordUnlinkedRevokeMode } from "../community-config";

const DEADLINE = new Date("2026-10-16T04:00:00.000Z");
const AFTER = new Date("2026-10-17T12:00:00.000Z");
const DAY = 86_400_000;
const GUILD = "111111111111111111";
const D1 = "222222222222222222";
const CREATOR = "444444444444444444";
const OTHER = "700000000000000009";
const config = { botToken: "bot-tok", guildId: GUILD, staffRoleIds: ["333333333333333333"], creatorSupportCategoryId: null, creatorEditorChatCategoryId: null, botUserId: null };
const ENV = ["DISCORD_LINK_DEADLINE", "DISCORD_UNLINKED_REVOKE", "DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID", "DISCORD_CREATOR_ROLE_ID", "DISCORD_OWNER_USER_ID"];
const saved: Record<string, string | undefined> = {};

const joinedAgo = (ms: number, at: Date = AFTER) => new Date(at.getTime() - ms).toISOString();
const plain = (roles: string[] = [], joined_at: string = joinedAgo(30 * DAY)) => ({ user: { id: D1 }, roles, joined_at });

beforeEach(() => {
  vi.clearAllMocks();
  f.lockFails.value = false;
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

describe("discordLinkDeadline", () => {
  it("defaults to the end of October 15, US Eastern", () => {
    expect(DEFAULT_DISCORD_LINK_DEADLINE).toBe("2026-10-16T04:00:00Z");
    expect(discordLinkDeadline()?.toISOString()).toBe(DEADLINE.toISOString());
    process.env.DISCORD_LINK_DEADLINE = "  ";
    expect(discordLinkDeadline()?.toISOString()).toBe(DEADLINE.toISOString());
  });

  it.each(["2026-10-20T04:00:00Z", "2026-10-20T00:00:00-04:00", "2026-10-20T04:00Z", "2026-10-20T04:00:00.000Z"])("reads %s", (raw) => {
    process.env.DISCORD_LINK_DEADLINE = raw;
    expect(discordLinkDeadline()?.toISOString()).toBe("2026-10-20T04:00:00.000Z");
  });

  it.each(["Oct 15", "2026-10-20", "2026-10-20T04:00:00", "2026-13-40T99:00:00Z", "tomorrow"])("a malformed %j is null", (raw) => {
    process.env.DISCORD_LINK_DEADLINE = raw;
    expect(discordLinkDeadline()).toBeNull();
  });

  // Well-formed but WRONG: Date rolls 2026-02-30 over to March 2, and year 0026
  // would be in the past, removing every unlinked member at once.
  it.each([
    "2026-02-30T04:00:00Z", "2026-04-31T04:00:00Z", "2026-10-16T24:00:00Z", "2026-10-16T04:60:00Z",
    "0026-10-16T04:00:00Z", "2025-10-16T04:00:00Z", "2026-10-16T04:00:00+25:00",
  ])("a well-formed but impossible %j is null", (raw) => {
    process.env.DISCORD_LINK_DEADLINE = raw;
    expect(discordLinkDeadline()).toBeNull();
  });

  it("still reads fractional seconds and a leap day", () => {
    process.env.DISCORD_LINK_DEADLINE = "2028-02-29T04:00:00.5Z";
    expect(discordLinkDeadline()?.toISOString()).toBe("2028-02-29T04:00:00.500Z");
  });

  it("passes at the deadline exactly, not 1ms before, and never on a null deadline", () => {
    expect(unlinkedDeadlinePassed(new Date(DEADLINE.getTime() - 1))).toBe(false);
    expect(unlinkedDeadlinePassed(DEADLINE)).toBe(true);
    expect(unlinkedDeadlinePassed(AFTER, null)).toBe(false);
  });
});

describe("isUnlinkedRemovalShape", () => {
  it.each([
    ["no roles, joined 30 days ago", plain(), true],
    ["only the creator role", plain([CREATOR]), true],
    ["joined exactly 24h ago", plain([], joinedAgo(UNLINKED_JOIN_GRACE_MS)), true],
    ["joined 1 minute inside the grace", plain([], joinedAgo(UNLINKED_JOIN_GRACE_MS - 60_000)), false],
    ["the creator role plus another", plain([CREATOR, OTHER]), false],
    ["another role only", plain([OTHER]), false],
    ["no joined_at", { user: { id: D1 }, roles: [] }, false],
    ["an unreadable joined_at", plain([], "soon"), false],
    ["roles Discord did not send", { user: { id: D1 }, joined_at: joinedAgo(30 * DAY) }, false],
    ["a bot", { user: { id: D1, bot: true }, roles: [], joined_at: joinedAgo(30 * DAY) }, false],
    ["no user id", { user: {}, roles: [], joined_at: joinedAgo(30 * DAY) }, false],
  ])("%s -> %s", (_label, m, expected) => {
    expect(isUnlinkedRemovalShape(m as never, CREATOR, AFTER)).toBe(expected);
  });

  it("with no creator role configured, a member holding a role is never plain", () => {
    expect(isUnlinkedRemovalShape(plain([CREATOR]) as never, null, AFTER)).toBe(false);
    expect(isUnlinkedRemovalShape(plain() as never, null, AFTER)).toBe(true);
  });
});

describe("DISCORD_UNLINKED_REVOKE — the kill switch", () => {
  it.each([
    [undefined, "enforce"], ["", "enforce"], ["on", "enforce"],
    ["off", "off"], [" OFF ", "off"], ["dry-run", "dry-run"], ["Dry-Run", "dry-run"],
  ])("%j -> %s", (raw, mode) => {
    if (raw !== undefined) process.env.DISCORD_UNLINKED_REVOKE = raw;
    expect(discordUnlinkedRevokeMode()).toBe(mode);
  });

  it("is independent of DISCORD_FREE_TIER_REVOKE", () => {
    const savedFree = process.env.DISCORD_FREE_TIER_REVOKE;
    process.env.DISCORD_FREE_TIER_REVOKE = "off";
    try { expect(discordUnlinkedRevokeMode()).toBe("enforce"); } finally {
      if (savedFree === undefined) delete process.env.DISCORD_FREE_TIER_REVOKE; else process.env.DISCORD_FREE_TIER_REVOKE = savedFree;
    }
  });
});

describe("removeIfStillUnlinked — the locked re-check before one kick", () => {
  beforeEach(() => {
    process.env.DISCORD_BOT_TOKEN = "bot-tok";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    process.env.DISCORD_CREATOR_ROLE_ID = CREATOR;
    f.findUnique.mockResolvedValue(null);
    f.member.mockResolvedValue({ ok: true, value: plain([CREATOR]) });
    f.roles.mockResolvedValue({ ok: true, value: [] });
    f.guild.mockResolvedValue({ ok: true, value: { id: GUILD, owner_id: "999999999999999999" } });
    f.kick.mockResolvedValue({ ok: true, value: null });
  });

  it("removes a still-unlinked plain member under their identity lock, with the audit-log reason", async () => {
    expect(await removeIfStillUnlinked(config, D1, AFTER)).toEqual({ ok: true, value: { outcome: "removed", userId: null } });
    expect(f.identityLock).toHaveBeenCalledWith(D1);
    expect(f.findUnique).toHaveBeenCalledWith({ where: { discordUserId: D1 }, select: { id: true } });
    expect(f.kick).toHaveBeenCalledWith("bot-tok", GUILD, D1, UNLINKED_AUDIT_LOG_REASON);
  });

  it("keeps a member who linked before the lock, without reading Discord", async () => {
    f.findUnique.mockResolvedValue({ id: "u1" });
    expect(await removeIfStillUnlinked(config, D1, AFTER)).toEqual({ ok: true, value: { outcome: "kept", userId: "u1" } });
    expect(f.member).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("does nothing before the deadline, not even the lock", async () => {
    expect(await removeIfStillUnlinked(config, D1, new Date(DEADLINE.getTime() - 1))).toEqual({ ok: true, value: { outcome: "kept", userId: null } });
    expect(f.identityLock).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("acts only in DISCORD_COMMUNITY_GUILD_ID", async () => {
    expect((await removeIfStillUnlinked({ ...config, guildId: "999999999999999998" }, D1, AFTER)).ok).toBe(true);
    expect(f.identityLock).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
  });

  it.each([
    ["the guild owner", () => f.guild.mockResolvedValue({ ok: true, value: { id: GUILD, owner_id: D1 } })],
    ["DISCORD_OWNER_USER_ID", () => { process.env.DISCORD_OWNER_USER_ID = D1; }],
    ["a member who got another role", () => f.member.mockResolvedValue({ ok: true, value: plain([CREATOR, OTHER]) })],
    ["a member who rejoined inside the grace", () => f.member.mockResolvedValue({ ok: true, value: plain([], joinedAgo(DAY - 60_000)) })],
    ["a creator role with ADMINISTRATOR", () => f.roles.mockResolvedValue({ ok: true, value: [{ id: CREATOR, name: "UGC Creator", position: 1, permissions: "8" }] })],
    ["a member Discord no longer has", () => f.member.mockResolvedValue({ ok: false, failure: { kind: "not_found", message: "gone" } })],
  ])("never removes %s", async (_label, arrange) => {
    arrange();
    expect(await removeIfStillUnlinked(config, D1, AFTER)).toEqual({ ok: true, value: { outcome: "kept", userId: null } });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("a failed live read is `unavailable` (the caller withholds), never a removal", async () => {
    f.roles.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "down" } });
    const out = await removeIfStillUnlinked(config, D1, AFTER);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("returns a 429 on the live read and sends no DELETE", async () => {
    const failure = { kind: "rate_limited", retryAfterMs: 5000, global: false, message: "slow down" };
    f.member.mockResolvedValue({ ok: false, failure });
    expect(await removeIfStillUnlinked(config, D1, AFTER)).toEqual({ ok: false, failure });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("returns a 403 on the kick to the caller", async () => {
    const failure = { kind: "forbidden", message: "Missing Permissions" };
    f.kick.mockResolvedValue({ ok: false, failure });
    expect(await removeIfStillUnlinked(config, D1, AFTER)).toEqual({ ok: false, failure });
  });

  it("a lock failure is `unavailable`, never a removal", async () => {
    f.lockFails.value = true;
    const out = await removeIfStillUnlinked(config, D1, AFTER);
    expect(out.ok).toBe(false);
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("dry-run reports would_remove and sends no DELETE", async () => {
    expect(await removeIfStillUnlinked(config, D1, AFTER, { dryRun: true })).toEqual({ ok: true, value: { outcome: "would_remove", userId: null } });
    expect(f.kick).not.toHaveBeenCalled();
  });
});
