/**
 * lib/discord/community-config — the fail-closed gate on BOTH Discord features.
 *
 * The property under test is uncomfortable but correct: in every environment
 * that exists today these variables are UNSET, so `configured: false` is the
 * normal answer and the features must be inert. What must never happen is a
 * half-configured deployment quietly doing half the job — provisioning
 * channels with no staff access, or letting auto-editing through because a
 * lookup could not be attempted.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  getDiscordMembershipConfig,
  getDiscordProvisioningConfig,
  missingDiscordMembershipEnvVars,
  discordCommunityInviteUrl,
  parseSnowflakeList,
  isSnowflake,
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  DISCORD_MEMBERSHIP_ENV_VARS,
  DISCORD_PROVISIONING_ENV_VARS,
  discordEditorRoleId,
  discordEditorCategoryId,
  discordOwnerAlertChannelId,
  discordOwnerUserId,
} from "../community-config";

const ALL_NAMES = [
  ...DISCORD_PROVISIONING_ENV_VARS,
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
  "DISCORD_COMMUNITY_INVITE_URL",
  "DISCORD_APP_ID",
  "DISCORD_CLIENT_ID",
] as const;

const GUILD = "111111111111111111";
const ROLE = "333333333333333333";

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const n of ALL_NAMES) {
    saved[n] = process.env[n];
    delete process.env[n];
  }
});

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("membership config", () => {
  it("is NOT configured with nothing set, and names every missing variable", () => {
    const cfg = getDiscordMembershipConfig();
    expect(cfg.configured).toBe(false);
    if (cfg.configured) throw new Error("unreachable");
    expect(cfg.missing).toEqual(["DISCORD_BOT_TOKEN", "DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("treats a whitespace-only value as missing (the half-deployment shape)", () => {
    process.env.DISCORD_BOT_TOKEN = "   ";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    expect(missingDiscordMembershipEnvVars()).toEqual(["DISCORD_BOT_TOKEN"]);
  });

  it("treats a NON-SNOWFLAKE guild id as missing rather than pasting it into a URL", () => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_COMMUNITY_GUILD_ID = "my-server";
    const cfg = getDiscordMembershipConfig();
    expect(cfg.configured).toBe(false);
    if (cfg.configured) throw new Error("unreachable");
    expect(cfg.missing).toEqual(["DISCORD_COMMUNITY_GUILD_ID"]);
  });

  it("resolves when both are set", () => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
    const cfg = getDiscordMembershipConfig();
    expect(cfg.configured).toBe(true);
    if (!cfg.configured) throw new Error("unreachable");
    expect(cfg.value).toEqual({ botToken: "tok", guildId: GUILD });
  });

  it("trims surrounding whitespace off a real value", () => {
    process.env.DISCORD_BOT_TOKEN = "  tok  ";
    process.env.DISCORD_COMMUNITY_GUILD_ID = ` ${GUILD} `;
    const cfg = getDiscordMembershipConfig();
    if (!cfg.configured) throw new Error("expected configured");
    expect(cfg.value.guildId).toBe(GUILD);
    expect(cfg.value.botToken).toBe("tok");
  });
});

describe("provisioning config", () => {
  beforeEach(() => {
    process.env.DISCORD_BOT_TOKEN = "tok";
    process.env.DISCORD_COMMUNITY_GUILD_ID = GUILD;
  });

  it("REFUSES with no staff roles — a private channel nobody staffs is useless", () => {
    const cfg = getDiscordProvisioningConfig();
    expect(cfg.configured).toBe(false);
    if (cfg.configured) throw new Error("unreachable");
    expect(cfg.missing).toEqual(["DISCORD_COMMUNITY_STAFF_ROLE_IDS"]);
  });

  it("REFUSES when the staff list parses to zero usable ids", () => {
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = "@Staff, <@&oops>, ,";
    const cfg = getDiscordProvisioningConfig();
    expect(cfg.configured).toBe(false);
  });

  it("resolves with a staff list, defaulting the optional pieces to null", () => {
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = ROLE;
    const cfg = getDiscordProvisioningConfig();
    if (!cfg.configured) throw new Error("expected configured");
    expect(cfg.value.staffRoleIds).toEqual([ROLE]);
    expect(cfg.value.creatorSupportCategoryId).toBeNull();
    expect(cfg.value.botUserId).toBeNull();
  });

  it("picks up the optional category and the bot's own id", () => {
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = ROLE;
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = "666666666666666666";
    process.env.DISCORD_APP_ID = "555555555555555555";
    const cfg = getDiscordProvisioningConfig();
    if (!cfg.configured) throw new Error("expected configured");
    expect(cfg.value.creatorSupportCategoryId).toBe("666666666666666666");
    expect(cfg.value.botUserId).toBe("555555555555555555");
  });

  it("falls back to DISCORD_CLIENT_ID for the bot user id", () => {
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = ROLE;
    process.env.DISCORD_CLIENT_ID = "555555555555555555";
    const cfg = getDiscordProvisioningConfig();
    if (!cfg.configured) throw new Error("expected configured");
    expect(cfg.value.botUserId).toBe("555555555555555555");
  });

  it("ignores a non-snowflake category rather than 400-ing every channel create", () => {
    process.env.DISCORD_COMMUNITY_STAFF_ROLE_IDS = ROLE;
    process.env.DISCORD_COMMUNITY_MEMBER_CATEGORY_ID = "Creators";
    const cfg = getDiscordProvisioningConfig();
    if (!cfg.configured) throw new Error("expected configured");
    expect(cfg.value.creatorSupportCategoryId).toBeNull();
  });

  it("reports the membership variables too when they are ALSO missing", () => {
    delete process.env.DISCORD_BOT_TOKEN;
    const cfg = getDiscordProvisioningConfig();
    expect(cfg.configured).toBe(false);
    if (cfg.configured) throw new Error("unreachable");
    expect(cfg.missing).toEqual([
      "DISCORD_BOT_TOKEN",
      "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
    ]);
  });

  it("requires a superset of the membership variables", () => {
    for (const name of DISCORD_MEMBERSHIP_ENV_VARS) {
      expect(DISCORD_PROVISIONING_ENV_VARS).toContain(name);
    }
  });
});

describe("parseSnowflakeList", () => {
  it("splits, trims, and de-duplicates", () => {
    expect(parseSnowflakeList(` ${ROLE} , ${ROLE},444444444444444444 `)).toEqual([
      ROLE,
      "444444444444444444",
    ]);
  });

  it("drops anything that is not a bare decimal id", () => {
    expect(parseSnowflakeList("@Staff,<@&333333333333333333>,abc,,12")).toEqual([]);
  });

  it("returns an empty array for null/undefined/empty", () => {
    expect(parseSnowflakeList(null)).toEqual([]);
    expect(parseSnowflakeList(undefined)).toEqual([]);
    expect(parseSnowflakeList("")).toEqual([]);
  });
});

describe("isSnowflake", () => {
  it("accepts 17-19 digit ids", () => {
    expect(isSnowflake("123456789012345678")).toBe(true);
    expect(isSnowflake("1234567890123456789")).toBe(true);
  });
  it("rejects short ids, mentions, and non-strings", () => {
    expect(isSnowflake("123")).toBe(false);
    expect(isSnowflake("<@&123456789012345678>")).toBe(false);
    expect(isSnowflake(12345678901234567 as unknown)).toBe(false);
    expect(isSnowflake(null)).toBe(false);
  });
});

describe("invite url", () => {
  it("defaults to the same link the sidebar Join Discord card uses", () => {
    expect(discordCommunityInviteUrl()).toBe(DEFAULT_DISCORD_COMMUNITY_INVITE_URL);
  });
  it("is overridable without a redeploy", () => {
    process.env.DISCORD_COMMUNITY_INVITE_URL = "https://discord.gg/rotated";
    expect(discordCommunityInviteUrl()).toBe("https://discord.gg/rotated");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * THE EDITOR + OWNER-ALERT IDS (owner 2026-08-14).
 *
 * Same contract as everything above: absent, blank and whitespace-only are all
 * "not configured", and a value that is not a snowflake counts as MISSING
 * rather than being passed to Discord as a path segment. That last rule is what
 * stops `#owner-alerts` (a channel NAME, pasted from the client) becoming a URL
 * the bot posts a PayPal address to.
 */
