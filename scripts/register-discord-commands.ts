/**
 * scripts/register-discord-commands.ts — publish the slash-command surface to
 * Discord. RUN BY A HUMAN, NEVER BY THE APP.
 *
 * Nothing in the running application registers commands: registration is a
 * one-off administrative act with a global blast radius (a bad PUT deletes
 * every command on the application for every guild), and it needs the bot
 * token, which the web app has no reason to hold for this purpose. So it lives
 * here, is invoked by hand, and prints exactly what it is about to do.
 *
 * ⚠️ IF THE COMMANDS DO NOT APPEAR IN DISCORD'S PICKER, THIS SCRIPT IS WHY.
 * Implementing a handler does not make a command exist. Discord only offers a
 * slash command to a user if it has been REGISTERED against the application.
 * That has never happened automatically and never will — see
 * lib/discord/commands/__tests__/no-runtime-registration.guard.test.ts.
 *
 * ─── USAGE ──────────────────────────────────────────────────────────────────
 *   # 1. See exactly what would be sent, and where. THIS IS THE DEFAULT.
 *   npx dotenv -e .env.local -- npx tsx scripts/register-discord-commands.ts
 *
 *   # 2. Do it for real — instant, one server. `--execute` is required.
 *   DISCORD_GUILD_ID=<your server id> npx dotenv -e .env.local -- \
 *     npx tsx scripts/register-discord-commands.ts --execute
 *
 *   # 3. Global (every server the bot is in), up to ~1 hour to propagate.
 *   npx dotenv -e .env.local -- \
 *     npx tsx scripts/register-discord-commands.ts --execute --global --yes
 *
 *   # 4. `/paid` ONLY, into the RIPPLE UGC SERVER ONLY. Separate on purpose.
 *   npx dotenv -e .env.local -- \
 *     npx tsx scripts/register-discord-commands.ts --ripple --execute
 *
 * ─── ⛔ WHY `--ripple` IS A SEPARATE MODE AND NOT ANOTHER ENTRY IN THE ARRAY ─
 * Owner, 2026-08-14: *"remind and note are on community and brand side only and
 * those work, /paid is only for the ripple ugc discord server"*.
 *
 * A PUT is a BULK OVERWRITE of one target's whole command set, so "which
 * commands" and "which guild" are the same decision. `/remind` and `/note` are
 * registered against BRAND and COMMUNITY guilds and WORK TODAY; `/paid` settles
 * payouts and must exist in exactly one server. Putting them in one array would
 * either publish `/paid` to every brand and community, or drop `/remind` and
 * `/note` from the servers that use them. So the modes are separate, the
 * default path is byte-for-byte what it was, and `--ripple`:
 *   · sends `RIPPLE_ONLY_COMMAND_DEFINITIONS` (just `/paid`),
 *   · targets DISCORD_COMMUNITY_GUILD_ID — the Ripple guild, NOT the general
 *     DISCORD_GUILD_ID the default mode uses, so the two cannot be confused,
 *   · and REFUSES `--global` outright. There is no flag combination that
 *     publishes `/paid` everywhere.
 *
 * ⚠️ AND REGISTRATION IS STILL NOT AUTHORISATION. lib/discord/commands/paid.ts
 * re-checks the guild, the caller's Ripple admin rights and the channel mapping
 * on every call, so a mis-registration cannot make the command effective
 * anywhere. This mode controls the picker, nothing more.
 *
 * DRY-RUN IS THE DEFAULT, and that is deliberate: this is a bulk overwrite of a
 * third-party surface, so the flagless invocation — the one someone types from
 * memory, or an agent runs while exploring — must not be able to mutate
 * anything. Going live takes an explicit `--execute`.
 *
 * GUILD-SCOPED FIRST is not a preference, it is the safe order: guild commands
 * appear the instant the PUT returns, so a typo is visible in seconds instead
 * of an hour, and the blast radius is one server. Promote to `--global` only
 * once the guild copy behaves. (Registering BOTH leaves duplicate entries in
 * the picker for that guild — remove the guild copy afterwards by re-running
 * the guild form with an empty definition list, or just leave it, since the
 * guild copy shadows the global one.)
 *
 * PUT REPLACES THE WHOLE SET — this is a bulk overwrite, so the array in
 * lib/discord/commands/definitions.ts must always be the COMPLETE surface. That
 * is also why the definitions live in lib/ and not here: the runtime dispatcher
 * reads the same constants, so a command can never be registered under a name
 * the handler does not answer to.
 *
 * SAFETY: dry-run by default, `--global` needs a second confirmation (`--yes`),
 * every missing credential is named before anything is sent, and the exact URL
 * is printed on both paths. There is no delete mode.
 */
