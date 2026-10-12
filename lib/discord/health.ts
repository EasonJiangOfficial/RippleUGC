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
 * ═══ 4. ONLY DISCORD MAY SET `fail` — PLUS PROD-LIKE MISSING ENV ═══════════
 * A row is `fail` ONLY when Discord gave a DEFINITIVE, REPRODUCIBLE answer —
 * 401, 403, a 404 that genuinely means "not a member" / "no such thing" — or
 * when a configured value is provably wrong without asking anybody (not a
 * snowflake, a role position that is not above, a malformed webhook public
 * key). In a prod-like runtime, a REQUIRED env var that is simply absent is
 * also `fail`: we did not need Discord to tell us the process cannot run the
 * feature. Local/test may omit Discord, so the same absence stays `unknown`.
 * Anything where we did not get a clear answer — a network error, DNS, a
 * timeout, a 5xx, a 429, an aborted request — is `unknown`, and its fix says
 * RE-RUN and NEVER names an environment variable.
 *
 * This is not pedantry. On 2026-08-14 an operator was told their bot token was
 * dead when Discord had simply not answered; they pushed back ("I swear it
 * still works"), and had they believed the panel they would have regenerated a
 * WORKING credential and caused a real outage. A panel that says "your config
 * is broken" when the truth is "Discord did not answer" sends the person who
 * trusts it to break something that was fine. `isDefinitive()` below is the one
 * place that judgement is made.
 *
 * ═══ RATE LIMITS ═══════════════════════════════════════════════════════════
 * This is frugal enough to run on a schedule (worker/discord-health.ts) as
 * well as on an admin click: ONE
 * call for every role question (the guild roles list answers "does it exist",
 * "what is it called" and "is the bot above it" together), ONE for the bot's
 * own member record (which also infers the SERVER MEMBERS intent), and one per
 * configured category, and ONE UNAUTHENTICATED public read of the community
 * invite (which needs no token, so it runs even when everything above it
 * could not). Eight requests at the absolute maximum, and the run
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
  listGuildChannels,
  CHANNEL_TYPE_GUILD_CATEGORY,
  DISCORD_API,
  type DiscordFailure,
  type DiscordRole,
} from "./rest";
import {
  DEFAULT_DISCORD_COMMUNITY_INVITE_URL,
  discordFreeTierRevokeMode,
  discordUnlinkedRevokeMode,
  isSnowflake,
  overflowCategoryEnvVars,
  parseSnowflakeList,
} from "./community-config";
import {
  buildChannelCapacity,
  categoryRoom,
  categoryUsed,
  guildRoom,
  DISCORD_CATEGORY_CHANNEL_CAP,
  DISCORD_CATEGORY_WARN_ROOM,
  DISCORD_GUILD_CHANNEL_CAP,
  DISCORD_GUILD_WARN_ROOM,
} from "./capacity";
import {
  getDiscordWebhookPublicKey,
  isProdLikeDiscordRuntime,
} from "./env";
import { httpRequest, MessagingApiError } from "@/lib/messaging/http";

// BigInt(), not `1n`: this repo targets ES2017 (see channel-plan.ts).
const PERM_KICK_MEMBERS = BigInt(1) << BigInt(1);
const PERM_ADMINISTRATOR = BigInt(1) << BigInt(3);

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
  "DISCORD_STAFF_ROLE_IDS",
  "DISCORD_COMMUNITY_GUILD_ID",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID",
  // Overflow: a category holds 50 channels and this product files two per
  // member, so capacity is added by setting the next one of these — no deploy.
  // `_4` upward are read too (see MAX_OVERFLOW_CATEGORIES); only the ones an
  // operator is realistically about to set are listed for presence.
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_2",
  "DISCORD_COMMUNITY_MEMBER_CATEGORY_ID_3",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_2",
  "DISCORD_CREATOR_EDITOR_CHAT_CATEGORY_ID_3",
  "DISCORD_EDITOR_CATEGORY_ID",
  "DISCORD_EDITOR_CATEGORY_ID_2",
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
      // BOTH of these are outages, not answers. The status-bearing form is a
      // 5xx (Discord's own server erred); the status-less form is a thrown
      // network error — DNS, connection refused, a timeout, an abort — where
      // the request may never have reached Discord at all. Neither says
      // anything whatsoever about this deployment's configuration, and the
      // copy says so, because a message like "Discord could not be reached"
      // sitting on a red row still reads as "something here is broken".
      return failure.status === undefined
        ? "Discord could not be reached at all (network error, DNS failure, timeout or abort). The request got no answer, so this says nothing about the setting it was checking."
        : `Discord answered ${failure.status}, which is an error on Discord's side, not an answer about this setting.`;
  }
}

