/**
 * lib/discord/health.ts — the checks that would have saved an hour.
 *
 * Every fixture id below is a REAL value from the owner's guild, verified live
 * on 2026-08-14, so a "pass" here is the same shape as a pass in production.
 *
 * The three failures this suite exists to pin are the three that were actually
 * broken that night and showed NOWHERE in the product:
 *   - a 404 on the guild, which reads like a wrong id and means NOT INVITED,
 *   - a category that lists fine and 403s on a direct read,
 *   - a bot whose own role sits at or below a role it must grant.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const rest = vi.hoisted(() => ({
  fetchCurrentUser: vi.fn(),
  fetchGuild: vi.fn(),
  fetchGuildMember: vi.fn(),
  fetchGuildRoles: vi.fn(),
  fetchChannel: vi.fn(),
  // The CAPACITY read (one GET per report: every channel with its parent, so
  // per-category occupancy and the guild's 500 budget come from one response).
  listGuildChannels: vi.fn(),
}));

vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  ...rest,
}));

import {
  parseDiscordInviteCode,
  runDiscordHealthChecks,
  type DiscordHealthCheck,
} from "../health";
import { DEFAULT_DISCORD_COMMUNITY_INVITE_URL } from "../community-config";

// ── Real ids from the owner's guild (2026-08-14) ─────────────────────────────
const GUILD = "1521288715736055808";
const CAT_CREATOR = "1538082222425251910"; // "Ripple-Creator"
const CAT_EDITOR_CHAT = "1538103069068501122"; // "Editor-chats"
const CAT_EDITOR = "1537693667828047902"; // "Editors"
const ROLE_CREATOR = "1529675539596574771"; // "UGC Creator"
const ROLE_EDITOR = "1537693562404208671"; // "Editor"
const ROLE_ADMIN = "1521700785514086561"; // "Admin" (the only staff-read role)
const ROLE_BOT = "1521288800000000000"; // the bot's own managed role
const BOT_TOKEN = "SUPER-SECRET-BOT-TOKEN-DO-NOT-LEAK";
const BOT_ID = "1521288799999999999";

const ok = <T>(value: T) => ({ ok: true as const, value });
const fail = (failure: unknown) => ({ ok: false as const, failure });

/** Discord's public invite payload for the LIVE invite (verified 2026-08-15). */
const HEALTHY_INVITE = {
  code: "yPn8EYmjAu",
  guild: { id: GUILD, name: "RippleUGC" },
  expires_at: null,
  approximate_member_count: 48,
  approximate_presence_count: 12,
};

/**
 * A `fetch` Response as `lib/messaging/http.ts` reads one (`ok`, `status`,
 * `text()`). THE SUITE NEVER TOUCHES THE NETWORK: global fetch is stubbed in
 * every test, so the unauthenticated invite probe is fully offline and fully
 * deterministic.
 */
function httpResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (body === undefined ? "" : JSON.stringify(body)),
  } as unknown as Response;
}

/** Stub global fetch with one canned response, and hand back the mock. */
function stubFetch(body: unknown, status = 200) {
  const mock = vi.fn().mockResolvedValue(httpResponse(body, status));
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** Swap the mocked rest module back to its REAL implementation, so a test can
 *  drive the genuine transport (and therefore the genuine error handling)
 *  through a stubbed global fetch. */
async function useRealRest(...names: (keyof typeof rest)[]) {
  const actual = await vi.importActual<typeof import("../rest")>("../rest");
  for (const name of names) {
    rest[name].mockImplementation(actual[name] as never);
  }
}

const KICK = "2"; // KICK_MEMBERS (1 << 1)
const ADMIN = "8"; // ADMINISTRATOR (1 << 3)

/** Bot at position 3, both granted roles below it. The healthy world. */
function healthyRoles(botPosition = 3) {
  return [
    { id: GUILD, name: "@everyone", position: 0 },
    { id: ROLE_CREATOR, name: "UGC Creator", position: 1 },
    { id: ROLE_EDITOR, name: "Editor", position: 2 },
    { id: ROLE_BOT, name: "Ripple", position: botPosition, permissions: KICK },
    { id: ROLE_ADMIN, name: "Admin", position: 9 },
  ];
}

function stubEnv(overrides: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    DISCORD_BOT_TOKEN: BOT_TOKEN,
    DISCORD_PUBLIC_KEY: "a".repeat(64),
    DISCORD_COMMUNITY_GUILD_ID: GUILD,
    DISCORD_COMMUNITY_MEMBER_CATEGORY_ID: CAT_CREATOR,
    DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID: CAT_EDITOR_CHAT,
    DISCORD_EDITOR_CATEGORY_ID: CAT_EDITOR,
    DISCORD_CREATOR_ROLE_ID: ROLE_CREATOR,
    DISCORD_EDITOR_ROLE_ID: ROLE_EDITOR,
    DISCORD_COMMUNITY_STAFF_ROLE_IDS: ROLE_ADMIN,
    ...overrides,
  };
  for (const [name, value] of Object.entries(base)) {
    vi.stubEnv(name, value === undefined ? "" : value);
  }
}