import {
  DISCORD_COMMAND_DEFINITIONS,
  RIPPLE_ONLY_COMMAND_DEFINITIONS,
  type DiscordCommandDefinition,
} from "@/lib/discord/commands/definitions";

const DISCORD_API = "https://discord.com/api/v10";

/**
 * Only the variables this script reads. Passed in so the plan stays pure.
 *
 * The index signature is what lets `process.env` (a `ProcessEnv`, all of whose
 * keys are optional) be passed directly — without it TypeScript's weak-type
 * check rejects the call, since an all-optional target shares no *required*
 * property with anything.
 */
export interface RegistrationEnv {
  readonly DISCORD_APP_ID?: string;
  readonly DISCORD_CLIENT_ID?: string;
  readonly DISCORD_BOT_TOKEN?: string;
  readonly DISCORD_GUILD_ID?: string;
  /** The RIPPLE UGC server. `--ripple` targets this and only this. */
  readonly DISCORD_COMMUNITY_GUILD_ID?: string;
  readonly [key: string]: string | undefined;
}

/**
 * What this invocation will do. Computed BEFORE any I/O so the decision is
 * testable without a network, a token, or a process exit.
 *
 * `dry-run` still carries the URL — printing the payload without the
 * destination hides half of what a reviewer needs to check. When a credential
 * is missing the URL is rendered with a `<NAMED_PLACEHOLDER>` and the variable
 * is listed in `missing`, so the shape is still inspectable with no secrets set.
 */
export type RegistrationPlan =
  | {
      readonly kind: "dry-run";
      readonly url: string;
      readonly scope: string;
      readonly missing: readonly string[];
      /** WHICH set this invocation would send. See `--ripple` above. */
      readonly definitions: readonly DiscordCommandDefinition[];
    }
  | {
      readonly kind: "execute";
      readonly url: string;
      readonly scope: string;
      readonly botToken: string;
      readonly definitions: readonly DiscordCommandDefinition[];
    }
  | { readonly kind: "refuse"; readonly message: string };

/**
 * Decide what to do. Pure: argv + env in, plan out. No process.env, no exit.
 *
 * `--dry-run` beats `--execute` if both are passed — of the two readings of a
 * contradictory command line, only one of them can send a bulk overwrite to a
 * live application.
 */
export function planRegistration(
  argv: readonly string[],
  env: RegistrationEnv,
): RegistrationPlan {
  const ripple = argv.includes("--ripple");
  const global = argv.includes("--global");
  const execute = argv.includes("--execute") && !argv.includes("--dry-run");

  // ⛔ NO FLAG COMBINATION PUBLISHES `/paid` EVERYWHERE. Checked before
  // anything else so it cannot be reached past a missing-credential message.
  if (ripple && global) {
    return {
      kind: "refuse",
      message:
        "--ripple and --global are contradictory. /paid settles payouts and belongs " +
        "in the Ripple UGC server ONLY; --global would put it in front of every brand " +
        "and community this bot is in. Nothing was sent to Discord.",
    };
  }

  const appId = env.DISCORD_APP_ID || env.DISCORD_CLIENT_ID;
  const botToken = env.DISCORD_BOT_TOKEN;
  // ⚠️ TWO DIFFERENT VARIABLES ON PURPOSE. The default mode targets whichever
  // brand/community server the operator names in DISCORD_GUILD_ID; --ripple
  // targets the Ripple guild, which is the one the membership gate and the
  // provisioning sweep already know. Sharing one variable is how /paid would
  // eventually land in a brand's server.
  const guildId = ripple ? env.DISCORD_COMMUNITY_GUILD_ID : env.DISCORD_GUILD_ID;
  const definitions = ripple
    ? RIPPLE_ONLY_COMMAND_DEFINITIONS
    : DISCORD_COMMAND_DEFINITIONS;

  // Hoisted, NOT inlined into the template below. The permanent sentinel in
  // lib/discord/commands/__tests__/no-runtime-registration.guard.test.ts finds
  // the registration endpoint with a regex that stops at a quote character, and
  // proves itself against THIS file — so a `?? "<placeholder>"` inside the URL
  // template blinds the guard that exists to keep registration out of the app.
  const appIdForUrl = appId ?? "<DISCORD_APP_ID>";
  const guildIdForUrl =
    guildId ?? (ripple ? "<DISCORD_COMMUNITY_GUILD_ID>" : "<DISCORD_GUILD_ID>");

  const scope = global
    ? "GLOBAL (every server this bot is in; up to ~1 hour to appear)"
    : ripple
      ? `RIPPLE GUILD ${guildIdForUrl} ONLY — /paid, nowhere else (appears immediately)`
      : `GUILD ${guildIdForUrl} (appears immediately)`;

  const url = global
    ? `${DISCORD_API}/applications/${appIdForUrl}/commands`
    : `${DISCORD_API}/applications/${appIdForUrl}/guilds/${guildIdForUrl}/commands`;

  // Named, and ALL of them at once — three runs to discover three missing
  // variables is how a five-minute task becomes an abandoned one.
  const missing: string[] = [];
  if (!appId) missing.push("DISCORD_APP_ID (or DISCORD_CLIENT_ID)");
  if (!botToken) missing.push("DISCORD_BOT_TOKEN");
  if (!global && !guildId) {
    missing.push(ripple ? "DISCORD_COMMUNITY_GUILD_ID" : "DISCORD_GUILD_ID");
  }

  if (!execute) return { kind: "dry-run", url, scope, missing, definitions };

  if (missing.length > 0) {
    return {
      kind: "refuse",
      message: `Not set: ${missing.join(", ")}. Nothing was sent to Discord.${
        missing.includes("DISCORD_GUILD_ID")
          ? "\nRegister to ONE guild first (instant, one server), or pass --global --yes to publish everywhere."
          : ""
      }`,
    };
  }
  if (global && !argv.includes("--yes")) {
    return {
      kind: "refuse",
      message:
        "--global replaces the command set for EVERY server this bot is in and can take an hour to propagate.\nRe-run with --yes if that is what you want.",
    };
  }

  // `missing` is empty here, so botToken is set — narrow it for the type.
  return {
    kind: "execute",
    url,
    scope,
    botToken: botToken as string,
    definitions,
  };
}

