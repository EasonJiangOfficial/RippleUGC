/**
 * scripts/register-discord-commands — the decision core of the one script that
 * mutates a live third-party surface.
 *
 * The PUT this script makes is a BULK OVERWRITE: it replaces the entire slash
 * command set for the scope it targets. So the only property worth guarding is
 * the negative one — **no argv reaches `kind: "execute"` unless a human asked
 * for it in so many words.** Everything else here exists to keep that claim
 * honest: dry-run is what a bare invocation does, `--execute` is the only way
 * past it, `--dry-run` wins a contradictory command line, and `--global` needs
 * a second word.
 *
 * `planRegistration` is pure (argv + env in, plan out) precisely so this file
 * can assert all of that without a token, a network, or a process exit. The
 * module-level `main()` is guarded on argv[1], so importing it here registers
 * nothing.
 */
import { describe, it, expect } from "vitest";
import {
  planRegistration,
  type RegistrationPlan,
} from "../register-discord-commands";

/** A refusal has no URL — reading one off it should fail the test, not throw TS. */
function urlOf(plan: RegistrationPlan): string {
  if (plan.kind === "refuse") {
    throw new Error(`expected a plan with a URL, got a refusal: ${plan.message}`);
  }
  return plan.url;
}

const APP = "111111111111111111";
const GUILD = "222222222222222222";
const TOKEN = "bot-token-not-a-real-one";

const FULL_ENV = {
  DISCORD_APP_ID: APP,
  DISCORD_BOT_TOKEN: TOKEN,
  DISCORD_GUILD_ID: GUILD,
};

describe("nothing is sent to Discord without --execute", () => {
  it("a bare invocation is a DRY RUN, even with every credential set", () => {
    // The whole point: the command someone types from memory cannot mutate
    // anything. Full credentials present and it still does not fire.
    expect(planRegistration([], FULL_ENV).kind).toBe("dry-run");
  });

  it("--global alone is still a dry run", () => {
    expect(planRegistration(["--global"], FULL_ENV).kind).toBe("dry-run");
  });

  it("--dry-run beats --execute when both are passed", () => {
    // Of the two readings of a contradictory command line, only one of them
    // can bulk-overwrite a live application. Take the other one.
    expect(
      planRegistration(["--execute", "--dry-run"], FULL_ENV).kind,
    ).toBe("dry-run");
  });

  it("the guard can actually fail — --execute with full credentials DOES execute", () => {
    // A safety test that cannot reach the unsafe branch proves nothing.
    const plan = planRegistration(["--execute"], FULL_ENV);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.botToken).toBe(TOKEN);
  });
});

describe("the URL it would PUT is exact, and printed on both paths", () => {
  it("guild-scoped by default", () => {
    expect(urlOf(planRegistration([], FULL_ENV))).toBe(
      `https://discord.com/api/v10/applications/${APP}/guilds/${GUILD}/commands`,
    );
  });

  it("global with --global", () => {
    expect(urlOf(planRegistration(["--global"], FULL_ENV))).toBe(
      `https://discord.com/api/v10/applications/${APP}/commands`,
    );
  });

  it("DISCORD_CLIENT_ID stands in for DISCORD_APP_ID", () => {
    // Discord's portal calls it "Application ID"; this repo's other Discord
    // env is CLIENT_ID. Accepting both is why the owner does not have to add a
    // duplicate variable that holds the same snowflake.
    const plan = planRegistration([], {
      DISCORD_CLIENT_ID: APP,
      DISCORD_BOT_TOKEN: TOKEN,
      DISCORD_GUILD_ID: GUILD,
    });
    expect(urlOf(plan)).toContain(`/applications/${APP}/`);
  });

  it("renders NAMED placeholders instead of a broken URL when env is empty", () => {
    // A dry run with nothing configured is the most common first invocation.
    // It must still show the shape, and name what is missing.
    const plan = planRegistration([], {});
    expect(plan.kind).toBe("dry-run");
    if (plan.kind !== "dry-run") return;
    expect(plan.url).toBe(
      "https://discord.com/api/v10/applications/<DISCORD_APP_ID>/guilds/<DISCORD_GUILD_ID>/commands",
    );
    expect(plan.missing).toEqual([
      "DISCORD_APP_ID (or DISCORD_CLIENT_ID)",
      "DISCORD_BOT_TOKEN",
      "DISCORD_GUILD_ID",
    ]);
  });

  it("never leaks the bot token into the URL", () => {
    const plan = planRegistration(["--execute"], FULL_ENV);
    expect(plan.kind).toBe("execute");
    if (plan.kind !== "execute") return;
    expect(plan.url).not.toContain(TOKEN);
  });
});

describe("--execute refuses loudly, naming every missing variable at once", () => {
  it.each([
    ["DISCORD_APP_ID (or DISCORD_CLIENT_ID)", { ...FULL_ENV, DISCORD_APP_ID: undefined }],
    ["DISCORD_BOT_TOKEN", { ...FULL_ENV, DISCORD_BOT_TOKEN: undefined }],
    ["DISCORD_GUILD_ID", { ...FULL_ENV, DISCORD_GUILD_ID: undefined }],
  ])("names %s when it is the one that is missing", (name, env) => {
    const plan = planRegistration(["--execute"], env);
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.message).toContain(name);
  });

  it("names ALL of them in one run, not one per re-run", () => {
    const plan = planRegistration(["--execute"], {});
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.message).toContain("DISCORD_APP_ID");
    expect(plan.message).toContain("DISCORD_BOT_TOKEN");
    expect(plan.message).toContain("DISCORD_GUILD_ID");
  });

  it("--global does not need DISCORD_GUILD_ID (there is no guild)", () => {
    const plan = planRegistration(["--execute", "--global", "--yes"], {
      DISCORD_APP_ID: APP,
      DISCORD_BOT_TOKEN: TOKEN,
    });
    expect(plan.kind).toBe("execute");
  });
});

