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
 * ─── USAGE ──────────────────────────────────────────────────────────────────
 *   # instant, one server — do this first, every time
 *   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... \
 *     npx tsx scripts/register-discord-commands.ts
 *
 *   # global (all servers the bot is in) — up to ~1 hour to propagate
 *   DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... \
 *     npx tsx scripts/register-discord-commands.ts --global
 *
 *   # show the payload and exit without calling Discord
 *   npx tsx scripts/register-discord-commands.ts --dry-run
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
 * SAFETY: `--global` requires an explicit second confirmation flag (`--yes`) in
 * non-interactive use, refuses to run without both credentials, and prints the
 * exact URL it will call before calling it. There is no delete mode.
 */
import {
  DISCORD_COMMAND_DEFINITIONS,
  type DiscordCommandDefinition,
} from "@/lib/discord/commands/definitions";

const DISCORD_API = "https://discord.com/api/v10";

interface Args {
  global: boolean;
  dryRun: boolean;
  yes: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  return {
    global: argv.includes("--global"),
    dryRun: argv.includes("--dry-run"),
    yes: argv.includes("--yes"),
  };
}

function usage(message: string): never {
  console.error(`\n${message}\n`);
  console.error("Usage:");
  console.error(
    "  DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... DISCORD_GUILD_ID=... npx tsx scripts/register-discord-commands.ts",
  );
  console.error(
    "  DISCORD_APP_ID=... DISCORD_BOT_TOKEN=... npx tsx scripts/register-discord-commands.ts --global --yes",
  );
  console.error("  npx tsx scripts/register-discord-commands.ts --dry-run");
  process.exit(1);
}

function describe(defs: readonly DiscordCommandDefinition[]): string {
  return defs
    .map(
      (d) =>
        `  /${d.name} ${d.options
          .map((o) => `${o.name}:<${o.required ? "required" : "optional"}${o.autocomplete ? ", autocomplete" : ""}>`)
          .join(" ")}\n      ${d.description}`,
    )
    .join("\n");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  console.log("\nCommands to register:\n");
  console.log(describe(DISCORD_COMMAND_DEFINITIONS));
  console.log("");

  if (args.dryRun) {
    console.log(JSON.stringify(DISCORD_COMMAND_DEFINITIONS, null, 2));
    console.log("\n--dry-run: nothing was sent to Discord.\n");
    return;
  }

  const appId = process.env.DISCORD_APP_ID || process.env.DISCORD_CLIENT_ID;
  const botToken = process.env.DISCORD_BOT_TOKEN;
  if (!appId) usage("DISCORD_APP_ID (or DISCORD_CLIENT_ID) is not set.");
  if (!botToken) usage("DISCORD_BOT_TOKEN is not set.");

  const guildId = process.env.DISCORD_GUILD_ID;
  if (!args.global && !guildId) {
    usage(
      "DISCORD_GUILD_ID is not set. Register to one guild first (instant, one server), or pass --global --yes to publish everywhere.",
    );
  }
  if (args.global && !args.yes) {
    usage(
      "--global replaces the command set for EVERY server this bot is in and can take an hour to propagate. Re-run with --yes if that is what you want.",
    );
  }

  const url = args.global
    ? `${DISCORD_API}/applications/${appId}/commands`
    : `${DISCORD_API}/applications/${appId}/guilds/${guildId}/commands`;

  console.log(`PUT ${url}`);
  console.log(
    args.global
      ? "Scope: GLOBAL (every server; up to ~1 hour to appear)\n"
      : `Scope: GUILD ${guildId} (appears immediately)\n`,
  );

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      Authorization: `Bot ${botToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(DISCORD_COMMAND_DEFINITIONS),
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

main().catch((err) => {
  console.error("register-discord-commands failed:", err);
  process.exit(1);
});
