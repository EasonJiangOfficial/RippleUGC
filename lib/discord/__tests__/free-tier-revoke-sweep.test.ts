/**
 * The provisioning sweep removes free-tier / expired-trial members from the
 * community guild. Scenarios run the REAL sweep against an in-memory Prisma
 * and a fake Discord REST layer. NO real Discord or DB calls: global fetch is
 * stubbed to throw, so a REST call this file forgot to fake fails loudly.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

interface Row {
  id: string; guildId: string; discordUserId: string; userId: string | null;
  supportChannelId: string | null; editingChannelId: string | null; provisionedAt: Date | null;
  failedAttempts: number; lastError: string | null; lastSeenAt: Date; leftAt: Date | null;
}
type User = Record<string, unknown> & { id: string; discordUserId: string };

const store = vi.hoisted(() => ({ rows: [] as Row[], users: [] as User[], seq: 0, channelSeq: 0 }));

const { prismaMock, restMock, txUserRead } = vi.hoisted(() => {
  const txUserRead = vi.fn(async ({ where }: { where: { discordUserId: string } }) =>
    store.users.find((u) => u.discordUserId === where.discordUserId) ?? null);
  const queryRaw = vi.fn(async (_sql: TemplateStringsArray, discordUserId: string) =>
    store.users.filter((u) => u.discordUserId === discordUserId).map((u) => ({ id: u.id })));
  const prismaMock = {
    discordMemberProvision: {
      upsert: vi.fn(async ({ where, create, update }: { where: { guildId_discordUserId: { guildId: string; discordUserId: string } }; create: object; update: object }) => {
        const w = where.guildId_discordUserId;
        const found = store.rows.find((r) => r.guildId === w.guildId && r.discordUserId === w.discordUserId);
        if (found) { Object.assign(found, update); return { ...found }; }
        const row: Row = { id: `row-${++store.seq}`, guildId: w.guildId, discordUserId: w.discordUserId, userId: null, supportChannelId: null,
          editingChannelId: null, provisionedAt: null, failedAttempts: 0, lastError: null, lastSeenAt: new Date(0), leftAt: null, ...create };
        store.rows.push(row);
        return { ...row };
      }),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = store.rows.find((r) => r.id === where.id);
        if (!row) throw new Error("row not found");
        Object.assign(row, data);
        return { ...row };
      }),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => store.rows.find((r) => r.id === where.id) ?? null),
      count: vi.fn(async () => store.rows.filter((r) => r.provisionedAt).length),
      findMany: vi.fn(async ({ where, skip, take }: { where: { guildId: string; provisionedAt?: unknown }; skip?: number; take?: number }) => {
        const rows = store.rows.filter((r) => r.guildId === where.guildId);
        if (where.provisionedAt) return rows.filter((r) => r.provisionedAt).slice(skip ?? 0).slice(0, take);
        return rows.filter((r) => r.leftAt === null).map((r) => ({ id: r.id, discordUserId: r.discordUserId }));
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { id: { in: string[] } }; data: object }) => {
        const hit = store.rows.filter((r) => where.id.in.includes(r.id));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      }),
    },
    user: {
      findMany: vi.fn(async ({ where }: { where: { discordUserId: { in: string[] } } }) =>
        store.users.filter((u) => where.discordUserId.in.includes(u.discordUserId))),
      findUnique: vi.fn(async ({ where }: { where: { discordUserId: string } }) =>
        store.users.find((u) => u.discordUserId === where.discordUserId) ?? null),
    },
    brandTeamMember: {
      findMany: vi.fn(async () => store.users
        .filter((u) => (u.teamMemberships as { role: string }[]).some((m) => m.role === "EDITOR" || m.role === "HEAD_EDITOR"))
        .map((u) => ({ user: { id: u.id, discordUserId: u.discordUserId } }))),
    },
    editorProfile: { findFirst: vi.fn(async () => null) },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn({ $queryRaw: queryRaw, user: { findFirst: txUserRead } })),
  };
  return {
    prismaMock,
    txUserRead,
    restMock: {
      listGuildMembers: vi.fn(), listGuildChannels: vi.fn(), fetchChannel: vi.fn(), updateChannelPurpose: vi.fn(),
      createGuildChannel: vi.fn(), postChannelMessage: vi.fn(), addGuildMemberRole: vi.fn(), removeGuildMemberRole: vi.fn(),
      replaceChannelOverwrites: vi.fn(), deleteChannel: vi.fn(), fetchGuild: vi.fn(), fetchGuildRoles: vi.fn(),
      fetchGuildMember: vi.fn(), removeGuildMember: vi.fn(),
    },
  };
});

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../rest", async (importOriginal) => ({ ...(await importOriginal<typeof import("../rest")>()), ...restMock }));
const cronLock = vi.hoisted(() => ({ deadline: 0 }));
vi.mock("@/lib/cron-lock", () => ({
  getRetryDeadline: vi.fn(async () => cronLock.deadline),
  setRetryDeadline: vi.fn(async (_name: string, untilMs: number) => { cronLock.deadline = untilMs; }),
}));
vi.mock("@/lib/discord/identity-lock", () => ({
  withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(),
  withDiscordRequestDeadline: async (_ms: number, fn: () => Promise<unknown>) => fn(),
  discordIdentitySignal: () => undefined,
}));
vi.mock("@/lib/discord/create-owned-channel", () => ({ createOwnedChannel: async (config: { botToken: string; guildId: string }, _id: string, rowId: string, field: string, _editor: boolean, payload: unknown) => {
  const rest = await import("@/lib/discord/rest"); const { prisma } = await import("@/lib/prisma");
  const result = await rest.createGuildChannel(config.botToken, config.guildId, payload as never);
  if (result.ok) await prisma.discordMemberProvision.update({ where: { id: rowId }, data: { [field]: result.value.id } });
  return result;
} }));

import { runDiscordMemberProvisioning } from "../provisioning";
import { MAX_REVOCATIONS_PER_TICK, UNLINKED_AUDIT_LOG_REASON, resetFreeTierRevokeMemory } from "../free-tier-access";
import { setRetryDeadline } from "@/lib/cron-lock";

const NOW = new Date("2026-10-11T12:00:00.000Z");
const DAY = 86_400_000;
const GUILD = "111111111111111111";
const STAFF = "333333333333333333";
const CREATOR_ROLE = "444444444444444444";
const EDITOR_ROLE = "555555555555555555";
const OWNER = "100000000000000001";
const ENV: Record<string, string | undefined> = {
  DISCORD_BOT_TOKEN: "bot-tok", DISCORD_COMMUNITY_GUILD_ID: GUILD, DISCORD_COMMUNITY_STAFF_ROLE_IDS: STAFF,
  DISCORD_COMMUNITY_MEMBER_CATEGORY_ID: "888888888888888888", DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID: "999999999999999999",
  DISCORD_CREATOR_ROLE_ID: CREATOR_ROLE, DISCORD_EDITOR_ROLE_ID: EDITOR_ROLE, DISCORD_FREE_TIER_REVOKE: undefined,
  DISCORD_EDITOR_CATEGORY_ID: undefined, DISCORD_STAFF_ROLE_IDS: undefined, DISCORD_OWNER_USER_ID: undefined,
  DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2: undefined, DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2: undefined,
  DISCORD_UNLINKED_REVOKE: undefined, DISCORD_LINK_DEADLINE: undefined,
};
const saved: Record<string, string | undefined> = {};
let listed: { user: { id: string; username: string; bot?: boolean }; roles: string[]; joined_at?: string }[] = [];

const id = (n: number) => String(BigInt("200000000000000000") + BigInt(n));
function member(discordUserId: string, roles: string[] = [], bot = false) {
  return { user: { id: discordUserId, username: "Alex", ...(bot ? { bot: true } : {}) }, roles };
}
/** A plain FREE creator — loses access. `over` turns it into any other class. */
function linked(discordUserId: string, over: Record<string, unknown> = {}): User {
  return {
    id: `user-${discordUserId}`, discordUserId, email: `${discordUserId}@example.invalid`, name: "Secret Name",
    role: "CREATOR", isCreatorEnabled: false, adminRole: "USER", adminCapabilities: [], isCoachingAccount: false,
    plan: "FREE", creatorTrialAcceptedAt: null, creatorTrialCompletedAt: null, trialEndsAt: null, stripeSubscriptionId: null,
    stripePriceId: null, planExpiresAt: null, trialDecisionMade: true, creatorTrialGrantedAt: null, scheduledPosts: [],
    teamMemberships: [], editorProfile: null, ...over,
  };
}
const PAID = { plan: "PRO", stripeSubscriptionId: "sub_paid" };
const rowOf = (discordUserId: string) => store.rows.find((r) => r.discordUserId === discordUserId);
const kicked = () => restMock.removeGuildMember.mock.calls.map((c) => c[2]);

