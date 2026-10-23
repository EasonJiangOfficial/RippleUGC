/**
 * lib/discord/free-tier-access — who loses access to the Ripple Discord, and
 * the locked re-check before one removal. NO real Discord or DB calls.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const f = vi.hoisted(() => ({
  findMany: vi.fn(), tx: vi.fn(), lock: vi.fn(), findFirst: vi.fn(), identityLock: vi.fn(),
  member: vi.fn(), roles: vi.fn(), guild: vi.fn(), kick: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findMany: f.findMany }, $transaction: f.tx } }));
vi.mock("@/lib/discord/identity-lock", () => ({
  withDiscordIdentityLock: async (id: string, fn: () => Promise<unknown>) => { f.identityLock(id); return fn(); },
  withDiscordRequestDeadline: async (_ms: number, fn: () => Promise<unknown>) => fn(),
  discordIdentitySignal: () => undefined,
}));
vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  fetchGuildMember: f.member, fetchGuildRoles: f.roles, fetchGuild: f.guild, removeGuildMember: f.kick,
}));

import {
  losesDiscordAccess,
  isCreatorCustomer,
  loadDiscordAccessRevocations,
  removeIfStillFreeTier,
  revokeFreeTierMembers,
  DISCORD_ACCESS_USER_SELECT,
  type DiscordAccessUser,
} from "../free-tier-access";
import { discordFreeTierRevokeMode } from "../community-config";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const GUILD = "111111111111111111";
const D1 = "222222222222222222";
const STAFF = "333333333333333333";
const config = { botToken: "bot-tok", guildId: GUILD, staffRoleIds: [STAFF], creatorSupportCategoryId: null, creatorEditorChatCategoryId: null, botUserId: null };

/** A plain FREE creator: the one shape that loses access. */
function user(over: Record<string, unknown> = {}): DiscordAccessUser & { id: string; discordUserId: string } {
  return {
    id: "u1", discordUserId: D1, role: "CREATOR", isCreatorEnabled: false,
    adminRole: "USER", adminCapabilities: [], isCoachingAccount: false,
    plan: "FREE", creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, trialEndsAt: null,
    stripeSubscriptionId: null, trialDecisionMade: true, creatorTrialGrantedAt: null, scheduledPosts: [],
    teamMemberships: [], editorProfile: null,
    ...over,
  } as DiscordAccessUser & { id: string; discordUserId: string };
}