/** The all-green world; individual tests break exactly one thing. */
function stubHealthy() {
  rest.fetchCurrentUser.mockResolvedValue(ok({ id: BOT_ID, username: "Ripple", bot: true }));
  rest.fetchGuild.mockResolvedValue(ok({ id: GUILD, name: "RippleUGC" }));
  rest.fetchGuildMember.mockResolvedValue(ok({ roles: [ROLE_BOT] }));
  rest.fetchGuildRoles.mockResolvedValue(ok(healthyRoles()));
  // A roomy server by default, so capacity never colours an unrelated row.
  rest.listGuildChannels.mockResolvedValue(ok([]));
  rest.fetchChannel.mockImplementation(async (_token: string, id: string) =>
    ok({
      id,
      type: 4,
      name:
        id === CAT_CREATOR
          ? "Ripple-Creator"
          : id === CAT_EDITOR_CHAT
            ? "Editor-chats"
            : "Editors",
    }),
  );
  // The invite probe is UNAUTHENTICATED and goes through the real transport,
  // so it is stubbed at `fetch` rather than at the rest module.
  stubFetch(HEALTHY_INVITE);
}

function byId(checks: readonly DiscordHealthCheck[], id: string): DiscordHealthCheck {
  const found = checks.find((c) => c.id === id);
  if (!found) throw new Error(`no check with id ${id} (have: ${checks.map((c) => c.id).join(", ")})`);
  return found;
}

beforeEach(() => {
  vi.clearAllMocks();
  stubEnv();
  stubHealthy();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ── The healthy baseline ─────────────────────────────────────────────────────

describe("runDiscordHealthChecks — a correctly configured guild", () => {
  it("passes every check and names the bot and the server", async () => {
    const report = await runDiscordHealthChecks();

    expect(report.checks.every((c) => c.state === "pass")).toBe(true);
    expect(report.rateLimited).toBe(false);
    expect(byId(report.checks, "bot-token").detail).toContain("Ripple");
    expect(byId(report.checks, "guild-membership").detail).toContain("RippleUGC");
  });

  it("spends at most nine live Discord requests (eight authenticated + one public invite read)", async () => {
    const fetchMock = stubFetch(HEALTHY_INVITE);
    await runDiscordHealthChecks();
    const calls =
      rest.fetchCurrentUser.mock.calls.length +
      rest.fetchGuild.mock.calls.length +
      rest.fetchGuildMember.mock.calls.length +
      rest.fetchGuildRoles.mock.calls.length +
      rest.fetchChannel.mock.calls.length +
      rest.listGuildChannels.mock.calls.length +
      fetchMock.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(9);
    // ONE listing answers capacity for every category AND the guild total.
    // Never one call per category, and never one per member.
    expect(rest.listGuildChannels).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // One roles call serves the name lookup, the existence check AND the
    // position comparison for every role. Never one call per role.
    expect(rest.fetchGuildRoles).toHaveBeenCalledTimes(1);
  });

  it("resolves each staff-read role BY NAME", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "staff-roles");
    expect(check.state).toBe("pass");
    expect(check.detail).toContain('"Admin"');
  });
});

// ── CAPACITY: the ceiling the owner found out about from a half-provisioned
//    member. A category holds 50 channels, a guild holds 500, and this product
//    creates two per member — so the panel has to say the number BEFORE the
//    wall, not explain the 400 afterwards.

describe("channel capacity", () => {
  const kids = (parent: string, n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `c${parent}${i}`, type: 0, parent_id: parent }));

  it("reports free slots per category chain and for the whole server", async () => {
    rest.listGuildChannels.mockResolvedValue(ok(kids(CAT_CREATOR, 20)));
    const checks = (await runDiscordHealthChecks()).checks;

    const guild = byId(checks, "channel-capacity-guild");
    expect(guild.state).toBe("pass");
    expect(guild.detail).toContain("20 of 500");
    expect(guild.fix).toBeUndefined();

    const support = byId(checks, "category-creator-support-capacity");
    expect(support.state).toBe("pass");
    expect(support.detail).toContain("30 slot(s) free");
    expect(support.detail).toContain("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID 20/50");
  });

  it("FAILS a category chain that is full, and names the variable to add", async () => {
    rest.listGuildChannels.mockResolvedValue(ok(kids(CAT_CREATOR, 50)));
    const check = byId(
      (await runDiscordHealthChecks()).checks,
      "category-creator-support-capacity",
    );
    expect(check.state).toBe("fail");
    expect(check.detail).toContain("50-channel limit");
    expect(check.fix).toContain("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2");
    // The recovery promise, stated where the operator reads the problem.
    expect(check.fix).toMatch(/provision themselves once space exists/i);
  });

  it("warns BEFORE the wall while there is still room", async () => {
    rest.listGuildChannels.mockResolvedValue(ok(kids(CAT_CREATOR, 47)));
    const check = byId(
      (await runDiscordHealthChecks()).checks,
      "category-creator-support-capacity",
    );
    // Three states, so a thin margin stays `pass` — but it must not be silent.
    expect(check.state).toBe("pass");
    expect(check.detail).toContain("Only 3 slot(s) left");
    expect(check.fix).toContain("DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2");
  });

  it("counts an overflow category as part of the same chain", async () => {
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2 = CAT_EDITOR_CHAT;
    try {
      rest.listGuildChannels.mockResolvedValue(
        ok([...kids(CAT_CREATOR, 50), ...kids(CAT_EDITOR_CHAT, 10)]),
      );
      const check = byId(
        (await runDiscordHealthChecks()).checks,
        "category-creator-support-capacity",
      );
      expect(check.state).toBe("pass");
      expect(check.detail).toContain("40 slot(s) free across 2 category(ies)");
    } finally {
      delete process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2;
    }
  });

  it("FAILS the SERVER budget at 500 and says more categories will not help", async () => {
    rest.listGuildChannels.mockResolvedValue(ok(kids("misc", 500)));
    const check = byId((await runDiscordHealthChecks()).checks, "channel-capacity-guild");
    expect(check.state).toBe("fail");
    expect(check.detail).toContain("hard ceiling");
    expect(check.fix).toMatch(/500 is per SERVER/);
  });

  it("says UNKNOWN, never green and never red, when the listing could not be read", async () => {
    rest.listGuildChannels.mockResolvedValue(
      fail({ kind: "unavailable", message: "Discord is unreachable right now." }),
    );
    const checks = (await runDiscordHealthChecks()).checks;
    expect(byId(checks, "channel-capacity-guild").state).toBe("unknown");
    // No per-category row can be computed either, and none may be invented.
    expect(checks.find((c) => c.id === "category-creator-support-capacity")).toBeUndefined();
  });
});

