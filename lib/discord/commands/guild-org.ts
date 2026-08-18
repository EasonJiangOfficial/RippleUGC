/**
 * lib/discord/commands/guild-org.ts — "which ORG is this Discord server, and is
 * the person typing allowed to write to it?"
 *
 * ═══ WHY THIS EXISTS ═══════════════════════════════════════════════════════
 * Until 2026-08-09 every slash command required the caller to have linked their
 * personal Discord account to their Ripple login (`User.discordUserId`). The
 * owner pushed back on that, and once reminders became ORG-VISIBLE rather than
 * author-private (see lib/org/creator-reminders.ts) he was right: the commands
 * no longer need to know WHICH PERSON is typing, only WHICH ORG they are typing
 * for. A reminder written by anyone on the team lands on everyone's dashboard.
 *
 * And the org is already derivable from the server the command was sent in:
 *
 *     interaction.guild_id
 *       -> CampaignMessaging.guildId        (the brand's ONE Discord connection)
 *       -> CampaignMessaging.campaignId
 *       -> Campaign.userId                  (the brand/community org account)
 *
 * `Campaign.userId` is a real `User` row — the org account itself — which is why
 * it can be used both as the tenant id (BrandMembership.brandId) and as an FK
 * author id.
 *
 * ═══ THE HOLE THIS MODULE EXISTS TO CLOSE ══════════════════════════════════
 * *** GUILD MEMBERSHIP IS NOT STAFF AUTHORITY. ***
 *
 * The per-creator approval channels exist precisely so that STUDENTS can be in
 * the same server. "Anyone who can type in the guild may write" would therefore
 * let one student file a private note about another, or set reminders on the
 * team's dashboard. Dropping the personal link WITHOUT replacing the authority
 * check would be a straight privilege escalation, not a convenience.
 *
 * The replacement credential is the caller's DISCORD ROLES, which the
 * interaction already carries (`interaction.member.roles` — a guild-scoped array
 * of role snowflakes that Discord itself computes; it is inside the Ed25519
 * envelope verified in app/api/webhooks/discord, so it cannot be forged by the
 * caller). A caller whose roles do not intersect the configured staff allowlist
 * is refused, ephemerally, and NOTHING is written.
 *
 * ═══ WHY AN ENV VAR AND NOT A COLUMN ═══════════════════════════════════════
 * The allowlist is `DISCORD_STAFF_ROLE_IDS` — a comma/space separated list of
 * Discord role snowflakes. A `CampaignMessaging.staffRoleIds String[]` column
 * was the alternative and was rejected, for four reasons:
 *
 *   1. THIS IS AN AUTHORISATION CONTROL, so its trust boundary matters more
 *      than its ergonomics. A column is editable through the app by whoever can
 *      reach the brand messaging settings — i.e. the very population it is
 *      meant to gate could widen it, and a compromised manager session could
 *      grant a student write access. An env var is deploy-time only.
 *   2. EVERY OTHER DISCORD CREDENTIAL HERE IS ALREADY ENV: DISCORD_PUBLIC_KEY,
 *      DISCORD_BOT_TOKEN, DISCORD_APP_ID, DISCORD_CLIENT_SECRET and
 *      DISCORD_GUILD_ID. The last one already encodes a single-Discord-app
 *      posture; a role allowlist is the same kind of value in the same place.
 *   3. A COLUMN WITH NO SETTINGS UI SHIPS THE FEATURE DEAD. There is no surface
 *      today that writes CampaignMessaging.mentionRoleIds, let alone a new
 *      column, so it would be empty in production, and this module fails closed
 *      on empty — the owner would get a bot that refuses every command.
 *   4. ROLE IDS ARE GLOBALLY-UNIQUE SNOWFLAKES, so ONE flat list stays correct
 *      across any number of guilds: a role id minted in guild A can never be
 *      held by a member of guild B, so listing several guilds' staff roles
 *      together grants nothing extra. The cost is a redeploy to onboard a new
 *      guild — an operational cost, not a correctness one.
 *
 * If per-org self-service is ever wanted, add the column and treat this env
 * list as the global default; {@link staffRoleAllowlist} is the only function
 * that would change.
 *
 * ═══ FAIL CLOSED ═══════════════════════════════════════════════════════════
 * If DISCORD_STAFF_ROLE_IDS is unset or empty, guild-authorised commands are
 * REFUSED and the reply says how to configure it. It does NOT fall back to
 * "anyone in the guild" (that is the escalation above) and it does NOT silently
 * fall back to the personal link (which would look like the feature is broken).
 * A caller who HAS linked their account and genuinely holds OWNER/MANAGER on
 * this org is still served — see requireActor in ./handle.ts — because proven
 * Ripple authority is strictly stronger evidence than a Discord role.
 */
import { prisma } from "@/lib/prisma";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import type { ActingOrg } from "./roster";

/** The env var carrying the staff-role allowlist. Named once, used everywhere. */
export const STAFF_ROLE_ENV = "DISCORD_STAFF_ROLE_IDS";