describe("--global needs a second confirmation", () => {
  it("refuses --execute --global without --yes", () => {
    const plan = planRegistration(["--execute", "--global"], FULL_ENV);
    expect(plan.kind).toBe("refuse");
    if (plan.kind !== "refuse") return;
    expect(plan.message).toContain("--yes");
  });

  it("proceeds with --execute --global --yes", () => {
    expect(
      planRegistration(["--execute", "--global", "--yes"], FULL_ENV).kind,
    ).toBe("execute");
  });

  it("--yes ALONE is not enough — it never implies --execute", () => {
    expect(planRegistration(["--yes"], FULL_ENV).kind).toBe("dry-run");
    expect(planRegistration(["--yes", "--global"], FULL_ENV).kind).toBe("dry-run");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
/**
 * ⛔ `/paid` MUST NOT LEAVE THE RIPPLE SERVER.
 *
 * Owner, 2026-08-14: *"remind and note are on community and brand side only and
 * those work, /paid is only for the ripple ugc discord server"*.
 *
 * A PUT is a bulk overwrite of ONE target's whole set, so "which commands" and
 * "which guild" are one decision. The failure this guards is publishing a
 * payout-settlement command into every brand and community the bot is in — and
 * the second failure, just as real, is REGRESSING `/remind` and `/note`, which
 * work today and are the reason the default path must stay untouched.
 */
describe("--ripple registers /paid, into the Ripple server, and nowhere else", () => {
  const RIPPLE_GUILD = "1521288715736055808";
  const BRAND_GUILD = "777777777777777777";
  const env = {
    DISCORD_APP_ID: "app_1",
    DISCORD_BOT_TOKEN: "bot_1",
    DISCORD_GUILD_ID: BRAND_GUILD,
    DISCORD_COMMUNITY_GUILD_ID: RIPPLE_GUILD,
  };

  it("sends ONLY /paid", () => {
    const plan = planRegistration(["--ripple"], env);
    if (plan.kind === "refuse") throw new Error("unreachable");
    expect(plan.definitions.map((d) => d.name)).toEqual(["paid"]);
  });

  it("targets DISCORD_COMMUNITY_GUILD_ID, NOT the brand DISCORD_GUILD_ID", () => {
    // Two variables on purpose: sharing one is how /paid eventually lands in a
    // brand's server.
    const plan = planRegistration(["--ripple"], env);
    if (plan.kind === "refuse") throw new Error("unreachable");
    expect(plan.url).toContain(`/guilds/${RIPPLE_GUILD}/commands`);
    expect(plan.url).not.toContain(BRAND_GUILD);
    expect(plan.scope).toContain("ONLY");
  });

  it("⛔ NO FLAG COMBINATION PUBLISHES /paid GLOBALLY", () => {
    for (const argv of [
      ["--ripple", "--global"],
      ["--ripple", "--global", "--yes", "--execute"],
      ["--global", "--ripple", "--execute"],
    ]) {
      const plan = planRegistration(argv, env);
      expect(plan.kind, argv.join(" ")).toBe("refuse");
    }
  });

  it("names the RIGHT missing variable when the Ripple guild is unset", () => {
    const plan = planRegistration(["--ripple"], {
      ...env,
      DISCORD_COMMUNITY_GUILD_ID: undefined,
    });
    if (plan.kind !== "dry-run") throw new Error("unreachable");
    expect(plan.missing).toContain("DISCORD_COMMUNITY_GUILD_ID");
    // …and not the one that IS set.
    expect(plan.missing).not.toContain("DISCORD_GUILD_ID");
  });

  it("is DRY-RUN by default, exactly like every other mode", () => {
    expect(planRegistration(["--ripple"], env).kind).toBe("dry-run");
  });

  // ── AND THE HALF THAT MUST NOT MOVE ─────────────────────────────────────
  it("⚠️ THE DEFAULT PATH IS UNCHANGED — /remind and /note still register as they did", () => {
    const plan = planRegistration([], env);
    if (plan.kind === "refuse") throw new Error("unreachable");
    // The working commands, at the working target.
    expect(plan.definitions.map((d) => d.name)).toEqual([
      "remind",
      "note",
      "goal",
      "trending",
    ]);
    expect(plan.url).toContain(`/guilds/${BRAND_GUILD}/commands`);
    // ⛔ AND /paid IS NOT AMONG THEM. This is the assertion that fails if
    // somebody "tidies up" by merging the two arrays.
    expect(plan.definitions.map((d) => d.name)).not.toContain("paid");
  });

  it("a GLOBAL registration still carries only the brand/community set", () => {
    const plan = planRegistration(["--global"], env);
    if (plan.kind === "refuse") throw new Error("unreachable");
    expect(plan.definitions.map((d) => d.name)).not.toContain("paid");
  });
});
