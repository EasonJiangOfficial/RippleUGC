/**
 * Daily-Discord-digest MANAGEMENT surface — shared, org-id-parameterized data
 * logic for the Alerts page's bulk toggle + "Manage per creator" list, used by
 * BOTH the brand and community route pairs.
 *
 * The routes are thin auth shells: each resolves its OWN acting org id
 * server-side (brand → requireBrandSession, community → requireCommunityLeader)
 * and then calls the helpers below with that resolved id. No handler logic is
 * copy-pasted between the two variants — the only difference between the brand
 * and community routes is which guard resolves the org id (see the org-trend
 * feed pair, lib/alerts/org-trend-feed.ts, for the same idiom).
 *
 * Cross-tenant safety: the org id is ALWAYS the value the caller's guard
 * resolved from the session/DB — never a client-supplied value — and every
 * query here scopes `where: { brandId: orgId }` (BrandMembership.brandId is the
 * org FK for both brand and community orgs). There is no id to spoof.
 *
 * Org-kind-agnostic BY DESIGN: the daily-digest worker DMs both brand and
 * community creators, and `blockIfCommunityOrg` (lib/community/gating.ts) is
 * scoped to posting/payout/payment features only — digest is not one of them.
 */
import { prisma } from "@/lib/prisma";
import {
  resolveDigestDiscordStatus,
  resolveDigestDiscordStatusForCreators,
} from "@/lib/community/discord-digest";
import { resolveDisplayImage } from "@/lib/resolve-image";

export interface DigestDiscordStatus {
  connected: boolean;
  channelMapped: boolean;
}

export interface DigestCreatorRow {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  discordDigestEnabled: boolean;
  discord: DigestDiscordStatus;
}

/** Aggregate on/off counts for the bulk toggle (org-wide). */
export async function getDigestCounts(
  orgId: string,
): Promise<{ enabledCount: number; totalCount: number }> {
  const [totalCount, enabledCount] = await Promise.all([
    prisma.brandMembership.count({ where: { brandId: orgId } }),
    prisma.brandMembership.count({
      where: { brandId: orgId, discordDigestEnabled: true },
    }),
  ]);
  return { enabledCount, totalCount };
}

/** Bulk-set discordDigestEnabled on EVERY membership of `orgId`. Returns the
 *  number of rows updated. */
export async function setDigestForAllCreators(
  orgId: string,
  enabled: boolean,
): Promise<number> {
  const result = await prisma.brandMembership.updateMany({
    where: { brandId: orgId },
    data: { discordDigestEnabled: enabled },
  });
  return result.count;
}

/** Every creator of `orgId` with their digest flag + Discord readiness, newest
 *  membership first. Batches Discord-status resolution (one integration lookup
 *  + one channel-mapping findMany for the whole list). */
export async function listDigestCreators(
  orgId: string,
): Promise<DigestCreatorRow[]> {
  const memberships = await prisma.brandMembership.findMany({
    where: { brandId: orgId },
    orderBy: { joinedAt: "desc" },
    select: {
      creatorId: true,
      discordDigestEnabled: true,
      creator: { select: { id: true, name: true, email: true, image: true } },
    },
  });

  if (memberships.length === 0) return [];

  const creatorIds = memberships.map((m) => m.creatorId);
  const [statusByCreator, resolvedImages] = await Promise.all([
    resolveDigestDiscordStatusForCreators(orgId, creatorIds),
    Promise.all(memberships.map((m) => resolveDisplayImage(m.creator.image))),
  ]);

  return memberships.map((m, i) => ({
    id: m.creator.id,
    name: m.creator.name,
    email: m.creator.email,
    image: resolvedImages[i],
    discordDigestEnabled: m.discordDigestEnabled,
    discord: statusByCreator.get(m.creatorId) ?? {
      connected: false,
      channelMapped: false,
    },
  }));
}

/** Whether `creatorId` is a current member of `orgId` (IDOR guard for the
 *  per-creator routes — 404 otherwise, no existence leak). */
export async function isOrgMember(
  orgId: string,
  creatorId: string,
): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: orgId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

/** One creator's stored digest flag + Discord readiness. CALLER must have
 *  already confirmed membership via {@link isOrgMember}. */
export async function getCreatorDigestStatus(
  orgId: string,
  creatorId: string,
): Promise<{ discordDigestEnabled: boolean; discord: DigestDiscordStatus }> {
  const [membership, discord] = await Promise.all([
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: orgId, creatorId } },
      select: { discordDigestEnabled: true },
    }),
    resolveDigestDiscordStatus(orgId, creatorId),
  ]);
  return {
    discordDigestEnabled: membership?.discordDigestEnabled ?? false,
    discord,
  };
}

/** Set ONE creator's digest flag. CALLER must have already confirmed
 *  membership via {@link isOrgMember} (this scopes the write by the composite
 *  key so it can never touch another org's or creator's row). */
export async function setCreatorDigest(
  orgId: string,
  creatorId: string,
  enabled: boolean,
): Promise<void> {
  await prisma.brandMembership.update({
    where: { brandId_creatorId: { brandId: orgId, creatorId } },
    data: { discordDigestEnabled: enabled },
  });
}
