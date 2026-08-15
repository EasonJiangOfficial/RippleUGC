/**
 * lib/discord/health.ts — READ-ONLY live health checks for the Ripple guild.
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * On 2026-08-14 three separate things were broken at once and NOT ONE of them
 * showed anywhere in Ripple:
 *   1. the bot was not in the guild at all (Discord answered 404 Unknown
 *      Guild, which reads like a wrong id and is not),
 *   2. a category ("Editors") appeared in the guild listing and then denied
 *      the bot access on a direct read, and
 *   3. the bot's own highest role sat BELOW the roles it has to grant, so
 *      every role assignment 403'd.
 * Finding them took an hour of hand-rolled API probing. Every one of them is a
 * single GET away, and every one of them is a row here.
 *
 * ═══ THE THREE RULES THIS MODULE OBEYS ═════════════════════════════════════
 * 1. **NOTHING WRITES.** Only GETs. Fixing a finding is a human action in
 *    Discord's own UI; this module's entire job is to say what is wrong and
 *    exactly what to do about it.
 * 2. **NO SECRET IS EVER RETURNED.** The bot token is read to authenticate and
 *    is never placed in a detail string, a fix string, an id, or an env-var
 *    report. Env vars are reported as PRESENT or NOT SET and nothing else.
 * 3. **THREE STATES, NEVER TWO.** `pass` / `fail` / `unknown`. A check that
 *    could not run — no token, guild unreachable, Discord rate limiting us —
 *    is `unknown` and says why. It must NEVER render green, and it must never
 *    be reported as a failure of the thing it was going to check: "we could
 *    not tell" and "it is broken" send an operator to two different places.
 *
 * ═══ RATE LIMITS ═══════════════════════════════════════════════════════════
 * This runs on a click, not on a schedule, and it is deliberately frugal: ONE
 * call for every role question (the guild roles list answers "does it exist",
 * "what is it called" and "is the bot above it" together), ONE for the bot's
 * own member record (which also infers the SERVER MEMBERS intent), and one per
 * configured category. Seven requests at the absolute maximum, and the run
 * SHORT-CIRCUITS the moment a prerequisite fails — an invalid token or a guild
 * the bot is not in makes every downstream call pointless, so they are not
 * made. If Discord does answer 429, `rateLimited` is set and the affected rows
 * are `unknown`, never `fail`.
 *
 * PRISMA-FREE / next-FREE by construction, like its two config siblings.
 */
import {
  fetchChannel,
  fetchCurrentUser,
  fetchGuild,
  fetchGuildMember,
  fetchGuildRoles,
  CHANNEL_TYPE_GUILD_CATEGORY,
  type DiscordFailure,
  type DiscordRole,
} from "./rest";
import { isSnowflake, parseSnowflakeList } from "./community-config";

export type DiscordCheckState = "pass" | "fail" | "unknown";

export interface DiscordHealthCheck {
  /** Stable key, safe as a React key and as a test anchor. */
  readonly id: string;
  /** WHAT is being checked, in the operator's words. */
  readonly label: string;
  readonly state: DiscordCheckState;
  /** The LIVE result. Never contains a secret. */
  readonly detail: string;
  /** The SPECIFIC fix. Always present when the state is not `pass`. */
  readonly fix?: string;
}

/** Presence only. A value is NEVER read back out of this module. */
export interface DiscordEnvVarPresence {
  readonly name: string;
  readonly set: boolean;
}

export interface DiscordHealthReport {
  readonly checkedAt: string;
  /**
   * The runtime this report describes. A running process can only read ITS
   * OWN environment, so this is the honest scope of the `envVars` block: it is
   * NOT a claim about production when read from a preview, and the panel says
   * so rather than implying a coverage it cannot have.
   */
  readonly environment: string;
  /** True when Discord rate limited at least one call in this run. */
  readonly rateLimited: boolean;
  readonly checks: readonly DiscordHealthCheck[];
  readonly envVars: readonly DiscordEnvVarPresence[];
}