describe("losesDiscordAccess — one case per class", () => {
  it("a FREE creator loses access", () => {
    expect(losesDiscordAccess(user(), NOW)).toBe(true);
  });

  it("a dual-account BRAND creator on FREE loses access", () => {
    expect(losesDiscordAccess(user({ role: "BRAND", isCreatorEnabled: true }), NOW)).toBe(true);
  });

  it("a fresh signup who has not decided yet is FREE and loses access", () => {
    expect(losesDiscordAccess(user({ trialDecisionMade: false, creatorTrialOfferAt: new Date(NOW.getTime() - DAY) }), NOW)).toBe(true);
  });

  it("a LIVE rollout trial stored FREE keeps access", () => {
    expect(losesDiscordAccess(user({ trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 3 * DAY) }), NOW)).toBe(false);
  });

  it("an EXPIRED rollout trial stored MAX loses access", () => {
    expect(losesDiscordAccess(user({ plan: "MAX", trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 8 * DAY) }), NOW)).toBe(true);
  });

  it("an EXPIRED legacy trial stored MAX loses access", () => {
    expect(losesDiscordAccess(user({ plan: "MAX", trialDecisionMade: false, trialEndsAt: new Date(NOW.getTime() - DAY) }), NOW)).toBe(true);
  });

  it.each(["LITE", "PRO", "MAX"])("a decided %s user keeps access", (plan) => {
    expect(losesDiscordAccess(user({ plan }), NOW)).toBe(false);
  });

  it("an operator-granted MAX (admin-override) keeps access", () => {
    expect(losesDiscordAccess(user({ plan: "MAX", stripeSubscriptionId: "admin-override" }), NOW)).toBe(false);
  });

  it("a stored ADMIN plan keeps access", () => {
    expect(losesDiscordAccess(user({ plan: "ADMIN" }), NOW)).toBe(false);
  });

  it.each(["ADMIN", "REVIEWER"])("adminRole %s keeps access even on FREE", (adminRole) => {
    expect(losesDiscordAccess(user({ adminRole }), NOW)).toBe(false);
  });

  it("a scoped admin (adminRole USER plus capabilities) keeps access", () => {
    expect(losesDiscordAccess(user({ adminCapabilities: ["discord"] }), NOW)).toBe(false);
  });

  it("a coaching account keeps access", () => {
    expect(losesDiscordAccess(user({ isCoachingAccount: true }), NOW)).toBe(false);
  });

  it.each(["OWNER", "MANAGER", "EDITOR", "HEAD_EDITOR", "VA"])("a %s BrandTeamMember seat keeps access", (role) => {
    expect(losesDiscordAccess(user({ teamMemberships: [{ id: `seat-${role}` }] }), NOW)).toBe(false);
  });

  it.each(["PENDING", "APPROVED"])("a %s editor applicant keeps access", (status) => {
    expect(losesDiscordAccess(user({ editorProfile: { status } }), NOW)).toBe(false);
  });

  it("a REJECTED editor applicant on FREE loses access", () => {
    expect(losesDiscordAccess(user({ editorProfile: { status: "REJECTED" } }), NOW)).toBe(true);
  });

  it("a sub_ subscriber keeps access even while the stored plan reads FREE", () => {
    expect(losesDiscordAccess(user({ stripeSubscriptionId: "sub_123" }), NOW)).toBe(false);
  });

  it.each([
    // Brand owners and community leaders are both role BRAND.
    ["a brand or community-leader account", { role: "BRAND", isCreatorEnabled: false }],
    ["a VA account", { role: "VA" }],
  ])("%s that is not creator-capable keeps access", (_label, over) => {
    expect(losesDiscordAccess(user(over), NOW)).toBe(false);
  });

  it.each([
    ["adminRole", { adminRole: undefined }],
    ["adminCapabilities", { adminCapabilities: undefined }],
    ["isCoachingAccount", { isCoachingAccount: undefined }],
    ["teamMemberships", { teamMemberships: undefined }],
    ["editorProfile", { editorProfile: undefined }],
  ])("an unselected %s means unknown, which keeps", (_field, over) => {
    expect(losesDiscordAccess(user(over), NOW)).toBe(false);
  });

  it("no user (unlinked) keeps", () => {
    expect(losesDiscordAccess(null, NOW)).toBe(false);
  });
});

describe("isCreatorCustomer — does a seated editor ALSO hold the creator role?", () => {
  it("a creator on a LIVE trial is a creator customer", () => {
    expect(isCreatorCustomer(user({ trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 3 * DAY) }), NOW)).toBe(true);
  });

  it("a real `sub_` payer is a creator customer", () => {
    expect(isCreatorCustomer(user({ plan: "PRO", stripeSubscriptionId: "sub_123" }), NOW)).toBe(true);
  });

  it("an editor-only account on FREE is not", () => {
    expect(isCreatorCustomer(user(), NOW)).toBe(false);
  });

  it("an EXPIRED trial is not", () => {
    expect(isCreatorCustomer(user({ plan: "MAX", trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 8 * DAY) }), NOW)).toBe(false);
  });

  it("a BRAND account without the creator facet is not, and an unknown user is not", () => {
    expect(isCreatorCustomer(user({ role: "BRAND", isCreatorEnabled: false, plan: "PRO", stripeSubscriptionId: "sub_1" }), NOW)).toBe(false);
    expect(isCreatorCustomer(null, NOW)).toBe(false);
  });
});