// ── SECRETS ──────────────────────────────────────────────────────────────────

describe("secrets", () => {
  it("never puts the bot token anywhere in the report, on success or on failure", async () => {
    rest.fetchCurrentUser.mockResolvedValue(
      fail({ kind: "unauthorized", message: "Discord rejected the bot token." }),
    );
    const bad = JSON.stringify(await runDiscordHealthChecks());
    expect(bad).not.toContain(BOT_TOKEN);

    stubHealthy();
    const good = JSON.stringify(await runDiscordHealthChecks());
    expect(good).not.toContain(BOT_TOKEN);
  });

  it("reports env vars as presence only, never a value", async () => {
    const report = await runDiscordHealthChecks();
    const token = report.envVars.find((v) => v.name === "DISCORD_BOT_TOKEN");
    expect(token).toEqual({ name: "DISCORD_BOT_TOKEN", set: true });
    expect(Object.keys(token!)).toEqual(["name", "set"]);
  });

  it("reports an unset var as not set rather than omitting it", async () => {
    vi.stubEnv("DISCORD_OWNER_ALERT_CHANNEL_ID", "");
    const report = await runDiscordHealthChecks();
    expect(report.envVars).toContainEqual({
      name: "DISCORD_OWNER_ALERT_CHANNEL_ID",
      set: false,
    });
  });

  it("lists DISCORD_STAFF_ROLE_IDS (slash-command allowlist the product already reads)", async () => {
    const report = await runDiscordHealthChecks();
    expect(report.envVars.some((v) => v.name === "DISCORD_STAFF_ROLE_IDS")).toBe(true);
  });
});

// ── THE 404 THAT IS NOT A WRONG ID ───────────────────────────────────────────

describe("guild membership", () => {
  it("reads a 404 as NOT INVITED, and says so in as many words", async () => {
    rest.fetchGuild.mockResolvedValue(fail({ kind: "not_found", message: "not found" }));

    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/NOT IN THIS SERVER/i);
    expect(check.detail).toMatch(/does NOT mean the id is wrong/i);
    expect(check.fix).toMatch(/invite the bot/i);
    expect(check.fix).toMatch(/do not change the server id/i);
  });

  it("does not run the downstream checks when the guild is unreachable, and none of them reads green", async () => {
    rest.fetchGuild.mockResolvedValue(fail({ kind: "not_found", message: "not found" }));

    const report = await runDiscordHealthChecks();

    expect(rest.fetchGuildRoles).not.toHaveBeenCalled();
    expect(rest.fetchChannel).not.toHaveBeenCalled();
    expect(byId(report.checks, "server-members-intent").state).toBe("unknown");
    expect(byId(report.checks, "category-editor").state).toBe("unknown");
    expect(byId(report.checks, "category-editor").detail).toMatch(/not run/i);
  });

  it("refuses a guild id that is not a snowflake", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "RippleUGC");
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/not a Discord id/i);
    expect(rest.fetchGuild).not.toHaveBeenCalled();
  });

  it("cannot tell when the guild id is absent locally, and never renders that as a failure", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "");
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("unknown");
  });

  it("FAILS when the guild id is absent in a prod-like runtime", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "");
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/production-like/i);
  });
});

describe("webhook public key", () => {
  it("passes when DISCORD_PUBLIC_KEY is a 64-char hex key", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "webhook-public-key");
    expect(check.state).toBe("pass");
  });

  it("cannot tell when the key is absent locally", async () => {
    vi.stubEnv("DISCORD_PUBLIC_KEY", "");
    const check = byId((await runDiscordHealthChecks()).checks, "webhook-public-key");
    expect(check.state).toBe("unknown");
  });

  it("FAILS when the key is absent in a prod-like runtime", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("DISCORD_PUBLIC_KEY", "");
    const check = byId((await runDiscordHealthChecks()).checks, "webhook-public-key");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/fails closed/i);
  });

  it("FAILS a malformed key in every runtime (bad webhook)", async () => {
    vi.stubEnv("DISCORD_PUBLIC_KEY", "not-a-key");
    const check = byId((await runDiscordHealthChecks()).checks, "webhook-public-key");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/64-character hex/i);
  });
});