/**
 * Every Discord env var this product reads, in the order the panel shows them.
 * Presence is reported; a value never is.
 */
export const DISCORD_ENV_VAR_NAMES = [
  "DISCORD_BOT_TOKEN",
  "DISCORD_APP_ID",
  "DISCORD_CLIENT_ID",
  "DISCORD_CLIENT_SECRET",
  "DISCORD_PUBLIC_KEY",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
  "DISCORD_EDITOR_CATEGORY_ID",
  "DISCORD_COMMUNITY_STAFF_ROLE_IDS",
  "DISCORD_CREATOR_ROLE_ID",
  "DISCORD_EDITOR_ROLE_ID",
  "DISCORD_OWNER_ALERT_CHANNEL_ID",
  "DISCORD_OWNER_USER_ID",
  "DISCORD_COMMUNITY_INVITE_URL",
] as const;

/** The three categories, and what filing a channel in the wrong one costs. */
const CATEGORY_SPECS = [
  {
    id: "category-creator-support",
    envVar: "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
    label: "Creator support category",
    holds: "a creator's private support channel",
  },
  {
    id: "category-creator-editor-chat",
    envVar: "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
    label: "Creator editor-chat category",
    holds: "a creator's private editing channel (still the creator's room)",
  },
  {
    id: "category-editor",
    envVar: "DISCORD_EDITOR_CATEGORY_ID",
    label: "Ripple editor category",
    holds: "a Ripple editor's own staff channels",
  },
] as const;

/**
 * The roles the bot GRANTS. Only these need the bot's own role to sit above
 * them: a staff-read role is applied as a channel permission OVERWRITE, which
 * needs no position advantage at all, so listing staff roles here would report
 * a failure that is not one.
 */
const MANAGED_ROLE_SPECS = [
  { id: "role-creator", envVar: "DISCORD_CREATOR_ROLE_ID", label: "Creator role" },
  { id: "role-editor", envVar: "DISCORD_EDITOR_ROLE_ID", label: "Editor role" },
] as const;