/**
 * ⚖️ DID DISCORD ACTUALLY ANSWER THE QUESTION? The single judgement that
 * decides whether a row may read `fail`.
 *
 * TRUE only for a definitive, reproducible answer FROM Discord:
 *   401 unauthorized — the token really is rejected,
 *   403 forbidden    — the permission or intent really is missing,
 *   404 not_found    — the thing really is not visible to this bot.
 *
 * FALSE for `rate_limited` (429) and for EVERY `unavailable` — a 5xx, a DNS
 * failure, a refused connection, a timeout, an abort, or a response body that
 * did not parse. `unavailable` deliberately covers both "a definite 5xx" and
 * "a thrown network error" (see lib/discord/rest.ts), and NEITHER is an answer
 * about configuration. Calling one of those a failure sends an operator to
 * change a setting that was correct — which is the exact mistake this whole
 * module exists to stop.
 */
function isDefinitive(failure: DiscordFailure): boolean {
  return (
    failure.kind === "unauthorized" ||
    failure.kind === "forbidden" ||
    failure.kind === "not_found"
  );
}

/**
 * The fix for a row we could not answer. It says RE-RUN and it names NO
 * environment variable, on purpose: a "check your configuration" fix attached
 * to a transient outage is worse than a vague one, because it is actionable
 * and wrong.
 */
const RETRY_FIX =
  "Re-run in a moment. Nothing is known to be misconfigured from this row — do not change any setting because of it.";

// ─────────────────────────────────────────────────────────────────────────
// ─── THE COMMUNITY INVITE ────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────
//
// ═══ WHY A HEALTH CHECK FOR A LINK ══════════════════════════════════════
// On 2026-08-15 the invite baked into this repo — https://discord.gg/KCC4QztBh
// — was DEAD (Discord: code 50270, "Invite is expired"). DISCORD_COMMUNITY_
// INVITE_URL was unset in development AND absent from production, so every
// environment served that default. Joining Discord is MANDATORY onboarding for
// every creator, so every new creator was sent to an expired link and could not
// finish onboarding. Nothing anywhere in the product noticed, because nothing
// ever asked Discord whether the link still worked.
//
// A link is not configuration you can verify by reading it. `discord.gg/xxxx`
// looks identical whether it is alive, expired, revoked, or pointing at
// somebody else's server. The ONLY way to know is to resolve it.

/** Discord JSON error codes this check has to tell apart. */
const DISCORD_ERROR_UNKNOWN_INVITE = 10006;
const DISCORD_ERROR_INVITE_EXPIRED = 50270;

/** The public invite payload, narrowed to the fields this check reads. */
interface DiscordPublicInvite {
  readonly code?: string;
  readonly guild?: { readonly id?: string; readonly name?: string };
  /** ISO timestamp, or null for an invite that never expires. */
  readonly expires_at?: string | null;
  readonly approximate_member_count?: number;
  readonly approximate_presence_count?: number;
}

type InviteProbe =
  /** Discord resolved it. Whether it is OUR server is a separate question. */
  | { readonly kind: "resolved"; readonly invite: DiscordPublicInvite }
  /** Discord said, definitively, that this invite does not work. */
  | { readonly kind: "gone"; readonly errorCode: number | null }
  /** No definitive answer. NEVER a failure — see isDefinitive() above. */
  | { readonly kind: "unknown"; readonly why: string; readonly rateLimited?: boolean };

/**
 * Pull the invite code out of whatever an operator pasted into
 * DISCORD_COMMUNITY_INVITE_URL. Accepts the three forms Discord's own UI
 * produces — `discord.gg/CODE`, `discord.com/invite/CODE`,
 * `discordapp.com/invite/CODE` — with or without a scheme, a `www.`, a query
 * string, a fragment or a trailing slash.
 *
 * Returns null for anything else, and that null is a genuine FAILURE rather
 * than a "cannot tell": a string with no invite code in it can never resolve,
 * and no amount of re-running will change that. The host is matched strictly
 * (only at the start of the string, after `//`, or after a `.` of a subdomain)
 * so `https://example.com/discord.gg/abc` does not read as a Discord invite.
 */