describe("prod-like missing bot token", () => {
  it("cannot tell when the token is absent locally", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    const check = byId((await runDiscordHealthChecks()).checks, "bot-token");
    expect(check.state).toBe("unknown");
  });

  it("FAILS when the token is absent in a prod-like runtime", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    const check = byId((await runDiscordHealthChecks()).checks, "bot-token");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/production-like/i);
  });
});

// ── THE ROLE POSITION RULE ───────────────────────────────────────────────────

describe("bot role position vs each managed role", () => {
  it("passes when the bot is strictly above, stating BOTH positions", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "role-editor");
    expect(check.state).toBe("pass");
    expect(check.detail).toContain("position 3");
    expect(check.detail).toContain("position 2");
  });

  it("FAILS when the bot is BELOW the role, stating both positions", async () => {
    rest.fetchGuildRoles.mockResolvedValue(ok(healthyRoles(1)));
    const check = byId((await runDiscordHealthChecks()).checks, "role-editor");
    expect(check.state).toBe("fail");
    expect(check.detail).toContain("position 1");
    expect(check.detail).toContain("position 2");
    expect(check.detail).toMatch(/BELOW/);
    expect(check.fix).toMatch(/drag the bot's own role ABOVE/i);
  });

  it("FAILS on a TIE — equal is not above, and a human reads it as fine", async () => {
    rest.fetchGuildRoles.mockResolvedValue(ok(healthyRoles(2))); // Editor is also 2
    const check = byId((await runDiscordHealthChecks()).checks, "role-editor");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/ALSO at position 2/);
    expect(check.detail).toMatch(/Equal is NOT above/);
  });

  it("cannot tell when the bot's own member record could not be read", async () => {
    rest.fetchGuildMember.mockResolvedValue(fail({ kind: "forbidden", message: "403" }));
    const check = byId((await runDiscordHealthChecks()).checks, "role-editor");
    expect(check.state).toBe("unknown");
    expect(check.detail).toMatch(/could not be read/i);
  });

  it("fails when the configured role id does not exist in the server", async () => {
    vi.stubEnv("DISCORD_EDITOR_ROLE_ID", "999999999999999999");
    const check = byId((await runDiscordHealthChecks()).checks, "role-editor");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/No role with id 999999999999999999 exists/);
  });

  it("refuses a role id that is not a snowflake", async () => {
    vi.stubEnv("DISCORD_CREATOR_ROLE_ID", "@UGC Creator");
    const check = byId((await runDiscordHealthChecks()).checks, "role-creator");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/not a Discord id/i);
  });
});

// ── SERVER MEMBERS INTENT, inferred rather than guessed ──────────────────────

describe("SERVER MEMBERS intent", () => {
  it("passes when Discord actually returns a member record", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "server-members-intent");
    expect(check.state).toBe("pass");
    expect(check.detail).toMatch(/inferred from the live response/i);
  });

  it("fails on a 403, which is what a disabled intent looks like", async () => {
    rest.fetchGuildMember.mockResolvedValue(fail({ kind: "forbidden", message: "403" }));
    const check = byId((await runDiscordHealthChecks()).checks, "server-members-intent");
    expect(check.state).toBe("fail");
    expect(check.fix).toMatch(/Privileged Gateway Intents/i);
  });

  it("cannot tell on any other failure", async () => {
    rest.fetchGuildMember.mockResolvedValue(fail({ kind: "unavailable", message: "down" }));
    expect(
      byId((await runDiscordHealthChecks()).checks, "server-members-intent").state,
    ).toBe("unknown");
  });
});

// ── THE CATEGORY THAT LISTS AND THEN 403s ────────────────────────────────────

describe("categories", () => {
  it("FAILS a category that resolves in the guild but 403s on a direct read", async () => {
    rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
      id === CAT_EDITOR
        ? fail({ kind: "forbidden", message: "403" })
        : ok({ id, type: 4, name: "cat" }),
    );

    const check = byId((await runDiscordHealthChecks()).checks, "category-editor");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/can still appear in the server's channel list/i);
    expect(check.fix).toMatch(/View Channel and Manage Channels/i);
  });

  it("FAILS an id that resolves to something that is not type 4", async () => {
    rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
      ok({ id, type: id === CAT_CREATOR ? 0 : 4, name: "not-a-category" }),
    );

    const check = byId((await runDiscordHealthChecks()).checks, "category-creator-support");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/channel type 0, not 4/);
    expect(check.fix).toMatch(/invisible until a provision run fails/i);
  });

  it("FAILS a 404 without pretending it is a permission problem", async () => {
    rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
      id === CAT_EDITOR_CHAT ? fail({ kind: "not_found", message: "404" }) : ok({ id, type: 4 }),
    );
    const check = byId(
      (await runDiscordHealthChecks()).checks,
      "category-creator-editor-chat",
    );
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/no channel with that id is visible/i);
  });

  it("cannot tell when a category id is not configured", async () => {
    vi.stubEnv("DISCORD_EDITOR_CATEGORY_ID", "");
    const check = byId((await runDiscordHealthChecks()).checks, "category-editor");
    expect(check.state).toBe("unknown");
    expect(check.fix).toContain("DISCORD_EDITOR_CATEGORY_ID");
  });

  it("refuses a category id that is not a snowflake, without calling Discord for it", async () => {
    vi.stubEnv("DISCORD_EDITOR_CATEGORY_ID", "Editors");
    const report = await runDiscordHealthChecks();
    expect(byId(report.checks, "category-editor").state).toBe("fail");
    expect(rest.fetchChannel).toHaveBeenCalledTimes(2);
  });
});

