/**
 * lib/discord/__tests__/creator-join-gate.test.ts
 *
 * ═══ WHAT THIS FILE IS FOR, AND WHAT IT DELIBERATELY DOES NOT RETEST ═══════
 * The PRIVACY of a provisioned channel (the @everyone VIEW_CHANNEL deny, the
 * staff-role-equals-guild-id leak, the allow masks), the IDEMPOTENCY of
 * provisioning (a rejoin, a duplicate event, a crash between the two creates),
 * the naming collisions and the rate-limit/parking behaviour are already
 * asserted in `channel-plan.test.ts` and `provisioning.test.ts`. Re-asserting
 * them here would be a second, weaker copy that drifts.
 *
 * What is NEW is the CREATOR-FACING half: does the product tell a creator the
 * truth about whether they joined and whether their channels exist? The failure
 * this pins is the one the owner named — "you're in" rendered while nothing was
 * created — so every case below is about a claim being made, or correctly not
 * being made.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  prisma: {
    // `findFirst` backs `sweepIsLive` — "has the provisioning sweep touched
    // this guild recently?" — which is how the app detects that the RAILWAY
    // worker is not running even though its own config is complete.
    discordMemberProvision: { findUnique: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    editorProfile: { findFirst: vi.fn() },
  },
  checkDiscordMembershipForUser: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/lib/discord/membership", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/discord/membership")>();
  return { ...actual, checkDiscordMembershipForUser: mocks.checkDiscordMembershipForUser };
});

import {
  assertCreatorDiscordJoin,
  isDiscordJoinConfigured,
  resolveCreatorChannelState,
  toCreatorJoinGate,
} from "@/lib/discord/creator-join-gate";
import { MAX_PROVISION_ATTEMPTS } from "@/lib/discord/provisioning";
import type { MembershipCheck, MembershipReason } from "@/lib/discord/membership";

const GUILD = "111111111111111111";
const STAFF = "222222222222222222";
const DISCORD_USER = "333333333333333333";
const MEMBER_CATEGORY = "444444444444444444";
const CREATOR_EDITOR_CHAT_CATEGORY = "555555555555555555";
const USER_ID = "creator-1";
/** Fixed clock, so "recently" is a fact rather than a race. */
const NOW = Date.parse("2026-08-14T12:00:00.000Z");

const ENV_KEYS = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
  "DISCORD_COMMUNITY_INVITE_URL",
] as const;
const saved: Record<string, string | undefined> = {};

/** Fully configured: membership AND provisioning. */
function configureAll() {
  process.env.DISCORD_BOT_TOKEN = "bot-token";
  process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = STAFF;
  // BOTH creator categories are part of "fully configured". Since 2026-08-15 a
  // creator gets TWO channels in TWO categories (support under
  // "Ripple-Creator", editor chat under "Editor-chats"), and the sweep refuses
  // to provision unless both are set — half a pair is worse than none.
  process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = MEMBER_CATEGORY;
  process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID = CREATOR_EDITOR_CHAT_CATEGORY;
}