beforeEach(() => {
  vi.clearAllMocks();
  resetFreeTierRevokeMemory();
  store.rows = []; store.users = []; store.seq = 0; store.channelSeq = 0; cronLock.deadline = 0; listed = [];
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network in tests"); }));
  restMock.listGuildMembers.mockImplementation(async () => ({ ok: true, value: listed }));
  restMock.listGuildChannels.mockResolvedValue({ ok: true, value: [] });
  restMock.fetchChannel.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "not visible" } });
  restMock.createGuildChannel.mockImplementation(async () => ({ ok: true, value: { id: `chan-${++store.channelSeq}` } }));
  restMock.postChannelMessage.mockResolvedValue({ ok: true, value: { id: "m1" } });
  restMock.addGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.removeGuildMemberRole.mockResolvedValue({ ok: true, value: null });
  restMock.replaceChannelOverwrites.mockResolvedValue({ ok: true, value: null });
  restMock.deleteChannel.mockResolvedValue({ ok: true, value: true });
  restMock.fetchGuild.mockResolvedValue({ ok: true, value: { id: GUILD, owner_id: OWNER } });
  restMock.fetchGuildRoles.mockResolvedValue({ ok: true, value: [] });
  restMock.fetchGuildMember.mockImplementation(async (_t: string, _g: string, discordUserId: string) => {
    const m = listed.find((x) => x.user.id === discordUserId);
    return m ? { ok: true, value: m } : { ok: false, failure: { kind: "not_found", message: "gone" } };
  });
  restMock.removeGuildMember.mockResolvedValue({ ok: true, value: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe("the sweep removes linked free-tier members, and only them", () => {
  it("removes FREE and expired-trial creators; keeps paid, live trial, team seat, unlinked", async () => {
    const [free, expired, paid, trial, seat, unlinked] = [1, 2, 3, 4, 5, 6].map(id);
    listed = [free, expired, paid, trial, seat, unlinked].map((d) => member(d));
    store.users = [
      linked(free),
      linked(expired, { plan: "MAX", trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 8 * DAY) }),
      linked(paid, PAID),
      linked(trial, { trialDecisionMade: false, creatorTrialAcceptedAt: new Date(NOW.getTime() - 3 * DAY) }),
      linked(seat, { teamMemberships: [{ id: "seat", role: "VA" }] }),
    ];

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([free, expired]);
    expect(restMock.removeGuildMember).toHaveBeenCalledWith("bot-tok", GUILD, free);
    expect(summary.membersRemoved).toBe(2);
    for (const keep of [paid, trial, seat, unlinked]) expect(rowOf(keep)?.supportChannelId).toBeTruthy();
  });

  it("gives a removed member NO channel and NO creator role on that tick", async () => {
    const [free, paid] = [1, 2].map(id);
    listed = [member(free), member(paid)];
    store.users = [linked(free), linked(paid, PAID)];

    await runDiscordMemberProvisioning(NOW);

    expect(rowOf(free)).toBeUndefined();
    expect(restMock.addGuildMemberRole.mock.calls.map((c) => c[2])).toEqual([paid]);
    expect(restMock.createGuildChannel).toHaveBeenCalledTimes(1);
  });

  it("keeps a removed member's existing channels (leave policy)", async () => {
    const free = id(1);
    listed = [member(free, [CREATOR_ROLE])];
    store.users = [linked(free)];
    store.rows = [{ id: "row-old", guildId: GUILD, discordUserId: free, userId: null, supportChannelId: "support-old", editingChannelId: "editing-old",
      provisionedAt: new Date(0), failedAttempts: 0, lastError: null, lastSeenAt: new Date(0), leftAt: null }];

    await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([free]);
    expect(rowOf(free)).toMatchObject({ supportChannelId: "support-old", editingChannelId: "editing-old", leftAt: null });
    expect(restMock.deleteChannel).not.toHaveBeenCalled();
  });

  it("logs discordUserId and userId, never email or name", async () => {
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await runDiscordMemberProvisioning(NOW);

    const lines = log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("removed member"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(free);
    expect(lines[0]).toContain(`user-${free}`);
    expect(lines[0]).not.toContain("@example.invalid");
    expect(lines[0]).not.toContain("Secret Name");
  });

  it("re-checks under the lock and skips a user who became entitled", async () => {
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];
    txUserRead.mockResolvedValueOnce(linked(free, PAID));

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
    expect(rowOf(free)?.supportChannelId).toBeTruthy();
  });
});

describe("only PLAIN members lose access (owner: \"not plugs or other higher tier roles\")", () => {
  const [PLUG, COACHING, BRAND] = ["700000000000000011", "700000000000000012", "700000000000000013"];
  it("keeps a linked FREE member with UGC Creator + Plug, Coaching, or Brand; removes UGC Creator only and no roles", async () => {
    const [creatorPlug, coaching, brand, creatorOnly, bare] = [1, 2, 3, 4, 5].map(id);
    listed = [member(creatorPlug, [CREATOR_ROLE, PLUG]), member(coaching, [COACHING]), member(brand, [BRAND]),
      member(creatorOnly, [CREATOR_ROLE]), member(bare)];
    store.users = [creatorPlug, coaching, brand, creatorOnly, bare].map((d) => linked(d));

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([creatorOnly, bare]);
    expect(summary.membersRemoved).toBe(2);
    // Gated at LISTING time: the role holders never cost an attempt or a live read.
    const liveReads = restMock.fetchGuildMember.mock.calls.map((c) => c[2]);
    for (const keep of [creatorPlug, coaching, brand]) {
      expect(liveReads).not.toContain(keep);
      expect(rowOf(keep)?.supportChannelId).toBeTruthy();
    }
  });

  it("re-checks the roles LIVE: a Plug role granted after the listing keeps", async () => {
    const free = id(1);
    listed = [member(free, [CREATOR_ROLE])];
    store.users = [linked(free)];
    restMock.fetchGuildMember.mockResolvedValue({ ok: true, value: member(free, [CREATOR_ROLE, PLUG]) });

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
  });
});

describe("dry-run", () => {
  it("rotates: successive dry-run ticks cover every candidate", async () => {
    process.env.DISCORD_FREE_TIER_REVOKE = "dry-run";
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK + 3 }, (_, i) => id(i + 1));
    listed = free.map((d) => member(d));
    store.users = free.map((d) => linked(d));
    vi.spyOn(console, "log").mockImplementation(() => {});
    const tried = () => restMock.fetchGuildMember.mock.calls.map((c) => c[2] as string);

    await runDiscordMemberProvisioning(NOW);
    const first = tried();
    expect(first).toHaveLength(MAX_REVOCATIONS_PER_TICK);
    restMock.fetchGuildMember.mockClear();
    await runDiscordMemberProvisioning(NOW);
    const second = tried();

    expect(new Set([...first, ...second])).toEqual(new Set(free));
    expect(second.slice(0, 3)).toEqual(free.slice(MAX_REVOCATIONS_PER_TICK));
    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
  });
});