/** Human-readable command list, the way it will look in Discord's picker. */
export function describeCommands(
  defs: readonly DiscordCommandDefinition[],
): string {
  return defs
    .map(
      (d) =>
        `  /${d.name} ${d.options
          .map(
            (o) =>
              `${o.name}:<${o.required ? "required" : "optional"}${
                o.autocomplete ? ", autocomplete" : ""
              }>`,
          )
          .join(" ")}\n      ${d.description}`,
    )
    .join("\n");
}

async function main(): Promise<void> {
  const plan = planRegistration(process.argv.slice(2), process.env);

  // The plan decides WHICH set; printing the constant would show `/remind` and
  // `/note` on a `--ripple` run and hide what is actually about to be sent.
  const defs =
    plan.kind === "refuse" ? DISCORD_COMMAND_DEFINITIONS : plan.definitions;

  console.log("\nCommands to register:\n");
  console.log(describeCommands(defs));
  console.log("");

  if (plan.kind === "refuse") {
    console.error(`\n${plan.message}\n`);
    console.error("Usage:");
    console.error(
      "  npx tsx scripts/register-discord-commands.ts                        # dry run (default)",
    );
    console.error(
      "  DISCORD_GUILD_ID=... npx tsx scripts/register-discord-commands.ts --execute",
    );
    console.error(
      "  npx tsx scripts/register-discord-commands.ts --execute --global --yes",
    );
    console.error(
      "  npx tsx scripts/register-discord-commands.ts --ripple --execute   # /paid, Ripple server only",
    );
    process.exit(1);
  }

  console.log(`PUT ${plan.url}`);
  console.log(`Scope: ${plan.scope}\n`);

  if (plan.kind === "dry-run") {
    console.log(JSON.stringify(plan.definitions, null, 2));
    console.log("\n--- DRY RUN (the default) — nothing was sent to Discord. ---");
    if (plan.missing.length > 0) {
      console.log(`Not set: ${plan.missing.join(", ")}`);
      console.log(
        "The URL above shows <PLACEHOLDERS> where those values would go.",
      );
    }
    console.log(
      "Add --execute to register for real. Guild-scoped commands appear in the picker",
    );
    console.log(
      "immediately; --global can take up to ~1 hour to propagate to every server.\n",
    );
    return;
  }

  const res = await fetch(plan.url, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${plan.botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(plan.definitions),
  });

  const text = await res.text();
  if (!res.ok) {
    console.error(`\nDiscord responded ${res.status}:\n${text}\n`);
    process.exit(1);
  }
  console.log(`Registered. Discord responded ${res.status}.`);
  console.log(text);
  console.log("");
}

// Only when RUN, never when imported — the test imports `planRegistration` and
// must not kick off a registration by doing so.
if (process.argv[1]?.includes("register-discord-commands")) {
  main().catch((err) => {
    console.error("register-discord-commands failed:", err);
    process.exit(1);
  });
}