/** Absent, empty and whitespace-only are all "not set" (matches community-config). */
function env(name: string): string | null {
  const raw = process.env[name];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** One line of plain English for a transport failure, with no secret in it. */
function describeFailure(failure: DiscordFailure): string {
  switch (failure.kind) {
    case "rate_limited":
      return `Discord rate limited this check (retry after about ${Math.ceil(failure.retryAfterMs / 1000)}s).`;
    case "unauthorized":
      return "Discord answered 401: the bot token was rejected.";
    case "forbidden":
      return "Discord answered 403: the bot is missing a permission or a privileged intent.";
    case "not_found":
      return "Discord answered 404.";
    default:
      return failure.status === undefined
        ? "Discord could not be reached."
        : `Discord answered ${failure.status}.`;
  }
}

export async function runDiscordHealthChecks(): Promise<DiscordHealthReport> {
  const checks: DiscordHealthCheck[] = [];
  let rateLimited = false;

  /** Mark the run rate-limited and answer "cannot tell", never "broken". */
  const note = (failure: DiscordFailure) => {
    if (failure.kind === "rate_limited") rateLimited = true;
  };

  const botToken = env("DISCORD_BOT_TOKEN");
  const guildId = env("DISCORD_COMMUNITY_GUILD_ID");

  // ── 1. Is the token valid, and WHICH bot is it? ─────────────────────────
  let botUserId: string | null = null;
  if (botToken === null) {
    checks.push({
      id: "bot-token",
      label: "Bot token valid",
      state: "unknown",
      detail: "DISCORD_BOT_TOKEN is not set in this environment, so nothing could be asked.",
      fix: "Set DISCORD_BOT_TOKEN to the bot token from the Discord Developer Portal, then re-run.",
    });
  } else {
    const me = await fetchCurrentUser(botToken);
    if (me.ok) {
      botUserId = me.value.id;
      const name = me.value.username ?? me.value.global_name ?? "unnamed";
      checks.push({
        id: "bot-token",
        label: "Bot token valid",
        state: "pass",
        detail: `Signed in as ${name}, application id ${me.value.id}.`,
      });
    } else {
      note(me.failure);
      const limited = me.failure.kind === "rate_limited";
      checks.push({
        id: "bot-token",
        label: "Bot token valid",
        state: limited ? "unknown" : me.failure.kind === "unauthorized" ? "fail" : "unknown",
        detail: describeFailure(me.failure),
        fix:
          me.failure.kind === "unauthorized"
            ? "Reset the bot token in the Developer Portal (Bot tab) and update DISCORD_BOT_TOKEN. A reset invalidates the old one immediately."
            : "Re-run in a moment. Nothing below this row could be checked either.",
      });
    }
  }

  const tokenUsable = botUserId !== null;

  // ── 2. Is the bot a MEMBER of the configured guild? ─────────────────────
  //
  // This is the one that was invisible. 404 here is NOT a wrong id.
  let guildReachable = false;
  if (guildId === null) {
    checks.push({
      id: "guild-membership",
      label: "Bot is a member of the configured server",
      state: "unknown",
      detail: "DISCORD_COMMUNITY_GUILD_ID is not set, so there is no server to ask about.",
      fix: "Set DISCORD_COMMUNITY_GUILD_ID to the server id (Discord: right-click the server, Copy Server ID, with Developer Mode on).",
    });
  } else if (!isSnowflake(guildId)) {
    checks.push({
      id: "guild-membership",
      label: "Bot is a member of the configured server",
      state: "fail",
      detail: "DISCORD_COMMUNITY_GUILD_ID is set but is not a Discord id (it must be 15 to 21 digits, nothing else).",
      fix: "Replace it with the numeric server id. A server NAME or an invite link will never work here.",
    });
  } else if (!tokenUsable) {
    checks.push({
      id: "guild-membership",
      label: "Bot is a member of the configured server",
      state: "unknown",
      detail: "Not run: the bot token check above did not pass, so this answer would be meaningless.",
      fix: "Fix the bot token first, then re-run.",
    });
  } else {
    const guild = await fetchGuild(botToken!, guildId);
    if (guild.ok) {
      guildReachable = true;
      checks.push({
        id: "guild-membership",
        label: "Bot is a member of the configured server",
        state: "pass",
        detail: `In "${guild.value.name ?? "unnamed server"}" (${guildId}).`,
      });
    } else {
      note(guild.failure);
      const limited = guild.failure.kind === "rate_limited";
      checks.push({
        id: "guild-membership",
        label: "Bot is a member of the configured server",
        state: limited ? "unknown" : "fail",
        detail: limited
          ? describeFailure(guild.failure)
          : guild.failure.kind === "not_found"
            ? `Discord answered 404 Unknown Guild for ${guildId}. That means THE BOT IS NOT IN THIS SERVER. It does NOT mean the id is wrong: a bot token can only see servers it has been invited to, so a perfectly correct id answers 404 until the bot is added.`
            : describeFailure(guild.failure),
        fix: limited
          ? "Re-run in a moment."
          : guild.failure.kind === "not_found"
            ? "Invite the bot to the server with an OAuth2 URL using the bot and applications.commands scopes, then re-run. Do not change the server id."
            : "Check the bot's access to this server in Discord, then re-run.",
      });
    }
  }

  // ── 3+4. The bot's own member record: role position AND the intent ──────
  //
  // ONE call answers both. GET /guilds/{id}/members/{user} is gated on the
  // SERVER MEMBERS intent, so a 200 proves the intent is on (inferred from a
  // real API response, not guessed) and hands back the bot's roles at the same
  // time.
  let botRoleIds: readonly string[] | null = null;
  let memberReadFailure: DiscordFailure | null = null;
  if (guildReachable && botUserId !== null) {
    const member = await fetchGuildMember(botToken!, guildId!, botUserId);
    if (member.ok) {
      botRoleIds = member.value.roles ?? [];
    } else {
      note(member.failure);
      memberReadFailure = member.failure;
    }
  }

  if (!guildReachable) {
    checks.push({
      id: "server-members-intent",
      label: "SERVER MEMBERS intent enabled",
      state: "unknown",
      detail: "Not run: the server could not be reached, so no member read was attempted.",
      fix: "Resolve the server row above, then re-run.",
    });
  } else if (botRoleIds !== null) {
    checks.push({
      id: "server-members-intent",
      label: "SERVER MEMBERS intent enabled",
      state: "pass",
      detail: "Discord returned a guild member record, which it only does when the intent is on. Inferred from the live response, not assumed.",
    });
  } else if (memberReadFailure?.kind === "forbidden") {
    checks.push({
      id: "server-members-intent",
      label: "SERVER MEMBERS intent enabled",
      state: "fail",
      detail: "Discord answered 403 on a guild member read. That is what a disabled SERVER MEMBERS intent looks like, and it is the usual cause.",
      fix: "Developer Portal, Bot tab, Privileged Gateway Intents: turn on SERVER MEMBERS INTENT. Membership checks and the provisioning sweep both depend on it.",
    });
  } else {
    checks.push({
      id: "server-members-intent",
      label: "SERVER MEMBERS intent enabled",
      state: "unknown",
      detail: memberReadFailure
        ? `Could not tell. ${describeFailure(memberReadFailure)}`
        : "Could not tell: the member read was not attempted.",
      fix: "Re-run in a moment.",
    });
  }

  // ── 5. Roles: existence, names, and the position rule ───────────────────
  let roles: readonly DiscordRole[] | null = null;
  let rolesFailure: DiscordFailure | null = null;
  if (guildReachable) {
    const result = await fetchGuildRoles(botToken!, guildId!);
    if (result.ok) roles = result.value;
    else {
      note(result.failure);
      rolesFailure = result.failure;
    }
  }

  const roleById = new Map((roles ?? []).map((r) => [r.id, r] as const));
  const botHighest =
    botRoleIds === null || roles === null
      ? null
      : botRoleIds.reduce<number | null>((best, id) => {
          const position = roleById.get(id)?.position;
          if (typeof position !== "number") return best;
          return best === null || position > best ? position : best;
        }, null);

  for (const spec of MANAGED_ROLE_SPECS) {
    const roleId = env(spec.envVar);
    const label = `${spec.label}: bot ranks above it`;
    if (roleId === null) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: `${spec.envVar} is not set, so this role is never granted and there is nothing to rank against.`,
        fix: `Set ${spec.envVar} if this half of the automation should run.`,
      });
      continue;
    }
    if (!isSnowflake(roleId)) {
      checks.push({
        id: spec.id,
        label,
        state: "fail",
        detail: `${spec.envVar} is set but is not a Discord id (15 to 21 digits).`,
        fix: `Replace ${spec.envVar} with the numeric role id (right-click the role, Copy Role ID).`,
      });
      continue;
    }
    if (roles === null) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: rolesFailure
          ? `Could not tell. ${describeFailure(rolesFailure)}`
          : "Not run: the server's role list could not be read.",
        fix: "Resolve the rows above, then re-run.",
      });
      continue;
    }
    const role = roleById.get(roleId);
    if (!role) {
      checks.push({
        id: spec.id,
        label,
        state: "fail",
        detail: `No role with id ${roleId} exists in this server.`,
        fix: `Correct ${spec.envVar}, or create the role. Granting a role that does not exist fails every time.`,
      });
      continue;
    }
    if (botHighest === null) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: `"${role.name}" sits at position ${role.position}, but the bot's own highest role position could not be read, so the comparison could not be made.`,
        fix: "Enable the SERVER MEMBERS intent (see the row above), then re-run.",
      });
      continue;
    }
    // STRICTLY above. Tied is a FAILURE and it reads as fine to a human, which
    // is why both numbers are stated rather than a verdict alone.
    const ok = botHighest > role.position;
    checks.push({
      id: spec.id,
      label,
      state: ok ? "pass" : "fail",
      detail: ok
        ? `Bot's highest role is at position ${botHighest}; "${role.name}" is at position ${role.position}. Above, so the grant works.`
        : botHighest === role.position
          ? `Bot's highest role is at position ${botHighest}; "${role.name}" is ALSO at position ${botHighest}. Equal is NOT above, and Discord refuses the grant with a 403.`
          : `Bot's highest role is at position ${botHighest}; "${role.name}" is at position ${role.position}. The bot is BELOW it, so Discord refuses every grant with a 403.`,
      fix: ok
        ? undefined
        : `In Discord: Server Settings, Roles, drag the bot's own role ABOVE "${role.name}". Position must be strictly greater, not equal.`,
    });
  }

  // ── 6. Staff-read roles, resolved BY NAME ───────────────────────────────
  const staffRoleIds = parseSnowflakeList(env("DISCORD_COMMUNITY_STAFF_ROLE_IDS"));
  const staffRaw = env("DISCORD_COMMUNITY_STAFF_ROLE_IDS");
  if (staffRaw === null) {
    checks.push({
      id: "staff-roles",
      label: "Staff-read roles resolve",
      state: "unknown",
      detail: "DISCORD_COMMUNITY_STAFF_ROLE_IDS is not set. Channel provisioning refuses to run without it, by design: a private channel with no staff overwrite is a room the creator sits in alone.",
      fix: "Set DISCORD_COMMUNITY_STAFF_ROLE_IDS to a comma-separated list of role ids.",
    });
  } else if (staffRoleIds.length === 0) {
    checks.push({
      id: "staff-roles",
      label: "Staff-read roles resolve",
      state: "fail",
      detail: "DISCORD_COMMUNITY_STAFF_ROLE_IDS is set but contains no usable Discord id.",
      fix: "Use numeric role ids separated by commas. A role mention like <@&123> or a name is dropped.",
    });
  } else if (roles === null) {
    checks.push({
      id: "staff-roles",
      label: "Staff-read roles resolve",
      state: "unknown",
      detail: rolesFailure
        ? `Could not tell. ${describeFailure(rolesFailure)}`
        : "Not run: the server's role list could not be read.",
      fix: "Resolve the rows above, then re-run.",
    });
  } else {
    const unresolved = staffRoleIds.filter((id) => !roleById.has(id));
    const named = staffRoleIds
      .map((id) => (roleById.has(id) ? `"${roleById.get(id)!.name}" (${id})` : `${id} (no such role)`))
      .join(", ");
    checks.push({
      id: "staff-roles",
      label: "Staff-read roles resolve",
      state: unresolved.length === 0 ? "pass" : "fail",
      detail: `${staffRoleIds.length} configured: ${named}.`,
      fix:
        unresolved.length === 0
          ? undefined
          : `Remove or correct ${unresolved.join(", ")} in DISCORD_COMMUNITY_STAFF_ROLE_IDS. Discord rejects a whole channel create when one overwrite names a role that does not exist, so one bad id takes provisioning down for everyone.`,
    });

    // ── 7. THE WIDEST GRANT THIS PRODUCT MAKES ──────────────────────────
    //
    // The owner removed the editor role from this list on 2026-08-14 for
    // exactly this reason. It is stated in those words because "staff read
    // access" understates it.
    const overlap = MANAGED_ROLE_SPECS.map((spec) => {
      const id = env(spec.envVar);
      return id !== null && isSnowflake(id) && staffRoleIds.includes(id)
        ? { spec, id }
        : null;
    }).filter((x): x is { spec: (typeof MANAGED_ROLE_SPECS)[number]; id: string } => x !== null);

    checks.push({
      id: "staff-read-scope",
      label: "Staff-read list holds no narrower role",
      state: overlap.length === 0 ? "pass" : "fail",
      detail:
        overlap.length === 0
          ? "No role with a narrower job is in the staff-read list. Everyone in that list can read every creator's private channel, forever, so keeping it small is the point."
          : `${overlap
              .map((o) => `the ${o.spec.label.toUpperCase()} (${roleById.get(o.id)?.name ?? o.id})`)
              .join(" and ")} is in DISCORD_COMMUNITY_STAFF_ROLE_IDS. That means everyone holding it can read EVERY creator's private support and editing channel, FOREVER. This was removed deliberately on 2026-08-14.`,
      fix:
        overlap.length === 0
          ? undefined
          : "If that is intended, nothing to do. If not, remove it from DISCORD_COMMUNITY_STAFF_ROLE_IDS. Channels created while it was listed KEEP the overwrite and must be corrected in Discord.",
    });
  }

  // ── 8. Categories: resolve, type 4, and READABLE ────────────────────────
  //
  // The three reads are the only place a per-item request is spent, and they
  // go out together rather than one after another.
  const categoryResults = await Promise.all(
    CATEGORY_SPECS.map(async (spec) => {
      const id = env(spec.envVar);
      if (id === null || !isSnowflake(id) || !guildReachable) return null;
      return fetchChannel(botToken!, id);
    }),
  );

  CATEGORY_SPECS.forEach((spec, index) => {
    const id = env(spec.envVar);
    const label = `${spec.label} resolves and is readable`;
    if (id === null) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: `${spec.envVar} is not set, so ${spec.holds} has nowhere to be filed and provisioning refuses rather than dropping it at the server root.`,
        fix: `Set ${spec.envVar} to the category id (right-click the category, Copy Channel ID).`,
      });
      return;
    }
    if (!isSnowflake(id)) {
      checks.push({
        id: spec.id,
        label,
        state: "fail",
        detail: `${spec.envVar} is set but is not a Discord id (15 to 21 digits).`,
        fix: `Replace ${spec.envVar} with the numeric category id.`,
      });
      return;
    }
    if (!guildReachable) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: "Not run: the server could not be reached.",
        fix: "Resolve the server row above, then re-run.",
      });
      return;
    }
    const result = categoryResults[index];
    if (!result) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: "Not run.",
        fix: "Re-run in a moment.",
      });
      return;
    }
    if (result.ok) {
      const channel = result.value;
      if (channel.type === CHANNEL_TYPE_GUILD_CATEGORY) {
        checks.push({
          id: spec.id,
          label,
          state: "pass",
          detail: `"${channel.name ?? id}" (${id}) reads back directly and is a category. Holds ${spec.holds}.`,
        });
      } else {
        checks.push({
          id: spec.id,
          label,
          state: "fail",
          detail: `${id} resolves, but it is channel type ${channel.type}, not 4. It is not a category, so nothing can be filed under it.`,
          fix: `Point ${spec.envVar} at the CATEGORY, not at a channel inside it. This is invisible until a provision run fails.`,
        });
      }
      return;
    }
    note(result.failure);
    if (result.failure.kind === "rate_limited") {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: describeFailure(result.failure),
        fix: "Re-run in a moment.",
      });
      return;
    }
    checks.push({
      id: spec.id,
      label,
      state: "fail",
      detail:
        result.failure.kind === "forbidden"
          ? `${id} exists but Discord answered 403 on a DIRECT read. The category can still appear in the server's channel list while denying the bot access, which is exactly the failure that stays hidden until provisioning runs.`
          : result.failure.kind === "not_found"
            ? `Discord answered 404 for ${id}: no channel with that id is visible to the bot.`
            : describeFailure(result.failure),
      fix:
        result.failure.kind === "forbidden"
          ? "Open the category in Discord, Edit Category, Permissions, and give the bot's role View Channel and Manage Channels on THIS category."
          : `Check ${spec.envVar}, and confirm the category still exists in this server.`,
    });
  });

  return {
    checkedAt: new Date().toISOString(),
    environment: env("VERCEL_ENV") ?? env("NODE_ENV") ?? "unknown",
    rateLimited,
    checks,
    // PRESENCE ONLY. No value from any of these names is read here, returned
    // here, or logged here.
    envVars: DISCORD_ENV_VAR_NAMES.map((name) => ({ name, set: env(name) !== null })),
  };
}
