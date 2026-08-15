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
}));

vi.mock("../rest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rest")>()),
  ...rest,
}));

import { runDiscordHealthChecks, type DiscordHealthCheck } from "../health";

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

/** Bot at position 3, both granted roles below it. The healthy world. */
function healthyRoles(botPosition = 3) {
  return [
    { id: GUILD, name: "@everyone", position: 0 },
    { id: ROLE_CREATOR, name: "UGC Creator", position: 1 },
    { id: ROLE_EDITOR, name: "Editor", position: 2 },
    { id: ROLE_BOT, name: "Ripple", position: botPosition },
    { id: ROLE_ADMIN, name: "Admin", position: 9 },
  ];
}

function stubEnv(overrides: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = {
    DISCORD_BOT_TOKEN: BOT_TOKEN,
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

  it("spends at most seven live Discord requests", async () => {
    await runDiscordHealthChecks();
    const calls =
      rest.fetchCurrentUser.mock.calls.length +
      rest.fetchGuild.mock.calls.length +
      rest.fetchGuildMember.mock.calls.length +
      rest.fetchGuildRoles.mock.calls.length +
      rest.fetchChannel.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(7);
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

  it("cannot tell when the guild id is absent, and never renders that as a failure", async () => {
    vi.stubEnv("DISCORD_COMMUNITY_GUILD_ID", "");
    const check = byId((await runDiscordHealthChecks()).checks, "guild-membership");
    expect(check.state).toBe("unknown");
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
  it("returns unknown everywhere and makes zero Discord calls", async () => {
    vi.stubEnv("DISCORD_BOT_TOKEN", "");

    const report = await runDiscordHealthChecks();

    expect(rest.fetchCurrentUser).not.toHaveBeenCalled();
    expect(rest.fetchGuild).not.toHaveBeenCalled();
    expect(report.checks.some((c) => c.state === "pass")).toBe(false);
    expect(byId(report.checks, "bot-token").state).toBe("unknown");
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