// ── THE WIDEST GRANT THIS PRODUCT MAKES ──────────────────────────────────────

describe("staff-read list", () => {
  it("passes when it holds no role with a narrower job, and still says what it means", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "staff-read-scope");
    expect(check.state).toBe("pass");
    expect(check.detail).toMatch(/read every creator's private channel, forever/i);
  });

  it("FAILS loudly when the EDITOR role is added to it", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_STAFF_ROLE_IDS", `${ROLE_ADMIN},${ROLE_EDITOR}`);

    const check = byId((await runDiscordHealthChecks()).checks, "staff-read-scope");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/EDITOR ROLE/i);
    expect(check.detail).toMatch(/EVERY creator's private support and editing channel, FOREVER/);
    expect(check.fix).toMatch(/keep the overwrite and must be corrected in Discord/i);
  });

  it("FAILS when a listed staff role does not exist", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_STAFF_ROLE_IDS", `${ROLE_ADMIN},999999999999999999`);
    const check = byId((await runDiscordHealthChecks()).checks, "staff-roles");
    expect(check.state).toBe("fail");
    expect(check.detail).toContain("no such role");
  });

  it("FAILS a list that parses to zero usable ids", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_STAFF_ROLE_IDS", "@Admin, <@&123>");
    const check = byId((await runDiscordHealthChecks()).checks, "staff-roles");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/no usable Discord id/i);
  });
});

// ── RATE LIMITS ARE "CANNOT TELL", NEVER "BROKEN" ────────────────────────────

describe("rate limiting", () => {
  it("reports a 429 as rate limited and leaves the row unknown, not failed", async () => {
    rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
      id === CAT_EDITOR
        ? fail({ kind: "rate_limited", retryAfterMs: 2000, global: false, message: "429" })
        : ok({ id, type: 4 }),
    );

    const report = await runDiscordHealthChecks();
    expect(report.rateLimited).toBe(true);
    expect(byId(report.checks, "category-editor").state).toBe("unknown");
  });

  it("does not fail the token row on a 429", async () => {
    rest.fetchCurrentUser.mockResolvedValue(
      fail({ kind: "rate_limited", retryAfterMs: 1000, global: true, message: "429" }),
    );
    const report = await runDiscordHealthChecks();
    expect(byId(report.checks, "bot-token").state).toBe("unknown");
    expect(report.rateLimited).toBe(true);
  });
});

// ── A MISSING TOKEN CANNOT RENDER GREEN ──────────────────────────────────────

describe("no token at all", () => {
  it("returns unknown for every authenticated row and makes zero authenticated calls", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "");

    const report = await runDiscordHealthChecks();

    expect(rest.fetchCurrentUser).not.toHaveBeenCalled();
    expect(rest.fetchGuild).not.toHaveBeenCalled();
    expect(
      report.checks
        .filter((c) => c.id !== "community-invite" && c.id !== "webhook-public-key")
        .some((c) => c.state === "pass"),
    ).toBe(false);
    expect(byId(report.checks, "bot-token").state).toBe("unknown");
  });

  it("STILL checks the invite, because that one needs no token", async () => {
    // The invite is the link a creator clicks. It can be dead while the bot is
    // perfect, and dead while the bot is missing — so it is never gated on the
    // rows above it.
    vi.stubEnv("DISCORD_BOT_TOKEN", "");
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("pass");
  });

  it("marks an invalid token as a FAIL (that one really is broken)", async () => {
    rest.fetchCurrentUser.mockResolvedValue(
      fail({ kind: "unauthorized", message: "401" }),
    );
    const check = byId((await runDiscordHealthChecks()).checks, "bot-token");
    expect(check.state).toBe("fail");
    expect(check.fix).toMatch(/Reset the bot token/i);
  });
});

// ── EVERY NON-PASS ROW CARRIES A FIX ─────────────────────────────────────────

