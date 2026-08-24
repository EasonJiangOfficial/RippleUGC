/**
 * lib/discord/membership — the fail-closed gate and its cache.
 *
 * Two properties are asserted hard, because both have obvious wrong versions
 * that would look fine in a demo:
 *   1. EVERY non-affirmative outcome returns member:false. There is no
 *      "assume yes on error" path. A gate that opens because Discord had a bad
 *      minute is not a gate.
 *   2. The cache is not just "a cache" — the TTL DEPENDS ON THE OUTCOME. A
 *      creator who just joined must not be locked out for the full member TTL,
 *      and a 429 must be honoured for exactly as long as Discord asked.
 *
 * Prisma and the REST layer are mocked; nothing here touches a database or the
 * real Discord API.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { prismaMock, fetchGuildMemberMock } = vi.hoisted(() => ({
  prismaMock: { user: { findUnique: vi.fn() } },
  fetchGuildMemberMock: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  fetchGuildMember: fetchGuildMemberMock,
}));

import {
  checkDiscordMembershipForUser,
  checkDiscordMembershipForDiscordUser,
  clearDiscordMembershipCache,
} from "../membership";

const GUILD = "111111111111111111";
const DISCORD_ID = "222222222222222222";
const T0 = 1_700_000_000_000;

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  clearDiscordMembershipCache();
  savedEnv = {
    DISCORD_BOT_TOKEN: process.env.DISCORD_BOT_TOKEN,
    DISCORD_COMMUNITY_GUILD_ID: process.env.DISCORD_COMMUNITY_GUILD_ID,
  };
  process.env.DISCORD_BOT_TOKEN = "bot-tok";
  process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  prismaMock.user.findUnique.mockResolvedValue({ discordUserId: DISCORD_ID });
});

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  clearDiscordMembershipCache();
});

const member = () => ({ ok: true as const, value: { user: { id: DISCORD_ID } } });
const failure = (kind: string, extra: Record<string, unknown> = {}) => ({
  ok: false as const,
  failure: { kind, message: "x", ...extra },
});

describe("the affirmative case is the ONLY one that opens the gate", () => {
  it("member:true when Discord confirms the member", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    expect(await checkDiscordMembershipForUser("u1", T0)).toEqual({
      member: true,
      reason: "member",
    });
  });

  it.each([
    ["not_found", "not_in_guild"],
    ["unauthorized", "bot_misconfigured"],
    ["forbidden", "bot_misconfigured"],
    ["unavailable", "unreachable"],
  ])("a %s failure closes the gate as %s", async (kind, reason) => {
    fetchGuildMemberMock.mockResolvedValue(failure(kind));
    const out = await checkDiscordMembershipForUser("u1", T0);
    expect(out.member).toBe(false);
    expect(out.reason).toBe(reason);
  });

  it("a 429 closes the gate and carries the retry-after", async () => {
    fetchGuildMemberMock.mockResolvedValue(failure("rate_limited", { retryAfterMs: 2500 }));
    const out = await checkDiscordMembershipForUser("u1", T0);
    expect(out).toEqual({ member: false, reason: "rate_limited", retryAfterMs: 2500 });
  });

  it("distinguishes a MISCONFIGURED BOT from a creator who has not joined", async () => {
    // These two must never collapse into one reason: one is our fault and the
    // other is the creator's next action.
    fetchGuildMemberMock.mockResolvedValueOnce(failure("forbidden"));
    const botBroken = await checkDiscordMembershipForUser("u1", T0);
    clearDiscordMembershipCache();
    fetchGuildMemberMock.mockResolvedValueOnce(failure("not_found"));
    const notJoined = await checkDiscordMembershipForUser("u1", T0);
    expect(botBroken.reason).not.toBe(notJoined.reason);
  });
});

describe("the identity link is a precondition, not an inference", () => {
  it("an unlinked account short-circuits WITHOUT calling Discord", async () => {
    prismaMock.user.findUnique.mockResolvedValue({ discordUserId: null });
    const out = await checkDiscordMembershipForUser("u1", T0);
    expect(out).toEqual({ member: false, reason: "not_linked" });
    expect(fetchGuildMemberMock).not.toHaveBeenCalled();
  });

  it("a missing user row is treated as unlinked, never as a member", async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    expect((await checkDiscordMembershipForUser("nope", T0)).member).toBe(false);
  });

  it("an empty userId is refused without a query", async () => {
    expect(await checkDiscordMembershipForUser("", T0)).toEqual({
      member: false,
      reason: "not_linked",
    });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it("a DATABASE failure closes the gate — it never opens it", async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error("pg down"));
    const out = await checkDiscordMembershipForUser("u1", T0);
    expect(out).toEqual({ member: false, reason: "unreachable" });
  });
});

describe("unconfigured deployments are inert", () => {
  it("reports not_configured and names the missing variables", async () => {
    delete process.env.DISCORD_COMMUNITY_GUILD_ID;
    const out = await checkDiscordMembershipForUser("u1", T0);
    expect(out.member).toBe(false);
    expect(out.reason).toBe("not_configured");
    expect(out.missingConfig).toEqual(["DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("does not read the database or call Discord when unconfigured", async () => {
    delete process.env.DISCORD_BOT_TOKEN;
    await checkDiscordMembershipForUser("u1", T0);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(fetchGuildMemberMock).not.toHaveBeenCalled();
  });
});

describe("caching — one lookup, not one per render", () => {
  it("a second check inside the TTL does not call Discord again", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 1_000);
    await checkDiscordMembershipForUser("u1", T0 + 60_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1);
  });

  it("a POSITIVE answer is cached for 5 minutes and re-checked after", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 5 * 60_000 - 1);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1);
    await checkDiscordMembershipForUser("u1", T0 + 5 * 60_000 + 1);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
  });

  it("a NOT-A-MEMBER answer expires in 45s so a fresh joiner is not locked out", async () => {
    // The moment a creator joins is exactly the moment they retry. Caching the
    // negative for the full 5 minutes would make the feature feel broken.
    fetchGuildMemberMock.mockResolvedValue(failure("not_found"));
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 44_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1);

    fetchGuildMemberMock.mockResolvedValue(member());
    const after = await checkDiscordMembershipForUser("u1", T0 + 46_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
    expect(after.member).toBe(true);
  });

  it("a 429 is honoured for EXACTLY the retry-after Discord gave us", async () => {
    fetchGuildMemberMock.mockResolvedValue(failure("rate_limited", { retryAfterMs: 30_000 }));
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 29_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1);
    await checkDiscordMembershipForUser("u1", T0 + 31_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
  });

  it("a transient failure is cached only briefly (15s) so a blip self-heals", async () => {
    fetchGuildMemberMock.mockResolvedValue(failure("unavailable"));
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 14_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1);
    await checkDiscordMembershipForUser("u1", T0 + 16_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
  });

  it("is keyed per Discord user — one creator's answer never serves another", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    await checkDiscordMembershipForDiscordUser("222222222222222222", T0);
    await checkDiscordMembershipForDiscordUser("999999999999999999", T0);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
  });

  it("clearDiscordMembershipCache forces the next check to hit Discord", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    await checkDiscordMembershipForUser("u1", T0);
    clearDiscordMembershipCache();
    await checkDiscordMembershipForUser("u1", T0);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
  });

  it("still reads the user row on a cache hit (a link can be revoked)", async () => {
    fetchGuildMemberMock.mockResolvedValue(member());
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + 1000);
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(2);
  });

  it("honours a retry-after LONGER than the old 5-minute clamp — the full interval, exactly", async () => {
    // This is the bug: a clamped TTL would re-check Discord 5 minutes into a
    // (say) 20-minute penalty — an early retry that compounds it. The TTL
    // must be the FULL interval Discord asked for.
    const twentyMinutesMs = 20 * 60_000;
    fetchGuildMemberMock.mockResolvedValue(
      failure("rate_limited", { retryAfterMs: twentyMinutesMs, global: false }),
    );
    await checkDiscordMembershipForUser("u1", T0);
    await checkDiscordMembershipForUser("u1", T0 + twentyMinutesMs - 1_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1); // still within the real window
    await checkDiscordMembershipForUser("u1", T0 + twentyMinutesMs + 1_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2); // real window elapsed
  });
});

describe("a GLOBAL 429 pauses the whole token, not just the user being checked", () => {
  it("a global 429 for one user blocks a DIFFERENT user's check without calling Discord again", async () => {
    fetchGuildMemberMock.mockResolvedValueOnce(
      failure("rate_limited", { retryAfterMs: 30_000, global: true }),
    );
    const alice = await checkDiscordMembershipForUser("alice", T0);
    expect(alice).toEqual({ member: false, reason: "rate_limited", retryAfterMs: 30_000 });

    // A second, DIFFERENT Discord user id — not the one that got the 429 — is
    // asked about immediately after. It must not reach Discord at all: the
    // whole bot token is paused.
    prismaMock.user.findUnique.mockResolvedValue({ discordUserId: "999999999999999999" });
    const bob = await checkDiscordMembershipForUser("bob", T0 + 1_000);
    expect(bob.member).toBe(false);
    expect(bob.reason).toBe("rate_limited");
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(1); // only Alice's original call

    // Past the pause window, checks resume normally.
    fetchGuildMemberMock.mockResolvedValue(member());
    const bobAfter = await checkDiscordMembershipForUser("bob", T0 + 31_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2);
    expect(bobAfter.member).toBe(true);
  });

  it("a ROUTE-SCOPED (non-global) 429 does NOT pause a different user's check", async () => {
    fetchGuildMemberMock.mockResolvedValueOnce(
      failure("rate_limited", { retryAfterMs: 30_000, global: false }),
    );
    await checkDiscordMembershipForUser("alice", T0);

    prismaMock.user.findUnique.mockResolvedValue({ discordUserId: "999999999999999999" });
    fetchGuildMemberMock.mockResolvedValueOnce(member());
    const bob = await checkDiscordMembershipForUser("bob", T0 + 1_000);
    expect(fetchGuildMemberMock).toHaveBeenCalledTimes(2); // Bob's check reached Discord
    expect(bob.member).toBe(true);
  });
});
