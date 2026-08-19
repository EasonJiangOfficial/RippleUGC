/**
 * lib/discord/commands/channel-map.ts — "which student is THIS channel about?"
 *
 * Owner, 2026-08-09: "depending on the discord channel im in it should know
 * which student to push the notes and reminders to".
 *
 * ═══ THE MAPPING ALREADY EXISTED — THIS IS THE REVERSE READ ════════════════
 * `CreatorApprovalChannel` is the brand's per-creator approval routing: each
 * creator is mapped to a distinct channel inside the connected guild, so
 * approval messages land in the right place. That is a FORWARD lookup
 * (creator -> channel), which is why its keys are
 * `@@unique([campaignMessagingId, creatorUserId])` and `@@index([creatorUserId])`.
 * This module reads it BACKWARDS (channel -> creator) and adds the index the
 * reverse direction needs. Nothing new is invented and nothing is written.
 *
 * ═══ 1:1 IS NOT GUARANTEED, SO IT IS NOT ASSUMED ═══════════════════════════
 * The unique key is on (connection, creator) — NOT on channelId. The schema
 * therefore permits, and production may already contain:
 *   · two creators mapped to the SAME channel within one brand's connection
 *     (nothing forbids it; a brand could route a shared channel), and
 *   · the same channel id under two DIFFERENT connections/orgs.
 * So the resolver returns AMBIGUOUS on a multi-row answer and refuses to pick.
 * Taking `rows[0]` would file a private note about the wrong student, silently
 * — the one outcome that must never happen here.
 *
 * ═══ AUTHORISATION DOES NOT COME FROM THE CHANNEL ══════════════════════════
 * Standing in a channel is not proof you manage the creator it is about —
 * anyone Discord lets into a channel can type in it, and guild membership is
 * not a Ripple permission. So the channel only ever supplies a CANDIDATE. The
 * query is scoped `campaign.userId IN (the caller's own orgs)` — the same org
 * set roster.ts re-derives from BrandTeamMember on every call — and the
 * candidate is then re-checked against a real BrandMembership row before it is
 * returned. A manager from another org standing in that exact channel resolves
 * NOTHING, not "the creator with no permission attached".
 *
 * ═══ BRAND-ONLY, HONESTLY ══════════════════════════════════════════════════
 * `CreatorApprovalChannel` hangs off `CampaignMessaging` -> `Campaign`, which is
 * the brand's master campaign. A COMMUNITY org that has never connected a
 * campaign messaging workspace has no rows here, so channel inference simply
 * never resolves for it and `creator:` stays required there. That is a real
 * limitation of the existing mapping, not of this resolver: the fallback is
 * explicit and always available, never a wrong guess.
 */
import { prisma } from "@/lib/prisma";
import type { ActingOrg, DiscordActor, RosterTarget } from "./roster";

/** How many mapping rows we will look at before calling it ambiguous. */
const MAX_CHANNEL_MATCHES = 6;

/** The outcome of inferring a creator from the channel the command was sent in. */
export type ChannelResolution =
  | { kind: "ok"; target: RosterTarget }
  | { kind: "none" }
  | { kind: "ambiguous"; candidates: RosterTarget[] };

/**
 * Resolve the creator this Discord channel is mapped to, within the orgs the
 * caller actually has authority on.
 *
 * `guildId` is applied as an extra binding WHEN PRESENT. Discord omits it for
 * a DM, and a DM's channel id can never equal a guild channel id, so a DM
 * naturally resolves to "none" and falls back to an explicit `creator:`.
 */
export async function resolveCreatorFromChannel(
  actor: DiscordActor,
  channelId: string | undefined,
  guildId: string | undefined,
): Promise<ChannelResolution> {
  if (!channelId || actor.orgs.length === 0) return { kind: "none" };
  const orgById = new Map(actor.orgs.map((o) => [o.orgId, o]));

  const rows = await prisma.creatorApprovalChannel.findMany({
    where: {
      channelId,
      messaging: {
        // The column is documented as "Discord channel id OR Slack channel
        // id". Without this the resolver could match a SLACK row whose channel
        // id happens to collide, and answer a Discord command from a Slack
        // mapping.
        platform: "DISCORD",
        // Bind to the guild too when we have one: the same channel id under a
        // different guild is a different place.
        ...(guildId ? { guildId } : {}),
        // ═══ THE AUTHORISATION SCOPE ═══════════════════════════════════════
        // The mapping belongs to a brand's master campaign, so the campaign's
        // owner IS the org. Restricting to the caller's own orgs here means a
        // manager of another org gets ZERO rows for a channel they are
        // standing in — the exploit this scope exists to close.
        campaign: { userId: { in: [...orgById.keys()] } },
      },
    },
    select: {
      creatorUserId: true,
      messaging: { select: { campaign: { select: { userId: true } } } },
    },
    take: MAX_CHANNEL_MATCHES,
  });
  if (rows.length === 0) return { kind: "none" };

  // Collapse to distinct (org, creator) pairs: one creator can legitimately
  // hold mapping rows under several of the caller's connections, and that is
  // ONE person, not an ambiguity.
  const pairs = new Map<string, { orgId: string; creatorId: string }>();
  for (const row of rows) {
    const orgId = row.messaging?.campaign?.userId;
    if (!orgId || !orgById.has(orgId)) continue; // belt and braces
    pairs.set(`${orgId}:${row.creatorUserId}`, {
      orgId,
      creatorId: row.creatorUserId,
    });
  }
  if (pairs.size === 0) return { kind: "none" };

  // ═══ THE SECOND CHECK: STILL ON THE ROSTER? ══════════════════════════════
  // A CreatorApprovalChannel row survives a roster removal (it cascades from
  // the messaging connection and the User, not from BrandMembership), so a
  // mapping can outlive the membership. The membership row is also what the
  // writes are keyed on, so this read is required regardless — it is not an
  // extra round trip bolted on for safety, it is the row we need.
  const memberships = await prisma.brandMembership.findMany({
    where: {
      OR: [...pairs.values()].map((p) => ({
        brandId: p.orgId,
        creatorId: p.creatorId,
      })),
    },
    select: {
      id: true,
      brandId: true,
      creatorId: true,
      creator: { select: { name: true } },
    },
  });

  const targets: RosterTarget[] = [];
  for (const m of memberships) {
    const org: ActingOrg | undefined = orgById.get(m.brandId);
    if (!org) continue;
    targets.push({
      membershipId: m.id,
      creatorId: m.creatorId,
      creatorName: m.creator?.name ?? null,
      org,
    });
  }

  if (targets.length === 0) return { kind: "none" };
  if (targets.length === 1) return { kind: "ok", target: targets[0] };
  return { kind: "ambiguous", candidates: targets };
}