describe("the contract every row keeps", () => {
  it("gives a specific fix on every row that is not passing", async () => {
    rest.fetchGuild.mockResolvedValue(fail({ kind: "not_found", message: "404" }));
    vi.stubEnv("DISCORD_EDITOR_ROLE_ID", "");

    const report = await runDiscordHealthChecks();
    for (const check of report.checks) {
      if (check.state === "pass") continue;
      expect(check.fix, `${check.id} has no fix`).toBeTruthy();
    }
  });

  it("uses exactly three states and nothing else", async () => {
    rest.fetchGuild.mockResolvedValue(fail({ kind: "not_found", message: "404" }));
    const report = await runDiscordHealthChecks();
    for (const check of report.checks) {
      expect(["pass", "fail", "unknown"]).toContain(check.state);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// A TRANSIENT OUTAGE IS NOT A CONFIGURATION FAULT
// ═══════════════════════════════════════════════════════════════════════════
//
// Flagged by an external review, and it had already happened to a human: an
// operator was told their bot token was dead when Discord had simply not
// answered. They pushed back ("I swear it still works"). Had they believed the
// panel they would have regenerated a WORKING credential and caused a real
// outage. Every row below used to read `fail` on an outage.

describe("only a definitive answer from Discord may fail a row", () => {
  const transient = [
    ["a thrown network error (no status at all)", { kind: "unavailable", message: "down" }],
    ["a 500 from Discord's own servers", { kind: "unavailable", message: "down", status: 500 }],
    ["a 503", { kind: "unavailable", message: "down", status: 503 }],
    ["a 429", { kind: "rate_limited", retryAfterMs: 2000, global: false, message: "429" }],
  ] as const;

  describe("guild membership", () => {
    for (const [name, failure] of transient) {
      it(`is CANNOT TELL, not FAIL, on ${name}`, async () => {
        rest.fetchGuild.mockResolvedValue(fail(failure));
        const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
        expect(check.state).toBe("unknown");
        // ⚠️ The copy matters as much as the state. A fix that says "check the
        // bot's access" on an outage sends an operator to change a setting
        // that is correct.
        expect(check.fix).toMatch(/re-run/i);
        expect(check.fix).not.toMatch(/DISCORD_/);
        expect(check.fix).not.toMatch(/check the bot's access/i);
      });
    }

    it("still FAILS a 404, which really does mean the bot is not in the server", async () => {
      rest.fetchGuild.mockResolvedValue(fail({ kind: "not_found", message: "404" }));
      expect(
        byId((await runDiscordHealthChecks()).checks, "guild-membership").state,
      ).toBe("fail");
    });

    it("still FAILS a 403, which really is a permission answer", async () => {
      rest.fetchGuild.mockResolvedValue(fail({ kind: "forbidden", message: "403" }));
      expect(
        byId((await runDiscordHealthChecks()).checks, "guild-membership").state,
      ).toBe("fail");
    });
  });

  describe("categories", () => {
    for (const [name, failure] of transient) {
      it(`is CANNOT TELL, not FAIL, on ${name}`, async () => {
        rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
          id === CAT_EDITOR ? fail(failure) : ok({ id, type: 4, name: "cat" }),
        );
        const check = byId((await runDiscordHealthChecks()).checks, "category-editor");
        expect(check.state).toBe("unknown");
        // The worst copy of the lot: this used to name the env var outright.
        expect(check.fix).toMatch(/re-run/i);
        expect(check.fix).not.toMatch(/DISCORD_EDITOR_CATEGORY_ID/);
        expect(check.fix).not.toMatch(/still exists in this server/i);
      });
    }

    it("still FAILS a 403 on a direct read (the category really does deny us)", async () => {
      rest.fetchChannel.mockImplementation(async (_t: string, id: string) =>
        id === CAT_EDITOR ? fail({ kind: "forbidden", message: "403" }) : ok({ id, type: 4 }),
      );
      expect(byId((await runDiscordHealthChecks()).checks, "category-editor").state).toBe(
        "fail",
      );
    });
  });

  it("says the request got NO ANSWER rather than implying something is broken", async () => {
    rest.fetchGuild.mockResolvedValue(fail({ kind: "unavailable", message: "down" }));
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.detail).toMatch(/could not tell/i);
    expect(check.detail).toMatch(/says nothing about the setting/i);
  });
});

// ── THE CASE MOST LIKELY TO BE UNHANDLED: A `fetch` THAT REJECTS ────────────
//
// Every test above hands the health module a pre-classified failure object.
// These drive the REAL lib/discord/rest.ts transport instead, so the rejection
// travels the whole path — fetch throws, httpRequest wraps it, classifyDiscord-
// Error turns it into `unavailable` with NO status, and health.ts decides.

describe("a global fetch that REJECTS, through the real transport", () => {
  const rejectingFetch = () =>
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));

  it("leaves the guild row CANNOT TELL", async () => {
    await useRealRest("fetchGuild");
    rejectingFetch();
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("unknown");
    expect(check.fix).not.toMatch(/DISCORD_/);
  });

  it("leaves every category row CANNOT TELL", async () => {
    await useRealRest("fetchChannel");
    rejectingFetch();
    const report = await runDiscordHealthChecks();
    for (const id of [
      "category-creator-support",
      "category-creator-editor-chat",
      "category-editor",
    ]) {
      expect(byId(report.checks, id).state, id).toBe("unknown");
    }
  });

  it("leaves the invite row CANNOT TELL", async () => {
    rejectingFetch();
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("unknown");
    expect(check.fix).toMatch(/re-run/i);
  });

  it("A TOTAL OUTAGE PRODUCES NOT ONE RED ROW", async () => {
    await useRealRest(
      "fetchCurrentUser",
      "fetchGuild",
      "fetchGuildMember",
      "fetchGuildRoles",
      "fetchChannel",
      "listGuildChannels",
    );
    rejectingFetch();

    const report = await runDiscordHealthChecks();

    const failing = report.checks.filter((c) => c.state === "fail");
    expect(failing.map((c) => c.id)).toEqual([]);
    // Local-only rows (webhook public key) do not call Discord, so they may
    // stay green. Everything that DID ask Discord must say re-run, not "change
    // this env var".
    for (const check of report.checks) {
      if (check.state === "pass") continue;
      expect(check.fix, `${check.id}`).toMatch(/re-run/i);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE COMMUNITY INVITE — the launch blocker nothing was watching
// ═══════════════════════════════════════════════════════════════════════════

describe("parseDiscordInviteCode", () => {
  it("reads every form Discord's own UI produces", () => {
    expect(parseDiscordInviteCode("https://discord.gg/yPn8EYmjAu")).toBe("yPn8EYmjAu");
    expect(parseDiscordInviteCode("https://discord.com/invite/abc123")).toBe("abc123");
    expect(parseDiscordInviteCode("https://discordapp.com/invite/abc123")).toBe("abc123");
    expect(parseDiscordInviteCode("discord.gg/abc123")).toBe("abc123");
    expect(parseDiscordInviteCode("https://www.discord.gg/abc123")).toBe("abc123");
  });

  it("ignores a query string, a fragment, a trailing slash and surrounding space", () => {
    expect(parseDiscordInviteCode("https://discord.gg/abc?event=1")).toBe("abc");
    expect(parseDiscordInviteCode("https://discord.gg/abc#x")).toBe("abc");
    expect(parseDiscordInviteCode("https://discord.gg/abc/")).toBe("abc");
    expect(parseDiscordInviteCode("  https://discord.gg/abc  ")).toBe("abc");
  });

  it("returns null for anything that is not a Discord invite", () => {
    for (const bad of [
      "",
      "not a url",
      "https://example.com/join",
      "https://discord.gg/",
      "https://example.com/discord.gg/abc",
      "https://discord.com/channels/123/456",
    ]) {
      expect(parseDiscordInviteCode(bad), bad).toBeNull();
    }
  });

  it("the built-in default parses to a code — a default that cannot resolve is dead on arrival", () => {
    expect(parseDiscordInviteCode(DEFAULT_DISCORD_COMMUNITY_INVITE_URL)).toBeTruthy();
  });

  it("the built-in default is none of the known-dead invites", () => {
    // Every code here was once the fallback and is now dead. The default sits on
    // a MANDATORY onboarding step, so reverting to any of them sends every new
    // creator to a dead link — which has already happened twice.
    //
    //   KCC4QztBh  2026-08-15 — Discord answered 50270 "Invite is expired".
    //   yPn8EYmjAu 2026-08-16 — revoked by the owner after minting a new invite.
    //
    // ⚠️ When the current default dies, ADD IT HERE. Swapping the constant
    // without pinning the corpse is how the same link came back the first time.
    const DEAD_INVITE_CODES = ["KCC4QztBh", "yPn8EYmjAu"] as const;
    const code = parseDiscordInviteCode(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
    for (const dead of DEAD_INVITE_CODES) {
      expect(code).not.toBe(dead);
      expect(DEFAULT_DISCORD_COMMUNITY_INVITE_URL).not.toContain(dead);
    }
  });
});

describe("the community invite check", () => {
  it("PASSES when it resolves to the configured server, naming it and its size", async () => {
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("pass");
    expect(check.detail).toContain("RippleUGC");
    expect(check.detail).toContain("48 members");
    expect(check.detail).toMatch(/never expires/i);
    expect(check.fix).toBeUndefined();
  });

  it("reads it UNAUTHENTICATED — the bot token is never sent to the public endpoint", async () => {
    const fetchMock = stubFetch(HEALTHY_INVITE);
    await runDiscordHealthChecks();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    // Derived, never a literal: this asserted the invite code by hand and broke
    // the day the default was rotated (2026-08-16) — a test failing for a reason
    // that has nothing to do with what it checks. What matters here is that the
    // request is UNAUTHENTICATED, not which invite it happens to read.
    expect(url).toContain(
      `/invites/${parseDiscordInviteCode(DEFAULT_DISCORD_COMMUNITY_INVITE_URL)}`,
    );
    expect(url).toContain("with_counts=true");
    expect(init?.method).toBe("GET");
    expect(JSON.stringify(init?.headers ?? {})).not.toContain(BOT_TOKEN);
    expect(JSON.stringify(init ?? {})).not.toMatch(/authorization/i);
  });

  it("FAILS an EXPIRED invite (Discord code 50270) and says onboarding is blocked", async () => {
    stubFetch({ code: 50270, message: "Invite is expired." }, 404);
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/EXPIRED/);
    expect(check.detail).toMatch(/MANDATORY onboarding/i);
    expect(check.fix).toMatch(/Expire after: Never/);
    expect(check.fix).toMatch(/Max uses: No limit/);
    expect(check.fix).toMatch(/DISCORD_COMMUNITY_INVITE_URL/);
    expect(check.fix).toMatch(/FALLBACK ONLY/);
  });

  it("FAILS an UNKNOWN invite (code 10006) — deleted, revoked, or never existed", async () => {
    stubFetch({ code: 10006, message: "Unknown Invite" }, 404);
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/does not recognise this invite/i);
    expect(check.detail).toMatch(/10006/);
  });

  it("FAILS an invite that leads to a DIFFERENT server, with its own message", async () => {
    // Nastier than expiry: the creator joins SUCCESSFULLY, into the wrong
    // place, so nothing looks broken while every check keeps missing them.
    stubFetch({
      code: "yPn8EYmjAu",
      guild: { id: "999999999999999999", name: "Some Other Server" },
      approximate_member_count: 4,
    });
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/DIFFERENT SERVER/);
    expect(check.detail).toContain("Some Other Server");
    expect(check.detail).toContain(GUILD);
    expect(check.detail).toMatch(/JOIN SUCCESSFULLY/);
    expect(check.detail).not.toMatch(/EXPIRED/);
  });

  it("FAILS a configured URL that holds no invite code at all", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_INVITE_URL", "https://example.com/come-say-hi");
    const fetchMock = stubFetch(HEALTHY_INVITE);
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("fail");
    expect(check.detail).toMatch(/holds no Discord invite code/i);
    // Definitively malformed — no point asking Discord.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is CANNOT TELL on a 429, and marks the whole run rate limited", async () => {
    stubFetch({ message: "You are being rate limited.", retry_after: 2 }, 429);
    const report = await runDiscordHealthChecks();
    expect(byId(report.checks, "community-invite").state).toBe("unknown");
    expect(report.rateLimited).toBe(true);
  });

  it("is CANNOT TELL on a 500, never a failure of the link", async () => {
    stubFetch({ message: "500: Internal Server Error" }, 500);
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("unknown");
    expect(check.detail).toMatch(/error on Discord's side/i);
    expect(check.fix).toMatch(/re-run/i);
  });

  it("names DISCORD_COMMUNITY_INVITE_URL as the source when it is set", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_INVITE_URL", "https://discord.gg/rotated");
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.detail).toMatch(/comes from DISCORD_COMMUNITY_INVITE_URL/);
    expect(check.detail).not.toMatch(/built-in default/);
  });

  it("names the BUILT-IN DEFAULT as the source when the env var is not set", async () => {
    // "It works on my machine" here is entirely a question of which one was
    // read, so the row always says which.
    vi.stubEnv("DISCORD_COMMUNITY_INVITE_URL", "");
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.detail).toMatch(/built-in default/);
    expect(check.detail).toMatch(/is NOT set in this environment/);
  });

  it("warns in the detail when the invite has an expiry date", async () => {
    stubFetch({ ...HEALTHY_INVITE, expires_at: "2026-08-22T00:00:00+00:00" });
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("pass");
    expect(check.detail).toMatch(/EXPIRES on 2026-08-22/);
  });

  it("is CANNOT TELL when there is no guild id to compare against", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "");
    const check = byId((await runDiscordHealthChecks()).checks, "community-invite");
    expect(check.state).toBe("unknown");
    expect(check.detail).toMatch(/nothing to check it against/i);
  });

  it("never puts the bot token in the invite row", async () => {
    stubFetch({ code: 50270, message: "Invite is expired." }, 404);
    const report = await runDiscordHealthChecks();
    expect(JSON.stringify(byId(report.checks, "community-invite"))).not.toContain(BOT_TOKEN);
  });
});