beforeEach(() => {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  vi.clearAllMocks();
  mocks.prisma.user.findUnique.mockResolvedValue({ discordUserId: DISCORD_USER });
  mocks.prisma.user.findMany.mockResolvedValue([{
    id: USER_ID, discordUserId: DISCORD_USER, role: "CREATOR", isCreatorEnabled: false, plan: "PRO", trialEndsAt: null,
    stripeSubscriptionId: "sub_paid", stripePriceId: "price_1U4ZLzFDeEerKtlLd6oFkqIb", trialDecisionMade: true,
    creatorTrialGrantedAt: null, scheduledPosts: [], planExpiresAt: null, isCoachingAccount: false,
  }]);
  mocks.prisma.editorProfile.findFirst.mockResolvedValue(null);
  // Default: the sweep ran a minute ago, so "no row yet" genuinely means
  // "not reached yet". The stalled case sets its own value.
  mocks.prisma.discordMemberProvision.findFirst.mockResolvedValue({
    lastSeenAt: new Date(NOW - 60_000),
  });
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function check(reason: MembershipReason, extra: Partial<MembershipCheck> = {}): MembershipCheck {
  return { member: reason === "member", reason, ...extra };
}

// ───────────────────────────────────────────────────────────────────────────
describe("isDiscordJoinConfigured — the MEMBERSHIP vars, not the OAuth ones", () => {
  it("is false with no Discord env at all (the posture on every deployment today)", () => {
    expect(isDiscordJoinConfigured()).toBe(false);
  });

  it("is false when only the OAuth link vars are set — linking is not joining", () => {
    // The bug this replaces: the creator roadmap skipped/showed its Discord
    // step on `isDiscordLinkConfigured()` (DISCORD_CLIENT_ID + NEXTAUTH_SECRET).
    // A deployment with the OAuth app but no bot could show the step, let a
    // creator "complete" it, and never put them in a guild.
    process.env.DISCORD_CLIENT_ID = "client";
    process.env.NEXTAUTH_SECRET = "secret";
    try {
      expect(isDiscordJoinConfigured()).toBe(false);
    } finally {
      delete process.env.DISCORD_CLIENT_ID;
    }
  });

  it("is true once the bot token and the guild id are both set", () => {
    process.env.DISCORD_BOT_TOKEN = "bot-token";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    expect(isDiscordJoinConfigured()).toBe(true);
  });

  it("a non-snowflake guild id counts as NOT configured, never as a guess", () => {
    process.env.DISCORD_BOT_TOKEN = "bot-token";
    process.env.DISCORD_COMMUNITY_GUILD_ID = "my-server";
    expect(isDiscordJoinConfigured()).toBe(false);
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("resolveCreatorChannelState — never claims a channel that is not there", () => {
  it("reads an entitled applicant's editing-only room as ready", async () => {
    configureAll();
    mocks.prisma.editorProfile.findFirst.mockResolvedValue({ id: "application" });
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: null,
      editingChannelId: "creator-editing-room",
      provisionedAt: new Date(NOW),
      failedAttempts: 0,
      lastError: null,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("ready");
    expect(toCreatorJoinGate(check("member"), "ready").channelMessage).toBe("Your private Discord access is ready.");
  });
  it("makes no room claim for a nonentitled applicant", async () => {
    configureAll();
    mocks.prisma.editorProfile.findFirst.mockResolvedValue({ id: "application" });
    mocks.prisma.user.findMany.mockResolvedValue([]);
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("unknown");
  });
  it("is UNAVAILABLE when provisioning is unconfigured, even though membership is", () => {
    // THE HALF-CONFIGURED STATE, and the most likely one in practice: the bot
    // token and guild id are set (so membership answers "yes, you're in") while
    // DISCORD_COMMUNITY_STAFF_ROLE_IDS is not, so the sweep is a permanent
    // no-op. "We're opening your channels" would be false forever here.
    process.env.DISCORD_BOT_TOKEN = "bot-token";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    return expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("unavailable");
  });

  it("does not touch the database when provisioning is unconfigured", async () => {
    process.env.DISCORD_BOT_TOKEN = "bot-token";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    await resolveCreatorChannelState(DISCORD_USER, NOW);
    expect(mocks.prisma.discordMemberProvision.findUnique).not.toHaveBeenCalled();
  });

  it("is PENDING when no row exists yet — the sweep simply has not reached them", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue(null);
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("pending");
  });

  it("looks the row up by the (guildId, discordUserId) UNIQUE key, not by userId", async () => {
    // `DiscordMemberProvision.userId` is attached opportunistically at the END
    // of a successful provision, so keying on it would report "pending"
    // forever for exactly the rows that failed before that write — the ones
    // that most need to read "failed".
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue(null);
    await resolveCreatorChannelState(DISCORD_USER, NOW);
    expect(mocks.prisma.discordMemberProvision.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { guildId_discordUserId: { guildId: GUILD, discordUserId: DISCORD_USER } },
      }),
    );
  });

  it("is READY only when BOTH channel ids exist", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1",
      editingChannelId: "c2",
      provisionedAt: new Date(),
      failedAttempts: 0,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("ready");
  });

  it("is READY for a Lite creator with support only, even without an editing category", async () => {
    configureAll();
    delete process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID;
    mocks.prisma.user.findMany.mockResolvedValue([{
      id: USER_ID, discordUserId: DISCORD_USER, plan: "LITE", trialEndsAt: null,
      stripeSubscriptionId: "sub_lite", trialDecisionMade: true,
      creatorTrialGrantedAt: null, scheduledPosts: [], planExpiresAt: null, isCoachingAccount: false,
    }]);
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1", editingChannelId: null,
      provisionedAt: new Date(NOW), failedAttempts: 0, lastError: null,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("ready");
  });

  it("a HALF-PROVISIONED member is PENDING, never READY", async () => {
    // Support created, editing 429'd. The channel the creator was promised for
    // edit requests does not exist; saying "your channels are open" is a lie
    // even though one of them is.
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1",
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: 1,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("pending");
  });

  it("a PARKED row is FAILED, not pending — it will not self-heal", async () => {
    // `provisionMemberChannels` skips past MAX_PROVISION_ATTEMPTS, so telling
    // this creator to wait ten more minutes would be advice that never pays off.
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: null,
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: MAX_PROVISION_ATTEMPTS,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("failed");
  });

  it("a half-provisioned row that is ALSO parked reports FAILED, not pending", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1",
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: MAX_PROVISION_ATTEMPTS + 3,
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("failed");
  });

  it("is UNKNOWN when the database throws — silence, not a guess", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockRejectedValue(new Error("db down"));
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("unknown");
  });

  // ── THE SPLIT-DEPLOYMENT TRAP ────────────────────────────────────────────
  // The app (Vercel) is fully configured; the RAILWAY worker that runs the
  // sweep is not. Every config check the app can make comes back green and no
  // channel is ever created, so a naive reading says "about ten minutes"
  // forever. This is the live state of production as of 2026-08-14.
  it("is STALLED, not pending, when the sweep has NEVER touched this guild", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue(null);
    mocks.prisma.discordMemberProvision.findFirst.mockResolvedValue(null);
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("stalled");
  });

  it("is STALLED when the sweep last ran far longer ago than its interval", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue(null);
    mocks.prisma.discordMemberProvision.findFirst.mockResolvedValue({
      lastSeenAt: new Date(NOW - 6 * 60 * 60_000),
    });
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("stalled");
  });

  it("a HALF-PROVISIONED row also reports STALLED when nothing is working on it", async () => {
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1",
      editingChannelId: null,
      provisionedAt: null,
      failedAttempts: 1,
    });
    mocks.prisma.discordMemberProvision.findFirst.mockResolvedValue(null);
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("stalled");
  });

  it("stays PENDING when a liveness read THROWS — no invented outage", async () => {
    // Calling a healthy sweep stalled because one query failed would be its own
    // dishonesty. "Pending" is the safer thing to say when we do not know.
    configureAll();
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue(null);
    mocks.prisma.discordMemberProvision.findFirst.mockRejectedValue(new Error("db down"));
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("pending");
  });

  it("is UNAVAILABLE when only ONE of the two creator categories is set", async () => {
    // Half a pair is worse than none, so the creator-facing state answers with
    // the SAME rule the sweep provisions by. Reporting "pending" here would
    // promise a second channel that is never coming.
    configureAll();
    delete process.env.DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID;
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("unavailable");
  });

  it("is UNAVAILABLE when the CREATOR CATEGORY is unset, even with staff roles set", async () => {
    // The owner's exact situation before 2026-08-14: editor ids configured,
    // creator ids not. `provisionMemberChannels` refuses to create a loose
    // channel at the guild root, so no channel is ever coming and "pending"
    // would be a lie with a ten-minute deadline attached.
    process.env.DISCORD_BOT_TOKEN = "bot-token";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = STAFF;
    delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID;
    await expect(resolveCreatorChannelState(DISCORD_USER, NOW)).resolves.toBe("unavailable");
    expect(mocks.prisma.discordMemberProvision.findUnique).not.toHaveBeenCalled();
  });

  it("is UNKNOWN with no linked Discord id", async () => {
    configureAll();
    await expect(resolveCreatorChannelState(null, NOW)).resolves.toBe("unknown");
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("toCreatorJoinGate — one honest state per outcome", () => {
  it("is allowed ONLY on an affirmative membership", () => {
    expect(toCreatorJoinGate(check("member"), "ready").allowed).toBe(true);
    for (const r of [
      "not_linked",
      "not_in_guild",
      "not_configured",
      "bot_misconfigured",
      "rate_limited",
      "unreachable",
    ] as const) {
      expect(toCreatorJoinGate(check(r), "ready").allowed, r).toBe(false);
    }
  });

  it("MAKES NO CHANNEL CLAIM ABOUT A NON-MEMBER, even if a stale row says ready", () => {
    // The row survives a departure by design (the LEAVE POLICY keeps the
    // transcript). Reporting "your channels are open" to somebody who has left
    // or never joined would be describing a room they cannot see.
    const gate = toCreatorJoinGate(check("not_in_guild"), "ready");
    expect(gate.channels).toBe("unknown");
    expect(gate.channelMessage).toBeNull();
    expect(gate.message).not.toMatch(/private channel|private chat|open your own/i);
  });

  it("says the channels are still opening rather than claiming they exist", () => {
    const gate = toCreatorJoinGate(check("member"), "pending");
    expect(gate.allowed).toBe(true);
    expect(gate.channels).toBe("pending");
    expect(gate.channelMessage).toMatch(/opening/i);
    expect(gate.channelMessage).not.toMatch(/are open/i);
  });

  it("admits a provisioning FAILURE instead of reporting success", () => {
    const gate = toCreatorJoinGate(check("member"), "failed");
    expect(gate.channelMessage).toMatch(/couldn't open/i);
    // And it does not blame the creator for it.
    expect(gate.channelMessage).toMatch(/nothing is wrong with your account/i);
  });

  it("admits an UNAVAILABLE deployment instead of promising a channel that will never come", () => {
    const gate = toCreatorJoinGate(check("member"), "unavailable");
    expect(gate.channelMessage).toMatch(/aren't switched on/i);
    expect(gate.channelMessage).toMatch(/nothing you did/i);
  });

  it("NEVER TELLS A MEMBER THEY ARE NOT ONE when we simply could not check", () => {
    // The whole point of `userActionable`. A missing bot token, a 429 and a
    // Discord outage are OUR problem; rendering "join the server" for them is a
    // false accusation.
    for (const r of ["not_configured", "bot_misconfigured", "rate_limited", "unreachable"] as const) {
      const gate = toCreatorJoinGate(check(r), "unknown");
      expect(gate.userActionable, r).toBe(false);
      expect(gate.message, r).not.toMatch(/you (have not|haven't) joined/i);
    }
  });

  it("marks the two outcomes the CREATOR can actually fix", () => {
    expect(toCreatorJoinGate(check("not_linked"), "unknown").userActionable).toBe(true);
    expect(toCreatorJoinGate(check("not_in_guild"), "unknown").userActionable).toBe(true);
  });

  it("every outcome carries a distinct, non-empty sentence", () => {
    const seen = new Set<string>();
    for (const r of [
      "member",
      "not_linked",
      "not_in_guild",
      "not_configured",
      "bot_misconfigured",
      "rate_limited",
      "unreachable",
    ] as const) {
      const { message } = toCreatorJoinGate(check(r), "unknown");
      expect(message.length, r).toBeGreaterThan(20);
      expect(seen.has(message), r).toBe(false);
      seen.add(message);
    }
  });

  it("no user-visible sentence contains an em dash", () => {
    for (const r of [
      "member",
      "not_linked",
      "not_in_guild",
      "not_configured",
      "bot_misconfigured",
      "rate_limited",
      "unreachable",
    ] as const) {
      for (const state of ["ready", "pending", "failed", "unavailable", "unknown"] as const) {
        const gate = toCreatorJoinGate(check(r), state);
        expect(gate.message, r).not.toContain("—");
        expect(gate.channelMessage ?? "", `${r}/${state}`).not.toContain("—");
      }
    }
  });

  it("surfaces the retry-after on a rate limit, in seconds", () => {
    const gate = toCreatorJoinGate(check("rate_limited", { retryAfterMs: 4200 }), "unknown");
    expect(gate.retryAfterSeconds).toBe(5);
  });

  it("always carries a join url, even on the outcomes the creator cannot act on", () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/override";
    expect(toCreatorJoinGate(check("unreachable"), "unknown").joinUrl).toBe(
      "https://discord.gg/override",
    );
  });
});

// ───────────────────────────────────────────────────────────────────────────
describe("assertCreatorDiscordJoin — the call the roadmap makes", () => {
  it("reports the membership and the channels together for a joined creator", async () => {
    configureAll();
    mocks.checkDiscordMembershipForUser.mockResolvedValue(check("member"));
    mocks.prisma.discordMemberProvision.findUnique.mockResolvedValue({
      supportChannelId: "c1",
      editingChannelId: "c2",
      provisionedAt: new Date(),
      failedAttempts: 0,
    });
    const gate = await assertCreatorDiscordJoin(USER_ID);
    expect(gate.allowed).toBe(true);
    expect(gate.channels).toBe("ready");
  });

  it("SKIPS the channel lookup entirely for a non-member — no wasted read", async () => {
    configureAll();
    mocks.checkDiscordMembershipForUser.mockResolvedValue(check("not_linked"));
    const gate = await assertCreatorDiscordJoin(USER_ID);
    expect(gate.reason).toBe("not_linked");
    expect(mocks.prisma.discordMemberProvision.findUnique).not.toHaveBeenCalled();
  });

  it("NEVER THROWS — a thrown membership check becomes an honest closed gate", async () => {
    configureAll();
    mocks.checkDiscordMembershipForUser.mockRejectedValue(new Error("boom"));
    const gate = await assertCreatorDiscordJoin(USER_ID);
    expect(gate.allowed).toBe(false);
    expect(gate.reason).toBe("unreachable");
    expect(gate.userActionable).toBe(false);
  });

  it("survives a member whose user row cannot be read — no channel claim, no throw", async () => {
    configureAll();
    mocks.checkDiscordMembershipForUser.mockResolvedValue(check("member"));
    mocks.prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    const gate = await assertCreatorDiscordJoin(USER_ID);
    expect(gate.allowed).toBe(true);
    expect(gate.channels).toBe("unknown");
    expect(gate.channelMessage).toBeNull();
  });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));

vi.mock("@/lib/discord/create-owned-channel", () => ({ createOwnedChannel: async (config: {botToken:string;guildId:string}, _id:string, rowId:string, field:string, _editor:boolean, payload:unknown) => {
  const rest = await import("@/lib/discord/rest"); const {prisma} = await import("@/lib/prisma");
  const result = await rest.createGuildChannel(config.botToken, config.guildId, payload as never);
  if(result.ok) await prisma.discordMemberProvision.update({where:{id:rowId},data:{[field]:result.value.id}});
  return result;
} }));