describe("loadDiscordAccessRevocations — the batch read", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns discordUserId -> userId for losers only, from one query", async () => {
    f.findMany.mockResolvedValue([
      user({ id: "free", discordUserId: "d-free" }),
      user({ id: "pro", discordUserId: "d-pro", plan: "PRO" }),
      user({ id: "editor", discordUserId: "d-editor", teamMemberships: [{ id: "seat" }] }),
    ]);
    const out = await loadDiscordAccessRevocations(["d-free", "d-pro", "d-editor", "d-unlinked"], NOW);
    expect([...(out ?? [])]).toEqual([["d-free", "free"]]);
    expect(f.findMany).toHaveBeenCalledOnce();
    expect(f.findMany).toHaveBeenCalledWith({
      where: { discordUserId: { in: ["d-free", "d-pro", "d-editor", "d-unlinked"] } },
      select: DISCORD_ACCESS_USER_SELECT,
    });
  });

  it("selects ANY team seat, not only editor roles", () => {
    expect(DISCORD_ACCESS_USER_SELECT.teamMemberships).toEqual({ select: { id: true }, take: 1 });
  });

  it("a failed read is UNKNOWN (null): removes nobody, and the caller withholds instead", async () => {
    f.findMany.mockRejectedValue(new Error("db down"));
    expect(await loadDiscordAccessRevocations([D1], NOW)).toBeNull();
  });

  it("asks nothing for an empty listing", async () => {
    expect((await loadDiscordAccessRevocations([], NOW))?.size).toBe(0);
    expect(f.findMany).not.toHaveBeenCalled();
  });
});