describe("bot can remove members (Kick Members)", () => {
  const rolesWith = (everyone: string, bot: string) =>
    healthyRoles().map((r) => (r.id === GUILD ? { ...r, permissions: everyone } : r.id === ROLE_BOT ? { ...r, permissions: bot } : r));

  it("passes when the bot's own role holds Kick Members", async () => {
    expect(byId((await runDiscordHealthChecks()).checks, "bot-kick-members").state).toBe("pass");
  });

  it("passes on Administrator alone", async () => {
    rest.fetchGuildRoles.mockResolvedValue(ok(rolesWith("0", ADMIN)));
    expect(byId((await runDiscordHealthChecks()).checks, "bot-kick-members").state).toBe("pass");
  });

  it("passes when only @everyone holds it", async () => {
    rest.fetchGuildRoles.mockResolvedValue(ok(rolesWith(KICK, "0")));
    expect(byId((await runDiscordHealthChecks()).checks, "bot-kick-members").state).toBe("pass");
  });

  it("FAILS, with the fix, when neither @everyone nor the bot's roles hold it", async () => {
    rest.fetchGuildRoles.mockResolvedValue(ok(rolesWith("0", "1024")));
    const check = byId((await runDiscordHealthChecks()).checks, "bot-kick-members");
    expect(check.state).toBe("fail");
    expect(check.fix).toContain("Kick Members");
  });

  it("ignores Kick Members held by a role the bot does not wear", async () => {
    rest.fetchGuildRoles.mockResolvedValue(
      ok(rolesWith("0", "0").map((r) => (r.id === ROLE_ADMIN ? { ...r, permissions: KICK } : r))),
    );
    expect(byId((await runDiscordHealthChecks()).checks, "bot-kick-members").state).toBe("fail");
  });

  it("cannot tell when the roles could not be read", async () => {
    rest.fetchGuildRoles.mockResolvedValue(fail({ kind: "unavailable", message: "down" }));
    expect(byId((await runDiscordHealthChecks()).checks, "bot-kick-members").state).toBe("unknown");
  });

  it("is not reported at all when BOTH removal rules are off", async () => {
    vi.stubEnv("DISCORD_FREE_TIER_REVOKE", "off");
    vi.stubEnv("DISCORD_UNLINKED_REVOKE", "off");
    const { checks } = await runDiscordHealthChecks();
    expect(checks.some((c) => c.id === "bot-kick-members")).toBe(false);
  });

  it.each([
    ["free-tier off, unlinked on", "off", "dry-run"],
    ["free-tier on, unlinked off", "dry-run", "off"],
  ])("still runs when only one rule is off (%s)", async (_label, free, unlinked) => {
    vi.stubEnv("DISCORD_FREE_TIER_REVOKE", free);
    vi.stubEnv("DISCORD_UNLINKED_REVOKE", unlinked);
    const { checks } = await runDiscordHealthChecks();
    expect(checks.some((c) => c.id === "bot-kick-members")).toBe(true);
  });
});
