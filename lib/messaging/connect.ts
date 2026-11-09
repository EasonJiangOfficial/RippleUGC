/**
 * Brand messaging connection persistence (Auto Feedback connect/OAuth).
 *
 * The OAuth callbacks (Discord bot install, Slack OAuth v2) land here to store
 * the AES-256-GCM-encrypted bot token in a CampaignMessaging row hung off the
 * BRAND's master campaign (userId == brandId). The connection is therefore
 * always scoped to the authenticated brand — a callback can never write a token
 * onto another brand's campaign (IDOR-safe): the brandId comes from the session,
 * never from the request, and the row is keyed `(campaignId, platform)` on the
 * brand's own master campaign.
 *
 * Tokens are encrypted via lib/encrypt before they touch the DB. Reading them
 * back (in the dispatcher) decrypts with the same key.
 */
import { prisma } from "@/lib/prisma";
import { encrypt } from "@/lib/encrypt";
import { getOrCreateBrandCampaign } from "@/lib/brand-campaign";

/** Store a Discord bot connection (guild + encrypted bot token) for a brand. */
export async function saveDiscordConnection(params: {
  brandId: string;
  guildId: string;
  guildName: string | null;
  botToken: string; // PLAINTEXT — encrypted here before persisting
  /**
   * FALLBACK channel for creators without a per-creator mapping (manual setup).
   * `undefined` → leave any existing value untouched (OAuth callback path);
   * `null` → clear it; a string → set it (pair with `channelName`).
   *
   * Exception: when the connected GUILD changes, `undefined` is escalated to a
   * clear — a channel id from the previous guild is meaningless under the new
   * one, and the static bot token would keep delivering into the OLD server.
   */
  channelId?: string | null;
  channelName?: string | null;
}): Promise<{ id: string; campaignId: string }> {
  const { brandId, guildId, guildName, botToken, channelId, channelName } = params;
  if (!botToken) throw new Error("saveDiscordConnection: botToken is required");

  const campaign = await getOrCreateBrandCampaign(brandId);
  const encrypted = encrypt(botToken);
  const where = {
    campaignId_platform: { campaignId: campaign.id, platform: "DISCORD" as const },
  };

  // Channel ids only mean something inside the guild they belong to. If the
  // brand connects a DIFFERENT guild (OAuth re-install or manual switch), the
  // stored fallback channel AND every per-creator mapping still point into the
  // old server — and since one static bot serves all guilds, messages would
  // keep landing there. Detect the change up front so both get cleared below.
  const existing = await prisma.campaignMessaging.findUnique({
    where,
    select: { id: true, guildId: true },
  });
  const staleConnectionId =
    existing !== null && existing.guildId !== guildId ? existing.id : null;
  const guildChanged = staleConnectionId !== null;

  const upsertOp = prisma.campaignMessaging.upsert({
    where,
    create: {
      campaignId: campaign.id,
      platform: "DISCORD",
      guildId,
      guildName,
      botAccessToken: encrypted,
      channelId: channelId ?? null,
      channelName: channelName ?? null,
    },
    update: {
      guildId,
      guildName,
      botAccessToken: encrypted,
      // Tri-state (undefined = leave, null = clear, string = set) — except on
      // a guild change, where "leave" would preserve an old-guild channel, so
      // `undefined` clears instead. An explicit string still wins (the manual
      // route validates it against the NEW guild before calling us).
      ...(channelId !== undefined || guildChanged
        ? { channelId: channelId ?? null }
        : {}),
      ...(channelName !== undefined || guildChanged
        ? { channelName: channelName ?? null }
        : {}),
      // A leaderboard belongs to the chosen guild. Clear the opt-in when
      // switching servers so an A → B → A reconnect cannot revive a stale
      // schedule. Keep the delivery marker (a switch cannot repeat today's post).
      ...(guildChanged ? {
        leaderboardGuildId: null,
        leaderboardChannelId: null,
        leaderboardChannelName: null,
        leaderboardConfiguredAt: null,
      } : {}),
    },
    select: { id: true, campaignId: true },
  });

  if (staleConnectionId === null) return upsertOp;

  // Same transaction as the guild switch: the per-creator mappings are keyed
  // to this CampaignMessaging row and reference old-guild channels. A
  // non-atomic wipe could fail AFTER the new guild was saved — a retry would
  // then see no guild change and the stale mappings would survive forever.
  // The org's trending/inspo feed is switched off for the same reason: its
  // channel is in the OLD server, and the same static bot would keep posting
  // there. Its save route only accepts a channel of the new server.
  const [row] = await prisma.$transaction([
    upsertOp,
    prisma.creatorApprovalChannel.deleteMany({
      where: { campaignMessagingId: staleConnectionId },
    }),
    switchOffOrgFeeds(brandId),
  ]);
  return row;
}

/**
 * The org's trending/inspo feed (DiscordTrendingFeedConfig) posts into a
 * channel of THIS connection's server. Without the connection it cannot send,
 * and an enabled feed would otherwise be claimed every day and re-enqueued
 * every 5 minutes forever. Switched off, not deleted: its ledger of what was
 * already posted survives a reconnect, so nothing is posted twice.
 */
function switchOffOrgFeeds(brandId: string) {
  return prisma.discordTrendingFeedConfig.updateMany({
    where: { brandId },
    data: { enabled: false },
  });
}

/**
 * Remove a brand's Discord connection (Auto Feedback disconnect).
 *
 * Deletes the DISCORD CampaignMessaging row hung off the brand's OWN master
 * campaign (same IDOR-safe scoping as saveDiscordConnection: the brandId comes
 * from the session, never from the request). The per-creator
 * CreatorApprovalChannel rows keyed to this connection cascade-delete via the
 * `onDelete: Cascade` relation in the schema, so no orphans survive.
 *
 * Idempotent: if the brand has no Discord row (never connected, or already
 * disconnected) this is a no-op that returns `{ removed: false }`.
 */
export async function removeDiscordConnection(
  brandId: string,
): Promise<{ removed: boolean }> {
  const campaign = await getOrCreateBrandCampaign(brandId);

  // deleteMany (not delete) so an absent row is a graceful no-op rather than a
  // throw. Children (CreatorApprovalChannel) cascade on the FK relation. The
  // org's feed is switched off in the same transaction (switchOffOrgFeeds).
  const [{ count }] = await prisma.$transaction([
    prisma.campaignMessaging.deleteMany({
      where: { campaignId: campaign.id, platform: "DISCORD" },
    }),
    switchOffOrgFeeds(brandId),
  ]);

  return { removed: count > 0 };
}

/** Store a Slack workspace connection (team + encrypted bot token) for a brand. */
export async function saveSlackConnection(params: {
  brandId: string;
  teamId: string;
  teamName: string | null;
  botToken: string; // PLAINTEXT — encrypted here before persisting
}): Promise<{ id: string; campaignId: string }> {
  const { brandId, teamId, teamName, botToken } = params;
  if (!botToken) throw new Error("saveSlackConnection: botToken is required");

  const campaign = await getOrCreateBrandCampaign(brandId);
  const encrypted = encrypt(botToken);

  const row = await prisma.campaignMessaging.upsert({
    where: {
      campaignId_platform: { campaignId: campaign.id, platform: "SLACK" },
    },
    create: {
      campaignId: campaign.id,
      platform: "SLACK",
      slackTeamId: teamId,
      slackTeamName: teamName,
      slackBotToken: encrypted,
    },
    update: {
      slackTeamId: teamId,
      slackTeamName: teamName,
      slackBotToken: encrypted,
    },
    select: { id: true, campaignId: true },
  });
  return row;
}