describe("unknown means keep", () => {
  it("removes nobody on a PARTIAL listing", async () => {
    const free = id(1);
    const page = Array.from({ length: 1000 }, (_, i) => member(id(i + 1)));
    store.users = [linked(free)];
    restMock.listGuildMembers
      .mockResolvedValueOnce({ ok: true, value: page })
      .mockResolvedValueOnce({ ok: false, failure: { kind: "unavailable", message: "5xx" } });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(restMock.fetchGuild).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
  });

  it("never removes an unlinked member", async () => {
    listed = [member(id(1)), member(id(2))];
    const summary = await runDiscordMemberProvisioning(NOW);
    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
    expect(store.rows.every((r) => r.supportChannelId)).toBe(true);
  });

  it("protects the owner, staff role, editor role, ADMINISTRATOR, MANAGE_GUILD and bots; provisions them as today", async () => {
    const [plain, staff, editor, admin, manager, bot] = [1, 2, 3, 4, 5, 6].map(id);
    const ADMIN_ROLE = "700000000000000001";
    const MANAGE_ROLE = "700000000000000002";
    listed = [member(plain), member(OWNER), member(staff, [STAFF]), member(editor, [EDITOR_ROLE]), member(admin, [ADMIN_ROLE]),
      member(manager, [MANAGE_ROLE]), member(bot, [], true)];
    store.users = [plain, OWNER, staff, editor, admin, manager, bot].map((d) => linked(d));
    restMock.fetchGuildRoles.mockResolvedValue({ ok: true, value: [
      { id: ADMIN_ROLE, name: "Mod", position: 3, permissions: "8" },
      { id: MANAGE_ROLE, name: "Ops", position: 2, permissions: "32" },
    ] });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([plain]);
    expect(summary.membersRemoved).toBe(1);
    for (const keep of [OWNER, staff, editor, admin, manager]) expect(rowOf(keep)?.supportChannelId).toBeTruthy();
    expect(rowOf(bot)).toBeUndefined();
  });

  it("a failed free-tier lookup withholds every LINKED member this tick; unlinked members are provisioned", async () => {
    const [free, paid, unlinked] = [1, 2, 3].map(id);
    listed = [member(free), member(paid), member(unlinked)];
    store.users = [linked(free), linked(paid, PAID)];
    // Only the access lookup (it selects `role`) fails; the id-only fallback read works.
    prismaMock.user.findMany.mockImplementationOnce(async () => { throw new Error("db down"); });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
    expect(rowOf(free)).toBeUndefined();
    expect(rowOf(paid)).toBeUndefined();
    expect(rowOf(unlinked)?.supportChannelId).toBeTruthy();
    expect(restMock.addGuildMemberRole.mock.calls.map((c) => c[2])).toEqual([unlinked]);
    expect(warn.mock.calls.some((c) => String(c[0]).includes("withholding 2 linked member(s)"))).toBe(true);
  });

  it("removes nobody when the guild's roles or owner cannot be read", async () => {
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];
    restMock.fetchGuild.mockResolvedValue({ ok: false, failure: { kind: "unavailable", message: "5xx" } });

    await runDiscordMemberProvisioning(NOW);

    // Protection is unknown, so a linked free member may be in the remove set:
    // no room, no creator role (sweep rule 3). They are not removed either.
    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(rowOf(free)).toBeUndefined();
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("a failed live member read is unknown: not removed, and gets no room or role this tick", async () => {
    const [free, paid] = [1, 2].map(id);
    listed = [member(free), member(paid)];
    store.users = [linked(free), linked(paid, PAID)];
    restMock.fetchGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === free ? { ok: false, failure: { kind: "unavailable", message: "5xx" } } : { ok: true, value: listed.find((x) => x.user.id === d) });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(rowOf(free)).toBeUndefined();
    expect(restMock.addGuildMemberRole.mock.calls.map((c) => c[2])).toEqual([paid]);
  });

  it("a member who left between the listing and the kick (404) is kept, not an error", async () => {
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];
    restMock.fetchGuildMember.mockResolvedValue({ ok: false, failure: { kind: "not_found", message: "gone" } });

    await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
  });
});