describe("the editor and owner-alert ids", () => {
  const KEYS = [
    "DISCORD_EDITOR_ROLE_ID",
    "DISCORD_EDITOR_CATEGORY_ID",
    "DISCORD_OWNER_ALERT_CHANNEL_ID",
    "DISCORD_OWNER_USER_ID",
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k] as string;
    }
  });

  it("is null when unset, blank, or whitespace-only", () => {
    expect(discordEditorRoleId()).toBeNull();
    expect(discordEditorCategoryId()).toBeNull();
    expect(discordOwnerAlertChannelId()).toBeNull();
    expect(discordOwnerUserId()).toBeNull();

    for (const k of KEYS) process.env[k] = "   ";
    expect(discordEditorRoleId()).toBeNull();
    expect(discordEditorCategoryId()).toBeNull();
    expect(discordOwnerAlertChannelId()).toBeNull();
    expect(discordOwnerUserId()).toBeNull();
  });

  it("REFUSES a non-snowflake rather than handing it to Discord", () => {
    // The realistic paste: a channel name, a role mention, a URL fragment.
    for (const bad of ["#owner-alerts", "<@&123>", "abc", "123", "https://discord.com/x"]) {
      for (const k of KEYS) process.env[k] = bad;
      expect(discordEditorRoleId(), bad).toBeNull();
      expect(discordEditorCategoryId(), bad).toBeNull();
      expect(discordOwnerAlertChannelId(), bad).toBeNull();
      expect(discordOwnerUserId(), bad).toBeNull();
    }
  });

  it("reads a real snowflake, trimmed", () => {
    for (const k of KEYS) process.env[k] = "  111111111111111111  ";
    expect(discordEditorRoleId()).toBe("111111111111111111");
    expect(discordEditorCategoryId()).toBe("111111111111111111");
    expect(discordOwnerAlertChannelId()).toBe("111111111111111111");
    expect(discordOwnerUserId()).toBe("111111111111111111");
  });

  it("⛔ HAS NO DEFAULT — unlike the invite url, which does", () => {
    // The invite link is public and safe to default. A channel that will
    // receive a PayPal address is not, so there is deliberately no
    // `DEFAULT_DISCORD_OWNER_ALERT_CHANNEL_ID` to fall back to.
    expect(discordCommunityInviteUrl().length).toBeGreaterThan(0);
    expect(discordOwnerAlertChannelId()).toBeNull();
  });

  it("does NOT become a precondition for the existing provisioning feature", () => {
    // The support/editing channels must keep working on a deployment that has
    // not created an editor role yet. This is an additive upgrade, not a new
    // requirement.
    expect([...DISCORD_PROVISIONING_ENV_VARS]).not.toContain("DISCORD_EDITOR_ROLE_ID");
    expect([...DISCORD_PROVISIONING_ENV_VARS]).not.toContain("DISCORD_EDITOR_CATEGORY_ID");
    expect([...DISCORD_MEMBERSHIP_ENV_VARS]).not.toContain("DISCORD_OWNER_ALERT_CHANNEL_ID");
  });
});