export function parseDiscordInviteCode(url: string): string | null {
  const withoutQuery = url.trim().split(/[?#]/)[0]!.replace(/\/+$/, "");
  const match =
    /(?:^|\/\/|\.)(?:discord\.gg|discord(?:app)?\.com\/invite)\/([A-Za-z0-9-]{1,64})$/.exec(
      withoutQuery,
    );
  return match ? match[1]! : null;
}

/** Discord's numeric JSON error code from an error body, when there is one. */
function discordErrorCode(body: unknown): number | null {
  const code =
    typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
  return typeof code === "number" ? code : null;
}

/**
 * GET /invites/{code}?with_counts=true — **UNAUTHENTICATED**.
 *
 * ⚠️ NO BOT TOKEN IS SENT, DELIBERATELY. This is Discord's public invite
 * endpoint: it is exactly what a browser hits when a creator clicks the link,
 * so an unauthenticated read is the only probe that answers the question the
 * creator will actually ask. It is read-only, it touches no guild state, and it
 * needs no permission — which is also why it is the one check that still runs
 * when the token is missing or the bot is not in the server.
 */
async function probeDiscordInvite(code: string): Promise<InviteProbe> {
  try {
    const invite = await httpRequest<DiscordPublicInvite>(
      `${DISCORD_API}/invites/${encodeURIComponent(code)}?with_counts=true`,
      { method: "GET" },
    );
    if (!invite || typeof invite !== "object") {
      return { kind: "unknown", why: "Discord answered, but not with an invite." };
    }
    return { kind: "resolved", invite };
  } catch (err) {
    if (err instanceof MessagingApiError) {
      const errorCode = discordErrorCode(err.body);
      // The two DEFINITIVE verdicts, plus a bare 404 (no such invite).
      if (
        errorCode === DISCORD_ERROR_INVITE_EXPIRED ||
        errorCode === DISCORD_ERROR_UNKNOWN_INVITE ||
        err.status === 404
      ) {
        return { kind: "gone", errorCode };
      }
      if (err.status === 429) {
        return { kind: "unknown", why: "Discord rate limited this check.", rateLimited: true };
      }
      // Everything else — a 5xx, or a thrown network error (which httpRequest
      // wraps with NO status) — is an outage, not a verdict on the invite.
      return {
        kind: "unknown",
        why:
          err.status === undefined
            ? "Discord could not be reached at all (network error, DNS failure, timeout or abort)."
            : `Discord answered ${err.status}, which is an error on Discord's side, not a verdict on the invite.`,
      };
    }
    return { kind: "unknown", why: "Discord could not be reached at all." };
  }
}

/** What a human does about a bad invite. Every non-pass invite row carries it. */
const INVITE_FIX =
  "In Discord: right-click the channel, Invite People, Edit invite link, set Expire after: Never and Max uses: No limit, copy the link, then set DISCORD_COMMUNITY_INVITE_URL to it and re-run. The invite built into the code (DEFAULT_DISCORD_COMMUNITY_INVITE_URL in lib/discord/community-config.ts) is a FALLBACK ONLY and must not be relied on: rotating it needs a deploy, and when it dies every creator's mandatory Discord onboarding step dies with it.";

export async function runDiscordHealthChecks(): Promise<DiscordHealthReport> {
  const checks: DiscordHealthCheck[] = [];
  let rateLimited = false;

  /** Mark the run rate-limited and answer "cannot tell", never "broken". */
  const note = (failure: DiscordFailure) => {
    if (failure.kind === "rate_limited") rateLimited = true;
  };

  const botToken = env("DISCORD_BOT_TOKEN");
  const guildId = env("DISCORD_COMMUNITY_GUILD_ID");
  const prodLike = isProdLikeDiscordRuntime();
  const webhookKey = getDiscordWebhookPublicKey();

  // ── 0. Can this process verify inbound Discord interactions? ────────────
  //
  // No Discord call. A missing key is expected on a laptop; the same absence
  // in production is a live webhook that cannot verify anything. A malformed
  // key is fail in every runtime — we already know it cannot verify.
  if (!webhookKey.ok && webhookKey.reason === "malformed") {
    checks.push({
      id: "webhook-public-key",
      label: "Interactions public key usable",
      state: "fail",
      detail:
        "DISCORD_PUBLIC_KEY is set but is not a 64-character hex Ed25519 key, so every inbound Discord POST fails closed.",
      fix: "Paste the Public Key from the Discord Developer Portal (General Information). It is 64 hex characters, nothing else.",
    });
  } else if (!webhookKey.ok) {
    checks.push({
      id: "webhook-public-key",
      label: "Interactions public key usable",
      state: prodLike ? "fail" : "unknown",
      detail: prodLike
        ? "DISCORD_PUBLIC_KEY is not set in this production-like environment. The interactions webhook cannot verify Discord and fails closed on every POST."
        : "DISCORD_PUBLIC_KEY is not set in this environment. Local and test may omit it; the webhook still fails closed if anything is posted.",
      fix: "Set DISCORD_PUBLIC_KEY to the Public Key from the Discord Developer Portal (General Information), then re-run.",
    });
  } else {
    checks.push({
      id: "webhook-public-key",
      label: "Interactions public key usable",
      state: "pass",
      detail: "DISCORD_PUBLIC_KEY is a 64-character hex Ed25519 key. Presence only — the value is never shown.",
    });
  }

  // ── 1. Is the token valid, and WHICH bot is it? ─────────────────────────
  let botUserId: string | null = null;
  if (botToken === null) {
    checks.push({
      id: "bot-token",
      label: "Bot token valid",
      state: prodLike ? "fail" : "unknown",
      detail: prodLike
        ? "DISCORD_BOT_TOKEN is not set in this production-like environment, so no Discord call can be made."
        : "DISCORD_BOT_TOKEN is not set in this environment, so nothing could be asked.",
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
      state: prodLike ? "fail" : "unknown",
      detail: prodLike
        ? "DISCORD_COMMUNITY_GUILD_ID is not set in this production-like environment, so membership, provisioning and the join gates cannot run."
        : "DISCORD_COMMUNITY_GUILD_ID is not set, so there is no server to ask about.",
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
      // ⚠️ ONLY A DEFINITIVE ANSWER MAY FAIL THIS ROW. This used to read
      // `state: limited ? "unknown" : "fail"`, so a 5xx or a thrown network
      // error — anything that is not a 429 — was reported as a broken server
      // configuration with the fix "Check the bot's access to this server in
      // Discord". Discord being down is not the operator's access being wrong.
      const definitive = isDefinitive(guild.failure);
      checks.push({
        id: "guild-membership",
        label: "Bot is a member of the configured server",
        state: definitive ? "fail" : "unknown",
        detail:
          guild.failure.kind === "not_found"
            ? `Discord answered 404 Unknown Guild for ${guildId}. That means THE BOT IS NOT IN THIS SERVER. It does NOT mean the id is wrong: a bot token can only see servers it has been invited to, so a perfectly correct id answers 404 until the bot is added.`
            : definitive
              ? describeFailure(guild.failure)
              : `Could not tell. ${describeFailure(guild.failure)}`,
        fix:
          guild.failure.kind === "not_found"
            ? "Invite the bot to the server with an OAuth2 URL using the bot and applications.commands scopes, then re-run. Do not change the server id."
            : definitive
              ? "Check the bot's access to this server in Discord, then re-run."
              : RETRY_FIX,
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

  // ── 5b. Can the bot REMOVE members? (free-tier removal needs Kick Members) ─
  //
  // Computed from @everyone (its role id is the guild id) plus the bot's own
  // roles; ADMINISTRATOR implies everything. Channel overwrites do not matter
  // for kicks. Skipped only when the owner turned BOTH removal rules off.
  if (discordFreeTierRevokeMode() !== "off" || discordUnlinkedRevokeMode() !== "off") {
    const label = "Bot can remove members (Kick Members)";
    const KICK_FIX =
      "In Discord: Server Settings, Roles, open the Ripple bot's role and turn on Kick Members. Keep that role above UGC Creator, or removals still 403.";
    if (roles === null || botRoleIds === null) {
      checks.push({
        id: "bot-kick-members",
        label,
        state: "unknown",
        detail: rolesFailure
          ? `Could not tell. ${describeFailure(rolesFailure)}`
          : "Not run: the server's roles or the bot's own member record could not be read.",
        fix: "Resolve the rows above, then re-run.",
      });
    } else {
      let granted = BigInt(0);
      for (const r of roles) {
        if (r.id !== guildId && !botRoleIds.includes(r.id)) continue;
        try {
          granted |= BigInt(r.permissions ?? "0");
        } catch {
          // A malformed permission string grants nothing.
        }
      }
      const ok = (granted & (PERM_KICK_MEMBERS | PERM_ADMINISTRATOR)) !== BigInt(0);
      checks.push({
        id: "bot-kick-members",
        label,
        state: ok ? "pass" : "fail",
        detail: ok
          ? "The bot holds Kick Members (or Administrator), so free-tier removal can run."
          : "The bot's roles do not include Kick Members or Administrator. Every free-tier removal gets a 403 and nobody is removed.",
        fix: ok ? undefined : KICK_FIX,
      });
    }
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
    // ⚠️ ONLY A DEFINITIVE ANSWER MAY FAIL THIS ROW. This used to special-case
    // 429 alone and fail everything else, so a 5xx or a thrown network error
    // produced a red row reading "Discord could not be reached" with the fix
    // "Check DISCORD_EDITOR_CATEGORY_ID, and confirm the category still exists
    // in this server" — a transient outage dressed up as a wrong env var, sent
    // to an operator who would then go and change a correct value.
    if (!isDefinitive(result.failure)) {
      checks.push({
        id: spec.id,
        label,
        state: "unknown",
        detail: `Could not tell. ${describeFailure(result.failure)}`,
        fix: RETRY_FIX,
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

  // ── 8b. CAPACITY: how much room is left, BEFORE the wall ────────────────
  //
  // ⛔ THE OWNER FOUND THIS OUT FROM A HALF-PROVISIONED MEMBER. Discord caps a
  // CATEGORY at 50 channels and a GUILD at 500; this product creates TWO
  // channels per member, so the support category fills on the 50th creator and
  // everybody after that gets `[HTTP 400] Invalid Form Body` — a sentence that
  // names no cause. Every number below comes from ONE `listGuildChannels` call.
  //
  // Three states, so "nearly full" cannot be its own colour: 0 free is `fail`,
  // and a thin margin is a `pass` whose detail leads with the warning and whose
  // `fix` names the exact env var to set. Silence is reserved for real room.
  const channelListing = guildReachable ? await listGuildChannels(botToken!, guildId!) : null;
  if (channelListing && !channelListing.ok) note(channelListing.failure);
  const capacity =
    channelListing && channelListing.ok ? buildChannelCapacity(channelListing.value) : null;

  const channelFailure = channelListing && !channelListing.ok ? channelListing.failure : null;
  if (!capacity) {
    checks.push({
      id: "channel-capacity-guild",
      label: `Server channel budget (${DISCORD_GUILD_CHANNEL_CAP} max)`,
      state: "unknown",
      detail: channelFailure
        ? `Could not tell. ${describeFailure(channelFailure)}`
        : "Not run: the server could not be reached.",
      fix: guildReachable ? RETRY_FIX : "Resolve the server row above, then re-run.",
    });
  } else {
    const free = guildRoom(capacity);
    checks.push({
      id: "channel-capacity-guild",
      label: `Server channel budget (${DISCORD_GUILD_CHANNEL_CAP} max)`,
      state: free === 0 ? "fail" : "pass",
      detail:
        free === 0
          ? `This server holds ${capacity.guildTotal} channels, which is Discord's hard ceiling of ${DISCORD_GUILD_CHANNEL_CAP}. NO new channel can be created, for anyone. Adding an overflow category does NOT raise this.`
          : free <= DISCORD_GUILD_WARN_ROOM
            ? `⚠️ Only ${free} of ${DISCORD_GUILD_CHANNEL_CAP} channel slots are left (${capacity.guildTotal} used). This product creates TWO per member, so that is about ${Math.floor(free / 2)} more members. Overflow categories do NOT raise this ceiling.`
            : `${capacity.guildTotal} of ${DISCORD_GUILD_CHANNEL_CAP} channels used, ${free} free (about ${Math.floor(free / 2)} more members at two channels each).`,
      fix:
        free > DISCORD_GUILD_WARN_ROOM
          ? undefined
          : "Delete channels the server no longer needs, or move to a second guild. More categories do not help: the 500 is per SERVER, and a category is itself one of the 500.",
    });

    for (const spec of CATEGORY_SPECS) {
      // The CHAIN, in the order provisioning fills it: the base var, then the
      // overflow vars. Same source of truth as `resolveChannelCategoryIds`.
      const chain = [spec.envVar, ...overflowCategoryEnvVars(spec.envVar)]
        .map((name) => ({ name, id: env(name) }))
        .filter((e): e is { name: string; id: string } => isSnowflake(e.id));
      const nextVar =
        [spec.envVar, ...overflowCategoryEnvVars(spec.envVar)].find(
          (name) => env(name) === null,
        ) ?? `${spec.envVar}_10`;
      const label = `${spec.label} has room`;
      if (chain.length === 0) {
        checks.push({
          id: `${spec.id}-capacity`,
          label,
          state: "unknown",
          detail: `${spec.envVar} is not set, so there is no category to measure. Provisioning refuses rather than dropping ${spec.holds} at the server root.`,
          fix: `Set ${spec.envVar} to the category id.`,
        });
        continue;
      }
      const free = chain.reduce((sum, e) => sum + categoryRoom(capacity, e.id), 0);
      const perCategory = chain
        .map((e) => `${e.name} ${categoryUsed(capacity, e.id)}/${DISCORD_CATEGORY_CHANNEL_CAP}`)
        .join(", ");
      checks.push({
        id: `${spec.id}-capacity`,
        label,
        state: free === 0 ? "fail" : "pass",
        detail:
          free === 0
            ? `EVERY category in this chain is at Discord's ${DISCORD_CATEGORY_CHANNEL_CAP}-channel limit (${perCategory}). ${spec.holds} cannot be created, and the member is skipped rather than half provisioned.`
            : free <= DISCORD_CATEGORY_WARN_ROOM
              ? `⚠️ Only ${free} slot(s) left across ${chain.length} category(ies) — ${perCategory}. Add the next one BEFORE it runs out.`
              : `${free} slot(s) free across ${chain.length} category(ies) — ${perCategory}.`,
        fix:
          free > DISCORD_CATEGORY_WARN_ROOM
            ? undefined
            : `Create another category in Discord and set ${nextVar} to its id. It is picked up on the next sweep — no deploy. Members skipped for room are NOT parked; they provision themselves once space exists.`,
      });
    }
  }

  // ── 9. THE COMMUNITY INVITE ─────────────────────────────────────────────
  //
  // Unauthenticated, so it runs no matter what happened above: a dead invite
  // takes creator onboarding down even when the bot, the guild and every
  // category are perfect.
  const inviteFromEnv = env("DISCORD_COMMUNITY_INVITE_URL");
  const inviteUrl = inviteFromEnv ?? DEFAULT_DISCORD_COMMUNITY_INVITE_URL;
  // ⚠️ WHICH SOURCE WAS READ IS PART OF THE ANSWER. "It works on my machine"
  // here is entirely a question of whether this environment has the env var or
  // fell back to the literal in the source, and the row says which, every time.
  const inviteSource =
    inviteFromEnv !== null
      ? "This link comes from DISCORD_COMMUNITY_INVITE_URL."
      : "This link comes from the built-in default in lib/discord/community-config.ts — DISCORD_COMMUNITY_INVITE_URL is NOT set in this environment.";
  const inviteCode = parseDiscordInviteCode(inviteUrl);
  const inviteId = "community-invite";
  const inviteLabel = "Community invite link works and leads to this server";

  if (inviteCode === null) {
    checks.push({
      id: inviteId,
      label: inviteLabel,
      state: "fail",
      detail: `${inviteSource} "${inviteUrl}" holds no Discord invite code, so it can never resolve and nobody can join through it.`,
      fix: INVITE_FIX,
    });
  } else {
    const probe = await probeDiscordInvite(inviteCode);
    if (probe.kind === "unknown") {
      if (probe.rateLimited) rateLimited = true;
      checks.push({
        id: inviteId,
        label: inviteLabel,
        state: "unknown",
        detail: `${inviteSource} Could not tell whether the invite still works. ${probe.why}`,
        fix: RETRY_FIX,
      });
    } else if (probe.kind === "gone") {
      const expired = probe.errorCode === DISCORD_ERROR_INVITE_EXPIRED;
      checks.push({
        id: inviteId,
        label: inviteLabel,
        state: "fail",
        detail: expired
          ? `${inviteSource} Discord answered code 50270: THE INVITE IS EXPIRED. Every creator sent to it right now hits a dead link, and joining Discord is a MANDATORY onboarding step, so they cannot finish onboarding at all.`
          : `${inviteSource} Discord does not recognise this invite${probe.errorCode === DISCORD_ERROR_UNKNOWN_INVITE ? " (code 10006, Unknown Invite)" : ""} — it was deleted, revoked, or never existed. Every creator sent to it hits a dead link, and joining Discord is a MANDATORY onboarding step.`,
        fix: INVITE_FIX,
      });
    } else {
      const invitedGuildId =
        typeof probe.invite.guild?.id === "string" ? probe.invite.guild.id : null;
      const guildName = probe.invite.guild?.name ?? "an unnamed server";
      const members =
        typeof probe.invite.approximate_member_count === "number"
          ? `${probe.invite.approximate_member_count} members`
          : "an unknown number of members";
      const online =
        typeof probe.invite.approximate_presence_count === "number"
          ? `, ${probe.invite.approximate_presence_count} online`
          : "";
      const expiry = probe.invite.expires_at
        ? ` ⚠️ It EXPIRES on ${probe.invite.expires_at} and onboarding breaks the moment it does — re-mint it with Expire after: Never.`
        : " It never expires.";

      if (guildId === null || !isSnowflake(guildId)) {
        checks.push({
          id: inviteId,
          label: inviteLabel,
          state: "unknown",
          detail: `${inviteSource} The invite resolves to "${guildName}" (${invitedGuildId ?? "no server id"}, ${members}${online}), but DISCORD_COMMUNITY_GUILD_ID is not a usable server id in this environment, so there is nothing to check it against.${expiry}`,
          fix: "Set DISCORD_COMMUNITY_GUILD_ID to the numeric server id, then re-run. Until then this row can only say the link resolves, not that it leads anywhere useful.",
        });
      } else if (invitedGuildId === null) {
        checks.push({
          id: inviteId,
          label: inviteLabel,
          state: "fail",
          detail: `${inviteSource} Discord resolved the invite but returned no server for it, so it does not lead into a guild at all.`,
          fix: INVITE_FIX,
        });
      } else if (invitedGuildId !== guildId) {
        // ⚠️ ITS OWN MESSAGE, ON PURPOSE. This is NASTIER than expiry: the
        // invite works, the creator joins successfully, and everything looks
        // fine to them — while every membership check, role grant and private
        // channel this product makes is aimed at a server they are not in. A
        // dead link at least announces itself.
        checks.push({
          id: inviteId,
          label: inviteLabel,
          state: "fail",
          detail: `${inviteSource} THE INVITE LEADS TO A DIFFERENT SERVER. It resolves to "${guildName}" (${invitedGuildId}, ${members}${online}), but DISCORD_COMMUNITY_GUILD_ID is ${guildId}. Creators who follow it JOIN SUCCESSFULLY — into the wrong server — so nothing looks broken to them, while membership checks, role grants and private channels all keep missing them. That is worse than a dead link, which at least announces itself.`,
          fix: `Point DISCORD_COMMUNITY_INVITE_URL at an invite for server ${guildId}, or, if ${invitedGuildId} is now the real Ripple server, change DISCORD_COMMUNITY_GUILD_ID to it. Do not leave the two disagreeing. ${INVITE_FIX}`,
        });
      } else {
        checks.push({
          id: inviteId,
          label: inviteLabel,
          state: "pass",
          detail: `${inviteSource} It resolves to "${guildName}" (${invitedGuildId}, ${members}${online}), which is the configured server.${expiry}`,
        });
      }
    }
  }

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