describe("bounded, and a failure never takes provisioning down with it", () => {
  it(`removes at most ${MAX_REVOCATIONS_PER_TICK} per tick and gives the rest no rooms`, async () => {
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK + 2 }, (_, i) => id(i + 1));
    listed = free.map((d) => member(d));
    store.users = free.map((d) => linked(d));

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(MAX_REVOCATIONS_PER_TICK).toBe(10);
    expect(restMock.removeGuildMember).toHaveBeenCalledTimes(10);
    expect(summary.membersRemoved).toBe(10);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("a 403 on removal skips that member only; other members are still provisioned", async () => {
    const [a, b, paid] = [1, 2, 3].map(id);
    listed = [member(a), member(b), member(paid)];
    store.users = [linked(a), linked(b), linked(paid, PAID)];
    restMock.removeGuildMember.mockResolvedValue({ ok: false, failure: { kind: "forbidden", message: "Missing Permissions" } });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([a, b]);
    expect(error.mock.calls.filter((c) => String(c[0]).includes("Kick Members"))).toHaveLength(2);
    expect(rowOf(paid)?.supportChannelId).toBeTruthy();
    expect(rowOf(a)).toBeUndefined();
    expect(rowOf(b)).toBeUndefined();
    expect(summary.membersRemoved).toBe(0);
    expect(summary.stoppedReason).toBeUndefined();
    expect(summary.freeTierRevokeBlocked).toBe("forbidden");
    expect(summary.freeTierRevokeBlockedCount).toBe(2);
  });

  it("one un-kickable member does not starve the members behind it, on any tick", async () => {
    const [stuck, b, c] = [1, 2, 3].map(id);
    listed = [member(stuck), member(b), member(c)];
    store.users = [linked(stuck), linked(b), linked(c)];
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === stuck ? { ok: false, failure: { kind: "forbidden", message: "Missing Permissions" } } : { ok: true, value: null });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const first = await runDiscordMemberProvisioning(NOW);

    expect(kicked()).toEqual([stuck, b, c]);
    expect(first.membersRemoved).toBe(2);
    expect(first.freeTierRevokeBlocked).toBe("forbidden");
    expect(rowOf(stuck)).toBeUndefined();

    // Next tick the stuck member goes to the back of the queue.
    restMock.removeGuildMember.mockClear();
    const d = id(4);
    listed = [member(stuck), member(d)];
    store.users.push(linked(d));
    await runDiscordMemberProvisioning(NOW);
    expect(kicked()).toEqual([d, stuck]);
  });

  it("members behind many un-kickable ones are reached the next tick", async () => {
    const stuck = Array.from({ length: MAX_REVOCATIONS_PER_TICK }, (_, i) => id(i + 1));
    const last = id(50);
    listed = [...stuck, last].map((d) => member(d));
    store.users = [...stuck, last].map((d) => linked(d));
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === last ? { ok: true, value: null } : { ok: false, failure: { kind: "forbidden", message: "Missing Permissions" } });
    vi.spyOn(console, "error").mockImplementation(() => {});

    await runDiscordMemberProvisioning(NOW);
    expect(kicked()).not.toContain(last);

    await runDiscordMemberProvisioning(NOW);
    expect(kicked()).toContain(last);
  });

  it("members behind many ALWAYS-unavailable ones are reached within two ticks (any failure rotates)", async () => {
    const flaky = Array.from({ length: MAX_REVOCATIONS_PER_TICK }, (_, i) => id(i + 1));
    const last = id(60);
    listed = [...flaky, last].map((d) => member(d));
    store.users = [...flaky, last].map((d) => linked(d));
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === last ? { ok: true, value: null } : { ok: false, failure: { kind: "unavailable", message: "5xx" } });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await runDiscordMemberProvisioning(NOW);
    expect(kicked()).not.toContain(last);

    await runDiscordMemberProvisioning(NOW);
    expect(kicked()).toContain(last);
  });

  it("a 401 on removal sets freeTierRevokeBlocked to unauthorized, still without stoppedReason", async () => {
    const [a, paid] = [1, 2].map(id);
    listed = [member(a), member(paid)];
    store.users = [linked(a), linked(paid, PAID)];
    restMock.removeGuildMember.mockResolvedValue({ ok: false, failure: { kind: "unauthorized", message: "401" } });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.freeTierRevokeBlocked).toBe("unauthorized");
    expect(summary.stoppedReason).toBeUndefined();
    expect(rowOf(paid)?.supportChannelId).toBeTruthy();
  });

  it("an unavailable removal is NOT a blocked kick, and a clean removal leaves the field unset", async () => {
    const [a, b] = [1, 2].map(id);
    listed = [member(a), member(b)];
    store.users = [linked(a), linked(b)];
    restMock.removeGuildMember.mockResolvedValueOnce({ ok: false, failure: { kind: "unavailable", message: "5xx" } });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(summary.membersRemoved).toBe(1);
    expect(summary.freeTierRevokeBlocked).toBeUndefined();
    expect("freeTierRevokeBlocked" in summary).toBe(false);
  });

  it("a 429 on removal persists the deadline and ends the tick", async () => {
    const [free, paid] = [1, 2].map(id);
    listed = [member(free), member(paid)];
    store.users = [linked(free), linked(paid, PAID)];
    restMock.removeGuildMember.mockResolvedValue({ ok: false, failure: { kind: "rate_limited", retryAfterMs: 7000, global: false, message: "slow" } });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(setRetryDeadline).toHaveBeenCalledWith("discord-member-provision", NOW.getTime() + 7000);
    expect(summary.stoppedReason).toMatch(/rate limited by Discord while removing free-tier members/);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.replaceChannelOverwrites).not.toHaveBeenCalled();
    expect((await runDiscordMemberProvisioning(NOW)).stoppedReason).toMatch(/^waiting out a Discord rate limit/);
  });

  it("a 429 on the guild read also ends the tick", async () => {
    listed = [member(id(1))];
    store.users = [linked(id(1))];
    restMock.fetchGuildRoles.mockResolvedValue({ ok: false, failure: { kind: "rate_limited", retryAfterMs: 3000, global: true, message: "slow" } });

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(setRetryDeadline).toHaveBeenCalledWith("discord-member-provision", NOW.getTime() + 3000);
    expect(summary.stoppedReason).toContain("global");
    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
  });
});

