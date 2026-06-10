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
   */
  channelId?: string | null;
  channelName?: string | null;
}): Promise<{ id: string; campaignId: string }> {
  const { brandId, guildId, guildName, botToken, channelId, channelName } = params;
  if (!botToken) throw new Error("saveDiscordConnection: botToken is required");

  const campaign = await getOrCreateBrandCampaign(brandId);
  const encrypted = encrypt(botToken);

  const row = await prisma.campaignMessaging.upsert({
    where: {
      campaignId_platform: { campaignId: campaign.id, platform: "DISCORD" },
    },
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
      ...(channelId !== undefined ? { channelId } : {}),
      ...(channelName !== undefined ? { channelName } : {}),
    },
    select: { id: true, campaignId: true },
  });
  return row;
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