describe("removeIfStillFreeTier — the locked re-check before one kick", () => {
  const saved: Record<string, string | undefined> = {};
  const ENV = ["DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID", "DISCORD_EDITOR_ROLE_ID", "DISCORD_STAFF_ROLE_IDS", "DISCORD_OWNER_USER_ID", "DISCORD_CREATOR_ROLE_ID"];
  const order: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    order.length = 0;
    for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
    process.env.DISCORD_BOT_TOKEN = "bot-tok";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    f.tx.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({ $queryRaw: f.lock, user: { findFirst: f.findFirst } }));
    f.lock.mockImplementation(async () => { order.push("lock"); return [{ id: "u1" }]; });
    f.findFirst.mockImplementation(async () => { order.push("read"); return user(); });
    f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: [] } });
    f.roles.mockResolvedValue({ ok: true, value: [] });
    f.guild.mockResolvedValue({ ok: true, value: { id: GUILD, owner_id: "999999999999999999" } });
    f.kick.mockResolvedValue({ ok: true, value: null });
  });
  afterEach(() => {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it("removes a member who still loses access, under their identity lock, after locking the User row", async () => {
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: true, value: { outcome: "removed", userId: "u1" } });
    expect(f.identityLock).toHaveBeenCalledWith(D1);
    expect(order).toEqual(["lock", "read"]);
    expect(f.kick).toHaveBeenCalledWith("bot-tok", GUILD, D1);
  });

  it("skips a user who became entitled between the listing and the lock", async () => {
    f.findFirst.mockResolvedValue(user({ plan: "PRO" }));
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: true, value: { outcome: "kept", userId: "u1" } });
    expect(f.kick).not.toHaveBeenCalled();
    expect(f.member).not.toHaveBeenCalled();
  });

  it("keeps when the locked row is not the row read (relinked mid-flight)", async () => {
    f.lock.mockResolvedValue([]);
    expect((await removeIfStillFreeTier(config, D1, NOW)).ok).toBe(true);
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("keeps an unlinked Discord id", async () => {
    f.findFirst.mockResolvedValue(null);
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: true, value: { outcome: "kept", userId: null } });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it.each([
    ["the guild owner", () => f.guild.mockResolvedValue({ ok: true, value: { id: GUILD, owner_id: D1 } })],
    ["DISCORD_OWNER_USER_ID", () => { process.env.DISCORD_OWNER_USER_ID = D1; }],
    ["a bot", () => f.member.mockResolvedValue({ ok: true, value: { user: { id: D1, bot: true }, roles: [] } })],
    ["a community staff role", () => f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: [STAFF] } })],
    ["a DISCORD_STAFF_ROLE_IDS role", () => { process.env.DISCORD_STAFF_ROLE_IDS = "444444444444444444 555555555555555555"; f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: ["555555555555555555"] } }); }],
    ["the editor role", () => { process.env.DISCORD_EDITOR_ROLE_ID = "666666666666666666"; f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: ["666666666666666666"] } }); }],
    ["an ADMINISTRATOR role", () => { f.roles.mockResolvedValue({ ok: true, value: [{ id: "777777777777777777", name: "Mod", position: 2, permissions: "8" }] }); f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: ["777777777777777777"] } }); }],
    ["a MANAGE_GUILD role", () => { f.roles.mockResolvedValue({ ok: true, value: [{ id: "888888888888888888", name: "Ops", position: 2, permissions: "32" }] }); f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: ["888888888888888888"] } }); }],
    ["a member whose roles Discord did not send", () => f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 } } })],
    ["a member Discord no longer has", () => f.member.mockResolvedValue({ ok: false, failure: { kind: "not_found", message: "gone" } })],
  ])("never removes %s", async (_label, arrange) => {
    arrange();
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: true, value: { outcome: "kept", userId: "u1" } });
    expect(f.kick).not.toHaveBeenCalled();
  });

  // A failed live read is UNKNOWN, not "kept": it comes back as a failure so the
  // sweep withholds the member (no room, no role) this tick and retries later
  // (sweep rule 3). Either way nobody is kicked.
  it.each([
    ["a member whose live guild roles read failed", () => f.roles.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "down" } })],
    ["a member whose live guild read failed", () => f.guild.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "down" } })],
  ])("never removes %s, and reports it as unknown so the sweep withholds them", async (_label, arrange) => {
    arrange();
    const result = await removeIfStillFreeTier(config, D1, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure.kind).toBe("unavailable");
    expect(f.kick).not.toHaveBeenCalled();
  });

  // Round 3: the plain-member rule (owner: "normal people and not plugs or other
  // higher tier roles") applies on the LIVE re-read too, not only at listing time.
  it("removes a member who holds only the creator role (DISCORD_CREATOR_ROLE_ID)", async () => {
    process.env.DISCORD_CREATOR_ROLE_ID = "123456789012345678";
    f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles: ["123456789012345678"] } });
    expect((await removeIfStillFreeTier(config, D1, NOW)).ok).toBe(true);
    expect(f.kick).toHaveBeenCalledOnce();
  });

  it.each([
    ["the creator role plus Plug (granted since the listing)", ["123456789012345678", "700000000000000001"]],
    ["any non-creator role only", ["700000000000000002"]],
  ])("keeps a member whose LIVE roles are %s", async (_label, roles) => {
    process.env.DISCORD_CREATOR_ROLE_ID = "123456789012345678";
    f.member.mockResolvedValue({ ok: true, value: { user: { id: D1 }, roles } });
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: true, value: { outcome: "kept", userId: "u1" } });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("dry-run reports would_remove and sends no DELETE", async () => {
    expect(await removeIfStillFreeTier(config, D1, NOW, { dryRun: true })).toEqual({ ok: true, value: { outcome: "would_remove", userId: "u1" } });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("acts only in DISCORD_COMMUNITY_GUILD_ID", async () => {
    expect(await removeIfStillFreeTier({ ...config, guildId: "999999999999999998" }, D1, NOW)).toEqual({ ok: true, value: { outcome: "kept", userId: null } });
    expect(f.identityLock).not.toHaveBeenCalled();
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("returns a 403 on the kick to the caller", async () => {
    const failure = { kind: "forbidden", message: "Missing Permissions" };
    f.kick.mockResolvedValue({ ok: false, failure });
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: false, failure });
  });

  // A 401/403 on a READ is the same bot token/permission problem as one on the
  // DELETE, so it must reach the caller as auth-blocked (and alert), not `unavailable`.
  it.each([
    ["member", "forbidden"], ["roles", "unauthorized"], ["guild", "forbidden"],
  ] as const)("returns a %s-read %s to the caller as-is and sends no DELETE", async (read, kind) => {
    const failure = { kind, message: kind };
    f[read].mockResolvedValue({ ok: false, failure });
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: false, failure });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("returns a 429 on the live member read and sends no DELETE", async () => {
    const failure = { kind: "rate_limited", retryAfterMs: 5000, global: false, message: "slow down" };
    f.member.mockResolvedValue({ ok: false, failure });
    expect(await removeIfStillFreeTier(config, D1, NOW)).toEqual({ ok: false, failure });
    expect(f.kick).not.toHaveBeenCalled();
  });

  it("a transaction failure is `unavailable`, never a removal", async () => {
    f.tx.mockRejectedValue(new Error("P2028"));
    const out = await removeIfStillFreeTier(config, D1, NOW);
    expect(out.ok).toBe(false);
    if (out.ok) throw new Error("unreachable");
    expect(out.failure.kind).toBe("unavailable");
    expect(f.kick).not.toHaveBeenCalled();
  });

  describe("revokeFreeTierMembers — authBlocked", () => {
    const full = { ...config, botUserId: "444444444444444444" };
    const members = [{ user: { id: D1 }, roles: [] }];
    beforeEach(() => {
      f.findMany.mockResolvedValue([user()]);
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });

    it.each(["forbidden", "unauthorized"] as const)("is %s when the kick answers it", async (kind) => {
      f.kick.mockResolvedValue({ ok: false, failure: { kind, message: kind } });
      const pass = await revokeFreeTierMembers(full as never, members as never, NOW, "enforce");
      expect(pass.authBlocked).toBe(kind);
      expect(pass.authBlockedCount).toBe(1);
      expect(pass.removed).toBe(0);
    });

    it("is set when the member READ answers 403, so the operator is alerted", async () => {
      f.member.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "Missing Access" } });
      const pass = await revokeFreeTierMembers(full as never, members as never, NOW, "enforce");
      expect(pass.authBlocked).toBe("forbidden");
      expect(f.kick).not.toHaveBeenCalled();
    });

    it("is NOT set when the kick is merely unavailable", async () => {
      f.kick.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "5xx" } });
      const pass = await revokeFreeTierMembers(full as never, members as never, NOW, "enforce");
      expect("authBlocked" in pass).toBe(false);
    });

    it("is NOT set when the removal succeeds", async () => {
      const pass = await revokeFreeTierMembers(full as never, members as never, NOW, "enforce");
      expect(pass.removed).toBe(1);
      expect("authBlocked" in pass).toBe(false);
    });
  });
});

describe("DISCORD_FREE_TIER_REVOKE — the kill switch", () => {
  const saved = process.env.DISCORD_FREE_TIER_REVOKE;
  afterEach(() => { if (saved === undefined) delete process.env.DISCORD_FREE_TIER_REVOKE; else process.env.DISCORD_FREE_TIER_REVOKE = saved; });

  it.each([
    [undefined, "enforce"], ["", "enforce"], ["on", "enforce"], ["yes", "enforce"],
    ["off", "off"], [" OFF ", "off"], ["dry-run", "dry-run"], ["Dry-Run", "dry-run"],
  ])("%j -> %s", (raw, mode) => {
    if (raw === undefined) delete process.env.DISCORD_FREE_TIER_REVOKE; else process.env.DISCORD_FREE_TIER_REVOKE = raw;
    expect(discordFreeTierRevokeMode()).toBe(mode);
  });
});