describe("DISCORD_FREE_TIER_REVOKE", () => {
  it("off: no removal work at all, and the member is provisioned as before", async () => {
    process.env.DISCORD_FREE_TIER_REVOKE = "off";
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(restMock.fetchGuild).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
    expect(rowOf(free)?.supportChannelId).toBeTruthy();
  });

  it("dry-run: logs who would be removed, sends no DELETE, changes nothing else", async () => {
    process.env.DISCORD_FREE_TIER_REVOKE = "dry-run";
    const free = id(1);
    listed = [member(free)];
    store.users = [linked(free)];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(NOW);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.membersRemoved).toBe(0);
    expect(log.mock.calls.some((c) => String(c[0]).includes(`dry-run: would remove member ${free} (user user-${free})`))).toBe(true);
    expect(rowOf(free)?.supportChannelId).toBeTruthy();
  });
});

describe("after the link deadline, unlinked plain members are removed", () => {
  const DEADLINE = new Date("2026-10-16T04:00:00.000Z");
  const AFTER = new Date("2026-10-17T12:00:00.000Z");
  const OTHER_ROLE = "700000000000000009";
  const joinedAgo = (ms: number, at: Date = AFTER) => new Date(at.getTime() - ms).toISOString();
  /** A member who joined well before AFTER. */
  const plain = (d: string, roles: string[] = [], joined = joinedAgo(30 * DAY)) => ({ ...member(d, roles), joined_at: joined });
  const rateLimited = { ok: false, failure: { kind: "rate_limited", retryAfterMs: 4000, global: false, message: "slow" } };
  const forbidden = { ok: false, failure: { kind: "forbidden", message: "Missing Permissions" } };

  it("removes unlinked members with no roles or only the creator role, with the audit-log reason", async () => {
    const [bare, creator, paid] = [1, 2, 3].map(id);
    listed = [plain(bare), plain(creator, [CREATOR_ROLE]), plain(paid)];
    store.users = [linked(paid, PAID)];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([bare, creator]);
    expect(restMock.removeGuildMember).toHaveBeenCalledWith("bot-tok", GUILD, bare, UNLINKED_AUDIT_LOG_REASON);
    expect(summary.unlinkedRemoved).toBe(2);
    expect(summary.membersRemoved).toBe(0);
    expect(rowOf(bare)).toBeUndefined();
    expect(rowOf(creator)).toBeUndefined();
    expect(rowOf(paid)?.supportChannelId).toBeTruthy();
    const lines = log.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("removed member"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(`${bare} (no Ripple user)`);
    expect(lines[0]).toContain("not linked");
  });

  it("keeps any other role, the 24h join grace, and a missing joined_at; 24h exactly is removed", async () => {
    const [other, both, fresh, edge, unknown] = [1, 2, 3, 4, 5].map(id);
    listed = [plain(other, [OTHER_ROLE]), plain(both, [CREATOR_ROLE, OTHER_ROLE]), plain(fresh, [], joinedAgo(DAY - 60_000)),
      plain(edge, [], joinedAgo(DAY)), member(unknown)];

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([edge]);
    expect(summary.unlinkedRemoved).toBe(1);
    for (const keep of [other, both, fresh, unknown]) expect(rowOf(keep)?.supportChannelId).toBeTruthy();
  });

  it("does nothing before the deadline and starts at the deadline exactly", async () => {
    const bare = id(1);
    listed = [plain(bare, [], joinedAgo(30 * DAY, DEADLINE))];

    const before = await runDiscordMemberProvisioning(new Date(DEADLINE.getTime() - 1));
    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    // No removal work at all before the deadline: not even the guild read.
    expect(restMock.fetchGuild).not.toHaveBeenCalled();
    expect(before.unlinkedRemoved).toBe(0);
    expect(rowOf(bare)?.supportChannelId).toBeTruthy();

    const at = await runDiscordMemberProvisioning(DEADLINE);
    expect(kicked()).toEqual([bare]);
    expect(at.unlinkedRemoved).toBe(1);
  });

  it("never removes the guild owner or a bot", async () => {
    const bot = id(2);
    listed = [plain(OWNER), { ...member(bot, [], true), joined_at: joinedAgo(30 * DAY) }];

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.unlinkedRemoved).toBe(0);
    expect(rowOf(OWNER)?.supportChannelId).toBeTruthy();
  });

  it("re-checks under the identity lock: a member who linked after the listing is kept", async () => {
    const late = id(1);
    listed = [plain(late)];
    prismaMock.user.findUnique.mockResolvedValueOnce({ id: "user-late" } as never);

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.unlinkedRemoved).toBe(0);
    expect(rowOf(late)?.supportChannelId).toBeTruthy();
  });

  it("re-checks live Discord state: a member who got a role after the listing is kept", async () => {
    const promoted = id(1);
    listed = [plain(promoted)];
    restMock.fetchGuildMember.mockResolvedValueOnce({ ok: true, value: plain(promoted, [OTHER_ROLE]) });

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.unlinkedRemoved).toBe(0);
  });

  it("shares the per-tick budget with the free-tier pass, free tier first; the rest get no rooms", async () => {
    const free = Array.from({ length: 8 }, (_, i) => id(i + 1));
    const unlinkedIds = Array.from({ length: 4 }, (_, i) => id(i + 101));
    // Unlinked listed FIRST: the order comes from the pass, not the listing.
    listed = [...unlinkedIds, ...free].map((d) => plain(d));
    store.users = free.map((d) => linked(d));

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([...free, unlinkedIds[0], unlinkedIds[1]]);
    expect(restMock.removeGuildMember).toHaveBeenCalledTimes(MAX_REVOCATIONS_PER_TICK);
    expect(summary.membersRemoved).toBe(8);
    expect(summary.unlinkedRemoved).toBe(2);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  it("a budget the free-tier pass used up leaves unlinked members for the next tick, without rooms", async () => {
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK }, (_, i) => id(i + 1));
    const late = id(101);
    listed = [...free, late].map((d) => plain(d));
    store.users = free.map((d) => linked(d));

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).not.toContain(late);
    expect(summary.unlinkedRemoved).toBe(0);
    expect(rowOf(late)).toBeUndefined();
  });

  it("a DRY-RUN free-tier pass does not spend the budget an ENFORCING unlinked pass gets", async () => {
    process.env.DISCORD_FREE_TIER_REVOKE = "dry-run";
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK }, (_, i) => id(i + 1));
    const late = id(101);
    listed = [...free, late].map((d) => plain(d));
    store.users = free.map((d) => linked(d));
    vi.spyOn(console, "log").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([late]);
    expect(summary.unlinkedRemoved).toBe(1);
    expect(summary.membersRemoved).toBe(0);
  });

  it("a pass with a budget of 0 makes no guild reads, and its candidates get no rooms", async () => {
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK }, (_, i) => id(i + 1));
    const late = id(101);
    listed = [...free, late].map((d) => plain(d));
    store.users = free.map((d) => linked(d));

    await runDiscordMemberProvisioning(AFTER);

    // One pass-level read for the free-tier pass + one live read per attempt; none for the unlinked pass.
    expect(restMock.fetchGuildRoles).toHaveBeenCalledTimes(1 + MAX_REVOCATIONS_PER_TICK);
    expect(restMock.fetchGuild).toHaveBeenCalledTimes(1 + MAX_REVOCATIONS_PER_TICK);
    expect(rowOf(late)).toBeUndefined();
  });

  it("a DELETE followed by a throw is logged as 'removal attempted, result unknown', still unavailable", async () => {
    const free = id(1);
    listed = [plain(free)];
    store.users = [linked(free)];
    restMock.removeGuildMember.mockImplementationOnce(async () => { throw new Error("deadline"); });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    const lines = error.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("removal attempted, result unknown"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(free);
    expect(lines[0]).toContain(`user user-${free}`);
    expect(summary.membersRemoved).toBe(0);
    expect(rowOf(free)).toBeUndefined();
  });

  it("a 429 on an unlinked removal persists the deadline and ends the tick", async () => {
    const [unlinkedId, paid] = [1, 2].map(id);
    listed = [plain(unlinkedId), plain(paid)];
    store.users = [linked(paid, PAID)];
    restMock.removeGuildMember.mockResolvedValue(rateLimited);

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(setRetryDeadline).toHaveBeenCalledWith("discord-member-provision", AFTER.getTime() + 4000);
    expect(summary.stoppedReason).toMatch(/rate limited by Discord while removing unlinked members/);
    expect(restMock.createGuildChannel).not.toHaveBeenCalled();
    expect(restMock.replaceChannelOverwrites).not.toHaveBeenCalled();
  });

  it("a 429 in the free-tier pass skips the unlinked pass", async () => {
    const [free, unlinkedId] = [1, 2].map(id);
    listed = [plain(free), plain(unlinkedId)];
    store.users = [linked(free)];
    restMock.removeGuildMember.mockResolvedValueOnce(rateLimited);

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([free]);
    expect(summary.stoppedReason).toMatch(/while removing free-tier members/);
  });

  it("a 403 on an unlinked removal is loud, skips that member only, and gives them no room", async () => {
    const [stuck, b, paid] = [1, 2, 3].map(id);
    listed = [plain(stuck), plain(b), plain(paid)];
    store.users = [linked(paid, PAID)];
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) => (d === stuck ? forbidden : { ok: true, value: null }));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([stuck, b]);
    expect(summary.unlinkedRemoved).toBe(1);
    expect(summary.freeTierRevokeBlocked).toBe("forbidden");
    expect(summary.stoppedReason).toBeUndefined();
    expect(error.mock.calls.filter((c) => String(c[0]).includes("unlinked member") && String(c[0]).includes("Kick Members"))).toHaveLength(1);
    expect(rowOf(stuck)).toBeUndefined();
    expect(rowOf(paid)?.supportChannelId).toBeTruthy();
  });

  it("an un-kickable unlinked member rotates to the back, even while the free-tier pass prunes its own memory", async () => {
    const [stuck, free, free2, next] = [1, 2, 3, 4].map(id);
    listed = [plain(stuck), plain(free)];
    store.users = [linked(free), linked(free2)];
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) => (d === stuck ? forbidden : { ok: true, value: null }));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await runDiscordMemberProvisioning(AFTER);
    expect(kicked()).toEqual([free, stuck]);

    restMock.removeGuildMember.mockClear();
    listed = [plain(stuck), plain(free2), plain(next)];
    await runDiscordMemberProvisioning(AFTER);
    expect(kicked()).toEqual([free2, next, stuck]);
  });

  it("an ALWAYS-unavailable unlinked member rotates to the back too (any failure rotates)", async () => {
    const [flaky, next] = [1, 2].map(id);
    listed = [plain(flaky), plain(next)];
    // Budget 1 for the unlinked pass: nine free-tier members spend the rest.
    const free = Array.from({ length: MAX_REVOCATIONS_PER_TICK - 1 }, (_, i) => id(i + 101));
    listed.push(...free.map((d) => plain(d)));
    store.users = free.map((d) => linked(d));
    restMock.removeGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === flaky ? { ok: false, failure: { kind: "unavailable", message: "5xx" } } : { ok: true, value: null });
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await runDiscordMemberProvisioning(AFTER);
    expect(kicked()).toContain(flaky);
    expect(kicked()).not.toContain(next);

    restMock.removeGuildMember.mockClear();
    listed = listed.filter((m) => !free.includes(m.user.id));
    store.users = [];
    await runDiscordMemberProvisioning(AFTER);
    expect(kicked()[0]).toBe(next);
  });

  it("a 403 on an unlinked member's live READ is auth-blocked and counted, and no DELETE is sent", async () => {
    const [stuck, b] = [1, 2].map(id);
    listed = [plain(stuck), plain(b)];
    restMock.fetchGuildMember.mockImplementation(async (_t: string, _g: string, d: string) =>
      d === stuck ? forbidden : { ok: true, value: listed.find((x) => x.user.id === d) });
    vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(kicked()).toEqual([b]);
    expect(summary.freeTierRevokeBlocked).toBe("forbidden");
    expect(summary.freeTierRevokeBlockedCount).toBe(1);
    expect(rowOf(stuck)).toBeUndefined();
  });

  it("a failed linked-account lookup removes no unlinked member, and gives the undecided candidate no room or role", async () => {
    const unlinkedId = id(1);
    listed = [plain(unlinkedId)];
    prismaMock.user.findMany.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("db down"));
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const summary = await runDiscordMemberProvisioning(AFTER);

    expect(restMock.removeGuildMember).not.toHaveBeenCalled();
    expect(summary.unlinkedRemoved).toBe(0);
    // Round 2 (F8a) fail-closed: it could not be decided, so it is withheld this tick.
    expect(rowOf(unlinkedId)).toBeUndefined();
    expect(restMock.addGuildMemberRole).not.toHaveBeenCalled();
  });

  describe("switches", () => {
    it("DISCORD_UNLINKED_REVOKE=off: no unlinked removal, the member is provisioned, free tier still runs", async () => {
      process.env.DISCORD_UNLINKED_REVOKE = "off";
      const [unlinkedId, free] = [1, 2].map(id);
      listed = [plain(unlinkedId), plain(free)];
      store.users = [linked(free)];

      const summary = await runDiscordMemberProvisioning(AFTER);

      expect(kicked()).toEqual([free]);
      expect(summary.unlinkedRemoved).toBe(0);
      expect(rowOf(unlinkedId)?.supportChannelId).toBeTruthy();
    });

    it("DISCORD_UNLINKED_REVOKE=dry-run: logs, sends no DELETE, and withholds nothing", async () => {
      process.env.DISCORD_UNLINKED_REVOKE = "dry-run";
      const unlinkedId = id(1);
      listed = [plain(unlinkedId)];
      const log = vi.spyOn(console, "log").mockImplementation(() => {});

      const summary = await runDiscordMemberProvisioning(AFTER);

      expect(restMock.removeGuildMember).not.toHaveBeenCalled();
      expect(summary.unlinkedRemoved).toBe(0);
      expect(log.mock.calls.some((c) => String(c[0]).includes(`dry-run: would remove member ${unlinkedId} (no Ripple user)`))).toBe(true);
      expect(rowOf(unlinkedId)?.supportChannelId).toBeTruthy();
    });

    it("DISCORD_FREE_TIER_REVOKE=off does not turn off the unlinked rule, which gets the whole budget", async () => {
      process.env.DISCORD_FREE_TIER_REVOKE = "off";
      const unlinkedIds = Array.from({ length: MAX_REVOCATIONS_PER_TICK + 1 }, (_, i) => id(i + 1));
      listed = unlinkedIds.map((d) => plain(d));

      const summary = await runDiscordMemberProvisioning(AFTER);

      expect(summary.unlinkedRemoved).toBe(MAX_REVOCATIONS_PER_TICK);
      expect(rowOf(unlinkedIds[MAX_REVOCATIONS_PER_TICK])).toBeUndefined();
    });

    it("DISCORD_LINK_DEADLINE moves the deadline", async () => {
      process.env.DISCORD_LINK_DEADLINE = "2026-10-20T04:00:00Z";
      const unlinkedId = id(1);
      const later = new Date("2026-10-21T00:00:00Z");
      listed = [plain(unlinkedId)];

      await runDiscordMemberProvisioning(AFTER);
      expect(restMock.removeGuildMember).not.toHaveBeenCalled();

      await runDiscordMemberProvisioning(later);
      expect(kicked()).toEqual([unlinkedId]);
    });

    it("a malformed DISCORD_LINK_DEADLINE removes nobody and says so", async () => {
      process.env.DISCORD_LINK_DEADLINE = "Oct 15";
      listed = [plain(id(1))];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      const summary = await runDiscordMemberProvisioning(AFTER);

      expect(restMock.removeGuildMember).not.toHaveBeenCalled();
      expect(summary.unlinkedRemoved).toBe(0);
      expect(warn.mock.calls.some((c) => String(c[0]).includes("DISCORD_LINK_DEADLINE"))).toBe(true);
    });
  });
});