/**
 * The configured staff-role snowflakes, deduplicated. EMPTY means "not
 * configured", which every caller must treat as a refusal — never as "allow
 * all".
 *
 * Read at CALL TIME rather than at module load, exactly as the route reads
 * DISCORD_PUBLIC_KEY: a serverless instance must pick up a changed value on the
 * next invocation without a rebuild, and a module-level snapshot is also
 * untestable without resetting the module registry.
 *
 * Accepts commas, whitespace and newlines as separators so a value pasted out
 * of Discord's UI works, and keeps only real snowflakes (17-20 digits) so a
 * stray role NAME in the list cannot silently become a member of the allowlist
 * that matches nothing while looking configured.
 */
export function staffRoleAllowlist(): string[] {
  const raw = process.env[STAFF_ROLE_ENV];
  if (typeof raw !== "string") return [];
  const out = new Set<string>();
  for (const part of raw.split(/[\s,]+/)) {
    if (/^\d{17,20}$/.test(part)) out.add(part);
  }
  return [...out];
}

/**
 * The role snowflakes Discord says this caller holds IN THIS GUILD.
 *
 * Shape-checked rather than cast: `member.roles` is untrusted JSON like every
 * other field on the interaction, and a malformed value must read as "no roles"
 * (⇒ refusal) rather than throw or, far worse, be spread into a truthy list.
 * Discord omits `member` entirely in a DM, which also lands on [].
 */
export function callerRoleIds(interaction: {
  member?: { roles?: unknown } | null;
}): string[] {
  const raw = interaction.member?.roles;
  if (!Array.isArray(raw)) return [];
  return raw.filter((r): r is string => typeof r === "string" && r.length > 0);
}

/** Why a guild-authorised command was refused, or that it was allowed. */
export type StaffRoleCheck =
  | { kind: "ok" }
  /** DISCORD_STAFF_ROLE_IDS is unset/empty — fail closed, do not guess. */
  | { kind: "unconfigured" }
  /** Configured, but this caller holds none of the listed roles. */
  | { kind: "not-staff" };

/**
 * Does this caller hold a configured staff role in the guild they typed in?
 *
 * The ONLY three outcomes are the ones above. There is deliberately no
 * "allow-if-unconfigured" branch: a missing allowlist is an unfinished
 * deployment, and the safe reading of an unfinished authorisation config is
 * "no", every time.
 */
export function checkStaffRole(interaction: {
  member?: { roles?: unknown } | null;
}): StaffRoleCheck {
  const allowed = staffRoleAllowlist();
  if (allowed.length === 0) return { kind: "unconfigured" };
  const held = new Set(callerRoleIds(interaction));
  for (const role of allowed) {
    if (held.has(role)) return { kind: "ok" };
  }
  return { kind: "not-staff" };
}

/** The org a Discord guild belongs to, plus the User id that owns it. */
export interface GuildOrg {
  org: ActingOrg;
  /**
   * The org ACCOUNT's User id — identical to `org.orgId`, and named separately
   * because the two are used for different things: `orgId` is a tenant key
   * (BrandMembership.brandId) while this is an FK author id written into
   * CreatorReminder.createdByUserId / ProgressLogEntry.authorUserId when the
   * caller has no linked Ripple account of their own.
   */
  ownerUserId: string;
}

function orgLabel(row: { brandName?: string | null; name?: string | null }): string {
  return row.brandName?.trim() || row.name?.trim() || "your org";
}

/**
 * Resolve the org that owns this Discord guild, or null when the guild is not
 * connected to any org.
 *
 * ONE indexed read. The `platform: "DISCORD"` predicate is not decorative:
 * CampaignMessaging holds Slack rows in the same table and `guildId` is null on
 * those, but pinning the platform keeps the query honest if that ever changes.
 *
 * AMBIGUITY IS A REFUSAL, NOT A PICK. `guildId` carries no unique constraint —
 * the unique key is (campaignId, platform) — so two campaigns could in
 * principle name the same guild. Two orgs sharing one server is not a situation
 * where guessing is acceptable (the whole point of this resolver is to decide
 * whose roster gets written), so a multi-org answer returns null and the caller
 * falls back to the personal link. A SINGLE org appearing on several campaigns
 * is fine and collapses to one answer.
 */
export async function resolveOrgFromGuild(
  guildId: string | undefined,
): Promise<GuildOrg | null> {
  if (!guildId) return null;

  const rows = await prisma.campaignMessaging.findMany({
    where: { guildId, platform: "DISCORD" },
    select: {
      campaign: {
        select: {
          user: {
            select: { id: true, name: true, brandName: true, orgType: true },
          },
        },
      },
    },
    // Bounded: we only need to know whether the answer is one org or several.
    take: 10,
  });

  const byId = new Map<
    string,
    { id: string; name: string | null; brandName: string | null; orgType: string | null }
  >();
  for (const row of rows) {
    const user = row.campaign?.user;
    if (!user) continue;
    byId.set(user.id, user);
  }
  if (byId.size !== 1) return null;

  const user = [...byId.values()][0];
  return {
    org: {
      orgId: user.id,
      orgName: orgLabel(user),
      orgKind: user.orgType === COMMUNITY_ORG_TYPE ? "community" : "brand",
    },
    ownerUserId: user.id,
  };
}
